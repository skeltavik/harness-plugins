import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The SDK subprocess must not inherit developer/provider credentials or local Pi resources.
if (process.argv[2] !== "--isolated") {
	const scratch = mkdtempSync(join(tmpdir(), "pi-guardian-host-"));
	try {
		execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--isolated"], {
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
	const { DefaultResourceLoader, SessionManager, VERSION, createAgentSession } = await import("@earendil-works/pi-coding-agent");
	assert.equal(VERSION, "1.6.1");
	const cwd = process.cwd();
	const agentDir = process.env.PI_CODING_AGENT_DIR;
	mkdirSync(agentDir);
	writeFileSync(join(agentDir, "auto-mode.json"), JSON.stringify({ enabled: true, profile: "balanced" }));
	const loader = new DefaultResourceLoader({
		cwd,
		agentDir,
		noExtensions: true,
		additionalExtensionPaths: [fileURLToPath(new URL("../src/index.ts", import.meta.url))],
	});
	await loader.reload();
	const { session, extensionsResult } = await createAgentSession({
		cwd, agentDir, resourceLoader: loader, sessionManager: SessionManager.inMemory(),
	});
	try {
		assert.deepEqual(extensionsResult.errors, [], "Pi could not load Guardian");
		const runner = session.extensionRunner;
		assert(runner.getRegisteredCommands().some(({ name }) => name === "auto"), "Guardian's /auto command was not registered");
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
		console.log("Pi 1.6.1 loaded Guardian and dispatched its tool_call hook offline.");
	} finally {
		session.dispose();
	}
}
