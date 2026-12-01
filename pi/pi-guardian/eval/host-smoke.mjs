import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const webSearchOnly = process.argv.includes("--web-search");
const argumentsForVersion = process.argv.filter((arg) => arg.startsWith("--pi-version="));
assert(argumentsForVersion.length <= 1, "Pass only one expected Pi version");
const expectedVersion = argumentsForVersion[0]?.slice("--pi-version=".length) ?? "1.6.1";
assert.match(expectedVersion, /^\d+\.\d+\.\d+$/);

// The SDK subprocess must not inherit developer/provider credentials or local Pi resources.
if (process.argv[2] !== "--isolated") {
	const scratch = mkdtempSync(join(tmpdir(), "pi-guardian-host-"));
	try {
		// The install source only contains tracked files, with no checkout node_modules.
		const repository = fileURLToPath(new URL("../../../", import.meta.url));
		const archive = join(scratch, "package.tar");
		const installedSource = join(scratch, "package");
		const cwd = join(scratch, "project");
		mkdirSync(installedSource);
		mkdirSync(cwd);
		execFileSync("git", ["archive", "--output", archive, "HEAD", "package.json", "pi"], { cwd: repository });
		execFileSync("tar", ["-xf", archive, "-C", installedSource]);
		if (webSearchOnly) {
			// Pi's local-path installer registers a source; provision the standalone
			// package's sole private runtime dependency from the locked install.
			const addon = "pi/codex-web-search";
			const manifest = JSON.parse(readFileSync(join(installedSource, addon, "package.json"), "utf8"));
			assert.deepEqual(Object.keys(manifest.dependencies), ["typebox"], "Update clean-install dependency staging");
			const dependency = realpathSync(join(repository, addon, "node_modules/typebox"));
			const box = JSON.parse(readFileSync(join(dependency, "package.json"), "utf8"));
			assert.equal(box.version, manifest.dependencies.typebox);
			assert.equal(Object.keys(box.dependencies ?? {}).length, 0, "Stage TypeBox's runtime dependencies too");
			cpSync(dependency, join(installedSource, addon, "node_modules/typebox"), { recursive: true, dereference: true });
		}
		execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--isolated", ...argumentsForVersion, ...(webSearchOnly ? ["--web-search"] : [])], {
			cwd,
			env: {
				PI_SMOKE_PACKAGE_ROOT: installedSource,
				PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
				HOME: scratch,
				XDG_CONFIG_HOME: scratch,
				XDG_CACHE_HOME: scratch,
				PI_CODING_AGENT_DIR: join(scratch, "agent"),
				PI_SKIP_VERSION_CHECK: "1",
				PI_TELEMETRY: "0",
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_CONFIG_GLOBAL: "/dev/null",
			},
			stdio: "inherit",
			timeout: 15_000,
		});
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
} else {
	let fetchAttempts = 0;
	globalThis.fetch = async () => {
		fetchAttempts++;
		throw new Error("The Pi smoke must not contact a provider");
	};
	// Load the real SDK only in the isolated subprocess, after installing the fetch guard.
	const { DefaultResourceLoader, SessionManager, SettingsManager, VERSION, createAgentSession } = await import("@earendil-works/pi-coding-agent");
	assert.equal(VERSION, expectedVersion, "Loaded an unexpected Pi SDK version");
	const cwd = process.cwd();
	const agentDir = process.env.PI_CODING_AGENT_DIR;
	mkdirSync(agentDir);
	writeFileSync(join(agentDir, "auto-mode.json"), JSON.stringify({ enabled: true, profile: "balanced" }));
	const sourceRoot = process.env.PI_SMOKE_PACKAGE_ROOT;
	assert(sourceRoot, "The clean package directory was not provided");
	const source = webSearchOnly ? join(sourceRoot, "pi/codex-web-search") : sourceRoot;
	const sdkEntry = fileURLToPath(import.meta.resolve("@earendil-works/pi-coding-agent"));
	const cli = join(dirname(sdkEntry), "cli.js");
	execFileSync(process.execPath, [cli, "install", source], { cwd, stdio: "inherit", timeout: 8_000 });
	const settingsManager = SettingsManager.create(cwd, agentDir);
	const [installed, ...extras] = settingsManager.getPackages();
	assert(typeof installed === "string" && extras.length === 0, "Expected one local install in the clean profile");
	assert.equal(resolve(agentDir, installed), source, "Pi CLI did not persist the staged package");
	const loader = new DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager,
		disabledBuiltinExtensions: ["mcp"],
	});
	await loader.reload();
	const { session, extensionsResult } = await createAgentSession({
		cwd, agentDir, settingsManager, resourceLoader: loader, sessionManager: SessionManager.inMemory(),
	});
	const runner = session.extensionRunner;
	try {
		assert.deepEqual(extensionsResult.errors, [], "Pi could not load the installed extensions");
		const manifest = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
		const shipped = manifest.pi.extensions.map((path) => resolve(source, path)).sort();
		assert.deepEqual(runner.getExtensionPaths().sort(), shipped, "Pi did not load exactly the staged manifest entries");
		if (webSearchOnly) {
			const require = createRequire(join(source, "package.json"));
			const { Check } = await import(require.resolve("typebox/value"));
			const tools = runner.getAllRegisteredTools().filter(({ definition }) => definition.name === "web_search");
			assert.equal(tools.length, 1);
			const { parameters } = tools[0].definition;
			assert.equal(Check(parameters, { query: "Pi release notes" }), true);
			assert.equal(Check(parameters, { query: "" }), false);
			assert.equal(Check(parameters, { query: "x".repeat(1001) }), false);
			assert.equal(runner.getRegisteredCommands().some(({ name }) => name === "auto"), false);
			assert.equal(fetchAttempts, 0, "Registration attempted network access");
			console.log(`Pi ${VERSION} clean-installed standalone Codex Web Search and validated its schema offline.`);
		} else {
			const commands = runner.getRegisteredCommands().map(({ name }) => name);
			assert.equal(commands.filter((name) => name === "auto").length, 1, "Expected one Guardian /auto command");
			assert.equal(commands.filter((name) => name === "footer").length, 1, "Expected one Nerd Footer /footer command");
			assert.equal(commands.filter((name) => name === "next-prompt").length, 1, "Expected one /next-prompt command");
			for (const event of ["session_start", "agent_settled", "tool_call", "tool_result"]) {
				assert(runner.hasHandlers(event), `Guardian did not register ${event}`);
			}
			const errors = [];
			await session.bindExtensions({ onError: (error) => errors.push(error) });
			// Real Pi hook, with a network tripwire. The safe command can run without classifier credentials.
			writeFileSync(join(cwd, "README.md"), "offline fixture");
			const input = { command: "cat README.md" };
			assert.equal(await runner.emitToolCall({
				type: "tool_call", toolName: "bash", toolCallId: "guardian-read-smoke", input,
			}), undefined);
			assert.match(input.command, /cat' 'README\.md'/, "The host did not receive the vetted command");
			assert.equal(execFileSync("/bin/bash", ["-c", input.command], { cwd, encoding: "utf8" }), "offline fixture");
			execFileSync("git", ["init", "--quiet"], { cwd });
			const gitInput = { command: "git status --short" };
			assert.equal(await runner.emitToolCall({
				type: "tool_call", toolName: "bash", toolCallId: "guardian-git-smoke", input: gitInput,
			}), undefined);
			assert.match(gitInput.command, /git' '--no-pager' '--no-optional-locks' 'status'/);
			assert.match(execFileSync("/bin/bash", ["-c", gitInput.command], { cwd, encoding: "utf8" }), /README\.md/);
			// Assert upstream coercion using the installed SDK's actual built-in bash schema.
			const { validateToolArguments } = await import("@earendil-works/pi-ai");
			const bash = session.getAllTools().find(({ name }) => name === "bash");
			assert.deepEqual(validateToolArguments(bash, { type: "toolCall", id: "guardian-coercion",
				name: "bash", arguments: { command: "npm test", timeout: null } }), { command: "npm test" });
			// The guarded command is not executed, and still fails closed without credentials.
			const result = await runner.emitToolCall({
				type: "tool_call", toolName: "bash", toolCallId: "guardian-smoke", input: { command: "npm test" },
			});
			assert.deepEqual(errors, [], "Guardian threw from a host event");
			assert.equal(result?.block, true);
			assert.match(result?.reason ?? "", /^Classifier unavailable:/);
			assert.equal(fetchAttempts, 0, "Guardian attempted network access in the offline smoke");
			assert.equal(runner.getAllRegisteredTools().some(({ definition }) => definition.name === "web_search"), false);
		}
	} finally {
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
	}
	if (!webSearchOnly) {
		const entry = JSON.parse(readFileSync(join(agentDir, "auto-mode-audit.jsonl"), "utf8").trim());
		assert.equal(entry.toolName, "bash", "Guardian did not drain its audit queue on shutdown");
		console.log(`Pi ${VERSION} clean-installed all three catalog extensions, dispatched Guardian preflight and drained its audit log offline.`);
	}
}
