import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setImmediate } from "node:timers/promises";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import guardian from "./index.ts";
import { SessionHealth, TrackedPrescoreCache, formatHealthSummary, formatHealthDetails, aggregateRetainedHealth, type EmbeddingStatus } from "./health.ts";
import type { AuditEntry } from "./types.ts";

const lexical: EmbeddingStatus = { enabled: false, sourceKnown: false, total: 0, embedded: 0 };
const embeddings: EmbeddingStatus = { enabled: true, model: "fixture/model", sourceKnown: true, embedded: 0, total: 25 };
function uiFixture() {
	const notifications: string[] = [];
	return { notifications, ctx: { hasUI: true, ui: { notify: (message: string) => notifications.push(message) } } as never as ExtensionContext };
}

test("health tracks distinct attempts, failure reasons, one warning per streak, recovery and reset", () => {
	const h = new SessionHealth(), { ctx, notifications } = uiFixture();
	for (let i = 0; i < 5; i++) h.beginReview("stage2", ctx)({ success: false, reason: "length" });
	expect(h.counters.stage2).toMatchObject({ attempted: 5, succeeded: 0, failed: 5, consecutiveFailures: 5, failuresByReason: { length: 5 } });
	expect(notifications).toHaveLength(1);
	expect(notifications[0]).toContain("See /auto health");
	expect(formatHealthSummary(h.counters, lexical)).toContain("Stage 2: 0/5 ok (length=5)");
	h.beginReview("stage2", ctx)({ success: true, cleared: true });
	expect(h.counters.stage2.consecutiveFailures).toBe(0);
	for (let i = 0; i < 3; i++) h.beginReview("stage2", ctx)({ success: false, reason: "parse_error" });
	expect(notifications).toHaveLength(2);
	expect(h.counters.stage2.failuresByReason.parse).toBe(3);
	h.beginReview("intent", ctx)({ success: false, reason: "aborted" });
	expect(h.counters.intent.consecutiveFailures).toBe(0);
	h.beginReview("stage3", ctx)({ success: false, reason: "provider_error" });
	h.beginReview("stage3", ctx)({ success: true, escalated: true });
	expect(h.counters.stage3).toMatchObject({ attempted: 2, succeeded: 1, failed: 1, escalated: 1, failuresByReason: { provider: 1 } });
	const old = h.beginReview("intent", ctx);
	h.reset();
	old({ success: false, reason: "timeout" });
	expect(h.counters.intent.attempted).toBe(0);
	expect(h.counters.stage2.failed).toBe(0);
});

test("embedding failure notification is bounded, reset by recovery or config changes", () => {
	const h = new SessionHealth(), { ctx, notifications } = uiFixture();
	for (let i = 0; i < 4; i++) h.beginBackfill(ctx)(false, embeddings, "backend_unavailable");
	expect(notifications).toHaveLength(1);
	expect(notifications[0]).toContain("0/25");
	expect(formatHealthSummary(h.counters, embeddings)).toContain("0/25 embedded");
	h.beginBackfill(ctx)(true, { ...embeddings, embedded: 25 });
	h.beginBackfill(ctx)(false, embeddings, "request_failed");
	expect(notifications).toHaveLength(2);
	h.resetWarnings();
	h.beginBackfill(ctx)(false, embeddings, "request_failed");
	expect(notifications).toHaveLength(3);
	h.beginQuery()("hit"); h.beginQuery()("miss", "recovered"); h.beginQuery()("error", "request_failed");
	expect(h.counters.embeddings).toMatchObject({ attempted: 3, hits: 1, misses: 2, failed: 1,
		backfillSucceeded: 1, backfillFailed: 6, lastError: "request_failed" });
});

test("prescore and audit counters are exact and retained deltas do not duplicate attempts", () => {
	const h = new SessionHealth(), { ctx } = uiFixture();
	const cache = new TrackedPrescoreCache<number>(h);
	cache.set("a", 1); cache.set("b", 2); cache.set("c", 3);
	cache.consume("a", true); cache.delete("b"); cache.clear();
	expect(h.counters.prescore).toEqual({ started: 3, hits: 1, discarded: 2 });
	const done = h.beginAuditWrite(); done(false);
	expect(formatHealthSummary(h.counters, lexical)).toContain("Audit writer degraded");
	h.beginAuditWrite()(true);
	expect(h.counters.audit).toEqual({ written: 1, failed: 1, degraded: false });
	h.beginReview("intent", ctx)({ success: false, reason: "timeout" });
	const row = (health: ReturnType<typeof h.takeDelta>, decisionMs: number, prompted: boolean) => ({
		timestamp: 1, outcome: "allowed", prompted, timings: { decisionMs }, health: health ?? {},
	}) as AuditEntry;
	const rows = [row(h.takeDelta(), 10, true), row(h.takeDelta(), 20, false)];
	expect(aggregateRetainedHealth(rows).counters.intent).toMatchObject({ attempted: 1, failed: 1, failuresByReason: { timeout: 1 } });
	h.recordDecision(rows[0]); h.recordDecision(rows[1]);
	const report = formatHealthDetails(h, lexical, rows);
	expect(report).toContain("Retained audit window (not lifetime)");
	expect(report).toContain("Prompts: 1/2 (50.0%)");
	expect(report).toContain("Decision latency p50/p95: 10.0ms / 20.0ms");
	expect(report).toContain("Prescore hits: 1/3 (33.3%)");
	expect(report).toContain("1 recorded write failures");
});

