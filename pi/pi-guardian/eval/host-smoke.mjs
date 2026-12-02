import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { accessSync, constants, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const systemRg = ["/usr/bin/rg", "/usr/local/bin/rg", "/opt/homebrew/bin/rg", "/opt/local/bin/rg"].find((file) => {
	try { accessSync(file, constants.X_OK); return true; }
	catch { return false; }
});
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
		if (systemRg && !webSearchOnly) {
			const bin = join(scratch, "agent", "bin");
			mkdirSync(bin, { recursive: true });
			copyFileSync(realpathSync(systemRg), join(bin, "rg"));
		}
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
				PATH: [dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter),
				HOME: scratch,
				XDG_CONFIG_HOME: scratch,
				XDG_CACHE_HOME: scratch,
				PI_CODING_AGENT_DIR: join(scratch, "agent"),
				PI_SKIP_VERSION_CHECK: "1",
				PI_TELEMETRY: "0",
				GIT_CONFIG_NOSYSTEM: "1",
				GIT_ASKPASS: "/usr/bin/true",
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
	mkdirSync(agentDir, { recursive: true });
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
			writeFileSync(join(cwd, "README.md"), "offline fixture");
			execFileSync("git", ["init", "--quiet"], { cwd });
			execFileSync("git", ["config", "--global", "core.hooksPath", "unused-fixture-hooks"], { cwd });
			execFileSync("git", ["config", "--global", "credential.https://example.invalid.helper", "cache"], { cwd });
			if (systemRg) {
				writeFileSync(join(cwd, ".rgignore"), "!.git/\n!.git/search-fixture\n");
				writeFileSync(join(cwd, ".git", "search-fixture"), "offline metadata sentinel");
			}
			const { validateToolArguments, createAssistantMessageEventStream } = await import("@earendil-works/pi-ai");
			const bash = session.getAllTools().find(({ name }) => name === "bash");
			assert.deepEqual(validateToolArguments(bash, { type: "toolCall", id: "guardian-coercion",
				name: "bash", arguments: { command: "cat README.md", timeout: null } }), { command: "cat README.md" });
			// Inject only a synthetic model stream, not the preflight or tool itself:
			// Pi parses the arguments, dispatches Guardian and executes built-in Bash.
			const model = {
				id: "offline-fixture", name: "Offline fixture", api: "openai-responses", provider: "openai",
				baseUrl: "https://provider.invalid", reasoning: false, input: ["text"], contextWindow: 16_384,
				maxTokens: 2_048, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			};
			session.agent.state.model = model;
			const toolCall = (id, command) => ({ type: "toolCall", id, name: "bash", arguments: { command, timeout: null } });
			const turns = [
				[toolCall("read", "cat README.md")],
				[toolCall("git", "git status --short")],
				...(systemRg ? [[toolCall("rg", "rg -n offline")]] : []),
				[toolCall("batch-read", "pwd"), toolCall("batch-other", "printf fixture")],
				[{ type: "text", text: "Done." }],
			];
			session.agent.streamFunction = () => {
				const content = turns.shift();
				assert(content, "Pi requested an unexpected extra model turn");
				const msg = {
					role: "assistant", content, api: model.api, provider: model.provider, model: model.id,
					usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					stopReason: content[0].type === "toolCall" ? "toolUse" : "stop", timestamp: Date.now(),
				};
				const stream = createAssistantMessageEventStream();
				stream.push({ type: "start", partial: msg });
				for (const [contentIndex, block] of content.entries()) {
					if (block.type === "toolCall") stream.push({ type: "toolcall_end", contentIndex, toolCall: block, partial: msg });
				}
				stream.push({ type: "done", reason: msg.stopReason, message: msg });
				stream.end();
				return stream;
			};
			await session.agent.prompt("Read the fixture and report Git status.");
			assert.deepEqual(turns, [], "Pi did not finish the synthetic provider fixture");
			const results = new Map(session.agent.state.messages.filter((msg) => msg.role === "toolResult")
				.map((msg) => [msg.toolCallId, msg]));
			const output = (id) => results.get(id)?.content.map((item) => item.text ?? "").join("");
			assert.equal(results.get("read")?.isError, false);
			assert.equal(output("read"), "offline fixture");
			assert.equal(results.get("git")?.isError, false);
			assert.match(output("git"), /README\.md/);
			if (systemRg) {
				assert.equal(results.get("rg")?.isError, false);
				assert.match(output("rg"), /README\.md:1:offline fixture/);
				assert.doesNotMatch(output("rg"), /metadata sentinel/);
				console.log("Managed ripgrep searched the project, excluding Git metadata.");
			} else console.log("Managed ripgrep runtime smoke skipped: no system ripgrep to stage.");
			for (const id of ["batch-read", "batch-other"]) {
				assert.equal(results.get(id)?.isError, true);
				assert.match(output(id), /Classifier unavailable:/);
			}
			assert.deepEqual(errors, [], "Guardian threw from a host event");
			assert.equal(fetchAttempts, 0, "Guardian attempted network access in the offline smoke");
			assert.equal(runner.getAllRegisteredTools().some(({ definition }) => definition.name === "web_search"), false);
		}
	} finally {
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
		session.dispose();
	}
	if (!webSearchOnly) {
		const entries = readFileSync(join(agentDir, "auto-mode-audit.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
		assert.equal(entries.length, 2, "Only the two classified calls should be persisted");
		assert(entries.every((entry) => entry.toolName === "bash" && entry.outcome === "blocked_auto"),
			"Guardian did not persist the expected fail-closed decisions");
		console.log(`Pi ${VERSION} clean-installed the catalog, exercised built-in Bash dispatch and verified Guardian audit offline.`);
	}
}
