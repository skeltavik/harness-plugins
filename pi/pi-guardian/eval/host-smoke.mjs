import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
		execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--isolated", ...argumentsForVersion, ...(webSearchOnly ? ["--web-search"] : [])], {
			cwd: scratch,
			env: {
				PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
				HOME: scratch,
				XDG_CONFIG_HOME: scratch,
				XDG_CACHE_HOME: scratch,
				PI_CODING_AGENT_DIR: join(scratch, "agent"),
				PI_SKIP_VERSION_CHECK: "1",
				PI_TELEMETRY: "0",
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
	const catalog = fileURLToPath(new URL(webSearchOnly ? "../../codex-web-search/" : "../../../", import.meta.url));
	const settingsManager = SettingsManager.inMemory({ packages: [catalog] });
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
		assert.deepEqual(extensionsResult.errors, [], "Pi could not load the selected extensions");
		if (webSearchOnly) {
			const require = createRequire(new URL("../../codex-web-search/package.json", import.meta.url));
			const { Check } = await import(require.resolve("typebox/value"));
			const tools = runner.getAllRegisteredTools().filter(({ definition }) => definition.name === "web_search");
			assert.equal(tools.length, 1);
			const { parameters } = tools[0].definition;
			assert.equal(Check(parameters, { query: "Pi release notes" }), true);
			assert.equal(Check(parameters, { query: "" }), false);
			assert.equal(Check(parameters, { query: "x".repeat(1001) }), false);
			assert.equal(runner.getRegisteredCommands().some(({ name }) => name === "auto"), false);
			assert.equal(fetchAttempts, 0, "Registration attempted network access");
			console.log(`Pi ${VERSION} registered standalone Codex Web Search and validated its schema offline.`);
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
			// This dispatches the real host hook, not the tool. With no credentials it must fail closed.
			const result = await runner.emitToolCall({
				type: "tool_call", toolName: "bash", toolCallId: "guardian-smoke", input: { command: "git status" },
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
		console.log(`Pi ${VERSION} loaded all three catalog extensions, dispatched Guardian preflight and drained its audit log offline.`);
	}
}