test("runtime commands expose actual failed intent and Stage 2 attempts without raw prompts", async () => {
	const home = mkdtempSync(join(tmpdir(), "guardian-health-"));
	const old = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = home;
	const handlers = new Map<string, (...args: any[]) => any>();
	const commands = new Map<string, { handler: (...args: any[]) => any; getArgumentCompletions: (prefix: string) => { value: string }[] }>();
	const notifications: Array<{ message: string; level: string }> = [];
	let recovered = false;
	const model = { provider: "fixture", id: "model", api: "fixture" };
	const choice = (value: string) => ({ type: "choice", choice: value, probabilities: { [value]: 1 } });
	const prompt = "Private fixture prompt should not appear in health diagnostics";
	try {
		writeFileSync(join(home, "auto-mode.json"), JSON.stringify({ enabled: true, stage2Model: "session", stage3Enabled: false, similarityBackend: "lexical" }));
		guardian({
			on: (name: string, handler: (...args: any[]) => any) => handlers.set(name, handler),
			events: { on() {}, emit() {} }, registerFlag() {}, getFlag() {}, getAllTools: () => [],
			registerCommand: (name: string, command: never) => commands.set(name, command),
		} as never);
		const ctx = {
			cwd: home, hasUI: true, model, sessionManager: { getBranch: () => [{ type: "message", message: { role: "user", content: prompt } }] },
			ui: { setStatus() {}, notify: (message: string, level: string) => notifications.push({ message, level }), async select() { return "Block once"; } },
			modelRegistry: {
				getAvailableOfType: async () => [model], getAvailable: () => [model],
				classify: async () => ({ modelId: "fixture/model", stopReason: "stop", answers: {
					risk_level: choice("high"), user_authorization: choice("unknown"), risk_category: choice("none"),
					prompt_injection: { type: "bool", probability: 0 },
				} }),
				streamSimple: (_: unknown, { systemPrompt }: { systemPrompt: string }) => ({ async result() {
					if (!recovered) return { stopReason: "length", content: [] };
					const value = systemPrompt.startsWith("You are Stage 2") ? { verdict: "allow" } : { primary_goal: prompt, current_turn_request: prompt };
					return { stopReason: "stop", content: [{ type: "text", text: JSON.stringify(value) }] };
				} }),
			},
		};
		const auto = commands.get("auto")!;
		expect(auto.getArgumentCompletions("hea").map(x => x.value)).toEqual(["health"]);
		await handlers.get("session_start")!({}, ctx);
		let id = 0;
		const turn = async () => {
			await handlers.get("before_agent_start")!({ messageType: "user", prompt }, ctx);
			await setImmediate();
			return handlers.get("tool_call")!({ toolCallId: String(++id), toolName: "fixture_lookup", input: { query: "fixture" } }, ctx);
		};
		for (let i = 0; i < 4; i++) expect(await turn()).toMatchObject({ block: true });
		const warnings = () => notifications.filter(n => n.level === "warning" && n.message.includes("consecutive failures"));
		expect(warnings()).toHaveLength(2);
		await auto.handler("status", ctx);
		expect(notifications.at(-1)?.message).toContain("Health: ⚠ Intent: 0/4 ok (length=4)");
		expect(notifications.at(-1)?.message).toContain("Stage 2: 0/4 ok (length=4)");
		await auto.handler("health", ctx);
		const report = notifications.at(-1)!.message;
		expect(report).toContain("Intent: 0/4 (0.0%) ok, 4 failed (length=4)");
		expect(report).toContain("Stage 2: 0/4 (0.0%) ok, 4 failed (length=4)");
		expect(report).not.toContain(prompt);
		recovered = true;
		expect(await turn()).toBeUndefined();
		recovered = false;
		for (let i = 0; i < 3; i++) await turn();
		expect(warnings()).toHaveLength(4);
		await handlers.get("session_start")!({}, ctx);
		await auto.handler("health", ctx);
		expect(notifications.at(-1)?.message.split("Retained audit window")[0]).toContain("Intent: 0/0 (n/a)");
	} finally {
		await handlers.get("session_shutdown")?.({ reason: "quit" });
		if (old === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = old;
		rmSync(home, { recursive: true, force: true });
	}
});

test("Guardian production TypeScript modules have no circular local imports", () => {
	const root = new URL(".", import.meta.url);
	const names = readdirSync(root).filter(name => name.endsWith(".ts") && !name.endsWith(".test.ts"));
	const edges = new Map(names.map(name => [name, [...readFileSync(new URL(name, root), "utf8").matchAll(/(?:from|import)\s*["']\.\/([^"']+\.ts)["']/g)]
		.map(m => m[1]!).filter(path => names.includes(path))]));
	const done = new Set<string>();
	const visit = (name: string, stack: string[]) => {
		if (stack.includes(name)) throw new Error("Circular import: " + [...stack, name].join(" -> "));
		if (done.has(name)) return;
		for (const dependency of edges.get(name) ?? []) visit(dependency, [...stack, name]);
		done.add(name);
	};
	for (const name of names) visit(name, []);
	expect(done.size).toBe(names.length);
});
