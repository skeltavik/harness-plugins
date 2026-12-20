import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import guardian from "./index.ts";

function instance(cwd: string) {
	const events = new Map<string, (...args: any[]) => any>();
	const commands = new Map<string, { handler: (...args: any[]) => any; getArgumentCompletions: (prefix: string) => { value: string }[] }>();
	const notifications: string[] = [];
	let modelLookups = 0;
	guardian({
		on: (name: string, handler: (...args: any[]) => any) => events.set(name, handler),
		events: { on() {}, emit() {} }, registerFlag() {}, getFlag: (name: string) => name === "auto-profile" ? "relaxed" : undefined,
		getAllTools: () => ["read", "bash", "codemode"].map(name => ({ name, sourceInfo: { source: "builtin" } })),
		registerCommand: (name: string, command: never) => commands.set(name, command),
	} as never);
	const ctx = { cwd, hasUI: true, sessionManager: { getBranch: () => [] },
		ui: { setStatus() {}, notify: (message: string) => notifications.push(message), async select() { return "Block once"; } },
		modelRegistry: { async getAvailableOfType() { modelLookups++; throw new Error("Unexpected scoring request"); } } };
	const auto = commands.get("auto")!;
	return {
		start: () => events.get("session_start")!({}, ctx),
		switchSession: () => events.get("session_shutdown")!({ reason: "new" }, ctx),
		close: () => events.get("session_shutdown")!({ reason: "quit" }, ctx),
		auto: (cmd: string) => auto.handler(cmd, ctx),
		commands: auto.getArgumentCompletions("").map(cmd => cmd.value),
		lastNotification: () => notifications.at(-1),
		modelLookups: () => modelLookups,
		call: (toolName: string, input: object, toolCallId: string, opts?: { headless?: boolean; parentToolCallId?: string }) =>
			events.get("tool_call")!({ toolName, toolCallId, input, parentToolCallId: opts?.parentToolCallId }, opts?.headless ? { ...ctx, hasUI: false } : ctx),
	};
}

test("one live policy; counts actual prompts and redacted fast paths across instances, not legacy or delegated records", async () => {
	const dir = mkdtempSync(join(tmpdir(), "guardian-coverage-"));
	const agent = join(dir, "agent");
	const cwd = join(dir, "workspace");
	mkdirSync(agent); mkdirSync(cwd);
	const settings = join(agent, "auto-mode.json");
	writeFileSync(settings, JSON.stringify({ enabled: true, profile: "strict", trustedTools: ["mcp__fixture__status"], preserved: "setting" }));
	const receipt = join(agent, "auto-mode-audit.jsonl");
	writeFileSync(receipt, `${JSON.stringify({ timestamp: 1, toolName: "bash", classifier: "legacy", summary: "legacy", verdict: "ask", outcome: "allowed_user" })}\n`);
	writeFileSync(join(cwd, "private-fixture-name.md"), "not sent anywhere");
	const old = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agent;
	const first = instance(cwd);
	try {
		await first.start();
		for (const removed of ["strict", "balanced", "relaxed"]) expect(first.commands).not.toContain(removed);
		await first.auto("off");
		await first.auto("relaxed"); // A legacy alias does not change policy or re-enable Guardian.
		expect(first.lastNotification()).toContain("one policy");
		const migrated = JSON.parse(readFileSync(settings, "utf8"));
		expect(migrated).toMatchObject({ enabled: false, preserved: "setting" });
		expect(migrated).not.toHaveProperty("profile");
		await first.auto("on");
		const startupLookups = first.modelLookups();
		expect(await first.call("read", { path: "private-fixture-name.md" }, "1")).toBeUndefined();
		expect(await first.call("mcp__fixture__status", { marker: "trusted-input-not-retained" }, "2")).toBeUndefined();
		expect(await first.call("codemode", { code: 'return await tools.read({path: "delegated-parent-not-retained"});' }, "outer")).toBeUndefined();
		expect(await first.call("read", { path: "auth.json" }, "nested", { parentToolCallId: "outer" })).toMatchObject({ block: true });
		expect(await first.call("read", { path: "auth.json" }, "headless", { headless: true })).toMatchObject({ block: true });
		await first.auto("log");
		expect(first.lastNotification()).toContain("1/4 completed decisions (25.0%)");
		expect(first.modelLookups()).toBe(startupLookups);
		await first.switchSession();
		await first.start();
		await first.auto("log");
		expect(first.lastNotification()).toContain("No tool calls evaluated yet in this session");
		await first.close();
		const second = instance(cwd);
		try {
			await second.start();
			await second.auto("log all");
			expect(second.lastNotification()).toContain("Retained audit window (not lifetime): Prompts shown: 1/4 completed decisions (25.0%)");
			expect(second.lastNotification()).not.toContain("legacy");
			const saved = readFileSync(receipt, "utf8");
			for (const secret of ["private-fixture-name.md", "trusted-input-not-retained", "delegated-parent-not-retained", "auth.json"]) expect(saved).not.toContain(secret);
			const metadata = saved.trim().split("\n").map(line => JSON.parse(line));
			expect(metadata.map(row => row.prompted)).toEqual([undefined, false, false, true, false]);
			expect(metadata.map(row => row.outcome)).toEqual(["allowed_user", "fast_path", "fast_path", "blocked_user", "blocked_auto"]);
		} finally { await second.close(); }
	} finally {
		await first.close();
		if (old === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = old;
		rmSync(dir, { recursive: true, force: true });
	}
});
