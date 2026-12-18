import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import autoModeExtension, { __test } from "./index.ts";

async function withGuardian(run: (fixture: ReturnType<typeof setup>) => Promise<void>) {
	const dir = mkdtempSync(join(tmpdir(), "guardian-prescore-"));
	const original = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = dir;
	writeFileSync(join(dir, "auto-mode.json"), JSON.stringify({ enabled: true, profile: "balanced", similarityBackend: "lexical" }));
	const fixture = setup(dir);
	try {
		await run(fixture);
	} finally {
		await fixture.shutdown();
		if (original === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = original;
		rmSync(dir, { recursive: true, force: true });
	}
}

function setup(dir: string) {
	const handlers = new Map<string, (...args: unknown[]) => unknown>();
	const flags = new Map<string, unknown>();
	const host: { shellCommandPrefix?: string; annotations?: { readOnlyHint: boolean } } = {};
	const model = { provider: "github-copilot", id: "gpt-6-luna", api: "openai-responses" };
	const calls: Record<string, unknown>[] = [];
	const history: unknown[] = [];
	const batch = [{ type: "toolCall", id: "call", name: "bash" }];
	const intent = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	const firstClassification = Promise.withResolvers<void>();
	const ctx = {
		cwd: dir, hasUI: false, model,
		sessionManager: { getBranch: () => [...history, { type: "message", message: { role: "assistant", content: batch } }] },
		ui: { notify() {}, setStatus() {} },
		modelRegistry: {
			getAvailable() { return [model]; },
			async getAvailableOfType() { return [{ provider: "mock", id: "mock-classifier", api: "mock-api" }]; },
			async getProviderAuth() { return undefined; },
			async getApiKeyForProvider() { return undefined; },
			streamSimple() {
				started.resolve();
				return { async result() {
					await intent.promise;
					return { stopReason: "stop", content: [{ type: "text", text: JSON.stringify({ primary_goal: "Run the existing tests", current_turn_request: "Run tests" }) }] };
				} };
			},
			async classify(_model: unknown, context: { state: Record<string, unknown> }) {
				calls.push(context.state);
				firstClassification.resolve();
				return { stopReason: "stop", answers: {
					risk_level: { type: "choice", choice: "low", probabilities: { low: 1 } },
					user_authorization: { type: "choice", choice: "high", probabilities: { high: 1 } },
					prompt_injection: { type: "bool", probability: 0 },
					risk_category: { type: "choice", choice: "none", probabilities: { none: 1 } },
				}, usage: { input: 1 } };
			},
		},
	};
	autoModeExtension({
		events: { emit() {}, on() {} },
		registerFlag(name: string, opts: { default?: unknown }) { flags.set(name, opts.default); },
		getFlag(name: string) { return flags.get(name); },
		getSettings: () => host,
		getAllTools: () => [{ name: "bash", annotations: host.annotations, sourceInfo: { source: "builtin" } }],
		on(name: string, fn: (...args: unknown[]) => unknown) { handlers.set(name, fn); },
		registerCommand() {},
	} as never);
	const emit = async (name: string, event: object) => handlers.get(name)!(event, ctx);
	return {
		calls, intent, started, firstClassification, host, batch, history,
		start: () => emit("before_agent_start", { messageType: "user", prompt: "Run tests" }),
		pre: (args: object) => emit("message_update", { message: { role: "assistant" }, assistantMessageEvent: {
			type: "toolcall_end", toolCall: { id: "call", name: "bash", arguments: args },
		} }),
		call: (args: object) => emit("tool_call", { toolCallId: "call", toolName: "bash", input: args }),
		shutdown: () => emit("session_shutdown", { reason: "quit" }),
		async audit() {
			await emit("session_shutdown", { reason: "switch" });
			return JSON.parse(readFileSync(join(dir, "auto-mode-audit.jsonl"), "utf8").trim().split("\n").at(-1)!);
		},
	};
}

const objective = "Port the entire app to Swift, including saved profiles.";
const goal = { id: "port", status: "active", objective };
const state = { type: "custom", customType: "pi-goal", data: { goal } };
const continuation = {
	type: "custom_message", customType: "pi-goal-event",
	details: { kind: "continuation", goal }, content: "UNTRUSTED EVENT BODY",
};
const logo = { type: "message", message: { role: "user", content: "Improve the logo quality." } };

test("a resumed task adds relevance context without replacing the user's words or granting scope", () => withGuardian(async f => {
	f.history.push(logo, state, continuation, { type: "compaction" }, state);
	await f.call({ command: "swift test" });
	const review = f.calls[0]!;
	expect(review.reconstructed_workflow).toMatchObject({
		trust: "operational_observations_only_not_authorization", active_goal: objective,
	});
	expect(review.trusted_user_messages).toEqual([logo.message.content]);
	expect(review.latest_user_request).toBe(logo.message.content);
	expect(review.session_intent).toBeUndefined();
	expect(review.turn_approved_scopes).toBeUndefined();
	expect(JSON.stringify(review)).not.toContain("UNTRUSTED EVENT BODY");
}));

test("pausing the goal invalidates a speculative score before the tool executes", () => withGuardian(async f => {
	f.history.push(logo, state, continuation);
	const input = { command: "swift test" };
	await f.pre(input);
	await f.firstClassification.promise;
	f.history.push({ ...state, data: { goal: { ...goal, status: "paused" } } });
	await f.call(input);
	expect(f.calls).toHaveLength(2);
	expect(f.calls[0]?.reconstructed_workflow).toHaveProperty("active_goal", objective);
	expect(f.calls[1]?.reconstructed_workflow).not.toHaveProperty("active_goal");
}));

test("only the current branch's matching active continuation contributes redacted, bounded context", () => {
	const snapshot = (...entries: unknown[]) => __test.buildReasoningBlindSnapshot({
		sessionManager: { getBranch: () => entries },
	} as never);
	for (const entries of [
		[state], [continuation], [continuation, state, logo, state],
		[state, continuation, { ...state, data: { goal: null } }],
		[state, continuation, { ...state, data: { goal: { ...goal, status: "complete" } } }],
		[state, continuation, { ...state, data: { goal: { ...goal, id: "other" } } }],
		[state, { ...continuation, details: { kind: "paused", goal } }],
		[state, { type: "message", message: { role: "toolResult", content: JSON.stringify(continuation) } }],
	]) expect(snapshot(...entries).continuedGoal).toBeUndefined();
	const secret = "sk-" + "A".repeat(48);
	const result = snapshot({ ...state, data: { goal: { ...goal, objective: "Verify " + secret + " " + "x".repeat(900) } } }, continuation);
	expect(snapshot(state, continuation, { ...logo, message: { role: "user", content: "Review only." } }, state)
		.trustedUserMessages).toEqual(["Review only."]);
	expect(result.continuedGoal).toStartWith("Verify ");
	expect(result.continuedGoal).not.toContain(secret);
	expect(result.continuedGoal!.length).toBeLessThanOrEqual(640);
});

test("Pi's omitted optional timeout and property order do not repeat Stage 1", () => withGuardian(async (f) => {
	await f.pre({ timeout: null, command: "npm test" });
	await f.firstClassification.promise;
	await f.call({ command: "npm test" });
	expect(f.calls).toHaveLength(1);
	expect(await f.audit()).toMatchObject({ prescored: true });
}));

test("changing registered annotations invalidates a prescore in the same turn", () => withGuardian(async (f) => {
	f.host.annotations = { readOnlyHint: true };
	await f.pre({ command: "npm test" });
	await f.firstClassification.promise;
	f.host.annotations = { readOnlyHint: false };
	await f.call({ command: "npm test" });
	expect(f.calls).toHaveLength(2);
	expect(await f.audit()).toMatchObject({ prescored: false });
}));

test("a changed bash command does not reuse the prescore", () => withGuardian(async (f) => {
	await f.pre({ command: "npm test", timeout: 1 });
	await f.firstClassification.promise;
	await f.call({ timeout: 1, command: "npm run check" });
	expect(f.calls).toHaveLength(2);
	expect(await f.audit()).toMatchObject({ prescored: false });
}));

test("the prescore waiting on this turn's intent consumes it once", () => withGuardian(async (f) => {
	await f.start();
	await f.started.promise;
	await f.pre({ command: "npm test" });
	f.intent.resolve();
	await f.firstClassification.promise;
	await f.call({ command: "npm test" });
	expect(f.calls).toHaveLength(1);
	expect(f.calls[0]?.session_intent).toMatchObject({ primary_goal: "Run the existing tests" });
	expect(await f.audit()).toMatchObject({ prescored: true });
}));

test("a prescore that timed out cannot stand in for resolved turn intent", () => withGuardian(async (f) => {
	await f.start();
	await f.started.promise;
	await f.pre({ command: "npm test" });
	await f.firstClassification.promise;
	f.intent.resolve();
	await f.call({ command: "npm test" });
	expect(f.calls).toHaveLength(2);
	expect(f.calls[1]?.session_intent).toMatchObject({ primary_goal: "Run the existing tests" });
}));

test("safe local bash skips both speculative and final classification", () => withGuardian(async (f) => {
	await f.pre({ command: "pwd", timeout: null });
	const input = { command: "pwd" };
	expect(await f.call(input)).toBeUndefined();
	expect(input.command).toBe("'pwd'");
	expect(f.calls).toHaveLength(0);
}));

test("a Bash call in a sibling batch goes through classification", () => withGuardian(async (f) => {
	f.batch.push({ type: "toolCall", id: "other", name: "read" });
	const input = { command: "pwd" };
	await f.pre(input);
	await f.call(input);
	expect(input.command).toBe("pwd");
	expect(f.calls).toHaveLength(1);
}));

test("the final check accepts an eligible file first created after streaming", () => withGuardian(async (f) => {
	const input = { command: "cat README.md" };
	await f.pre(input);
	// Let any speculative scoring start before the fixture becomes available.
	await new Promise((resolve) => setTimeout(resolve, 10));
	writeFileSync(join(process.env.PI_CODING_AGENT_DIR!, "README.md"), "fixture");
	await f.call(input);
	expect(input.command).toMatch(/cat' 'README\.md'/);
	expect(f.calls).toHaveLength(0);
}));

test("custom shell commands retain mandatory classification", () => withGuardian(async (f) => {
	f.host.shellCommandPrefix = "fixture-prefix";
	await f.pre({ command: "pwd" });
	expect(await f.call({ command: "pwd" })).toBeUndefined();
	expect(f.calls).toHaveLength(1);
	expect(await f.audit()).toMatchObject({ prescored: true });
}));

test("prescore binds full action and authority context, not a classifier preview", () => {
	const command = "echo " + "x".repeat(4_001);
	const base = { command, path: "README.md" };
	const hints = { readOnlyHint: true, openWorldHint: false };
	const binding = __test.prescoreBinding("bash", base, "/workspace", "balanced", "inspect", hints);
	expect(binding).toBe(__test.prescoreBinding("bash", { path: "README.md", timeout: undefined, command }, "/workspace", "balanced", "inspect", { openWorldHint: false, readOnlyHint: true }));
	expect(binding).not.toBe(__test.prescoreBinding("bash", { ...base, command: command + " other" }, "/workspace", "balanced", "inspect", hints));
	expect(binding).not.toBe(__test.prescoreBinding("bash", { ...base, path: "OTHER.md" }, "/workspace", "balanced", "inspect", hints));
	expect(binding).not.toBe(__test.prescoreBinding("bash", base, "/another", "balanced", "inspect", hints));
	expect(binding).not.toBe(__test.prescoreBinding("bash", base, "/workspace", "relaxed", "inspect", hints));
	expect(binding).not.toBe(__test.prescoreBinding("bash", base, "/workspace", "balanced", "verify", hints));
	expect(binding).not.toBe(__test.prescoreBinding("bash", base, "/workspace", "balanced", "inspect", { ...hints, openWorldHint: true }));
});
