import { expect, test } from "bun:test";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { UsageTracker } from "../providers/usage.ts";

function message(output: number, durationMs?: number): AssistantMessage {
	return {
		role: "assistant",
		usage: { input: 0, output, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
		durationMs,
	};
}

test("a late tool call uses the full model duration, not just the visible JSON burst", () => {
	let now = 1000;
	const tracker = new UsageTracker(() => {}, () => now);
	tracker.onMessageStart("assistant");
	now = 5900;
	tracker.onMessageUpdate("assistant", { type: "toolcall_delta", delta: "{}" });
	now = 6000;
	tracker.onMessageEnd(message(300, 6000));
	expect(tracker.getDisplayedTps()).toEqual({ tps: 50, live: false });

	now += 30_000;
	tracker.onMessageStart("toolResult");
	tracker.onMessageEnd({ role: "toolResult" });
	tracker.onAgentSettled();
	expect(tracker.getDisplayedTps()).toEqual({ tps: 50, live: false });
});

test("only fresh assistant output updates the live estimate; older hosts use elapsed call time", () => {
	let now = 1000;
	const tracker = new UsageTracker(() => {}, () => now);
	tracker.onMessageStart("assistant");
	now += 1000;
	tracker.onMessageUpdate("assistant", { type: "text_delta", delta: "a".repeat(160) });
	expect(tracker.getDisplayedTps()).toEqual({ tps: 40, live: true });
	now += 1000;
	tracker.onMessageUpdate("assistant", { type: "text_end" });
	expect(tracker.getDisplayedTps()).toEqual({ tps: 40, live: true });
	tracker.onMessageUpdate("assistant", { type: "thinking_delta", delta: "…", partial: { usage: { output: 100 } } });
	expect(tracker.getDisplayedTps()).toEqual({ tps: 50, live: true });
	tracker.onMessageEnd(message(120));
	expect(tracker.getDisplayedTps()).toEqual({ tps: 60, live: false });
});

test("settling an interrupted stream discards live data and ignores late events", () => {
	let now = 0;
	const tracker = new UsageTracker(() => {}, () => now);
	tracker.onMessageStart("assistant");
	now += 1000;
	tracker.onMessageUpdate("assistant", { type: "text_delta", delta: "test" });
	tracker.onAgentSettled();
	now += 1000;
	tracker.onMessageUpdate("assistant", { type: "text_delta", delta: "late" });
	tracker.onMessageEnd(message(100));
	expect(tracker.getDisplayedTps()).toBeNull();
});

test("usage snapshots read legacy history only once per calculation and preserve invalidation", () => {
	const tracker = new UsageTracker(() => {});
	let session = "first";
	let leaf = "one";
	let reads = 0;
	const usage = { input: 5, output: 3, cacheRead: 15, cacheWrite: 0, cost: { total: 0.25 } };
	let entries = [{ type: "message", message: { role: "assistant", usage } }, { type: "message", message: { role: "user" } }];
	const manager = {
		getSessionId: () => session,
		getLeafId: () => leaf,
		getEntries: () => { reads++; return entries.slice(); },
	};
	const ctx = { sessionManager: manager } as never;
	const first = tracker.computeUsageStats(ctx);
	expect(first).toEqual({ input: 5, output: 3, cacheRead: 15, cacheWrite: 0, cost: 0.25, latestCacheHitRate: 75 });
	expect(reads).toBe(1);
	expect(tracker.computeUsageStats(ctx)).toBe(first);
	expect(reads).toBe(2); // Legacy hosts still need a history read to establish the count.
	entries = [...entries, { type: "message", message: { role: "assistant", usage } }];
	expect(tracker.computeUsageStats(ctx).output).toBe(6);
	expect(reads).toBe(3);
	leaf = "branch";
	expect(tracker.computeUsageStats(ctx).output).toBe(6);
	expect(reads).toBe(4);
	session = "second";
	entries = entries.slice(1, 2);
	expect(tracker.computeUsageStats(ctx).output).toBe(0);
	expect(reads).toBe(5);
	tracker.invalidateCache();
	expect(tracker.computeUsageStats(ctx).latestCacheHitRate).toBeNull();
	expect(reads).toBe(6);
});

test("modern usage cache hits do not copy history and resets read it once", () => {
	const tracker = new UsageTracker(() => {});
	let reads = 0;
	let count = 1;
	const manager = {
		getSessionId: () => "session",
		getLeafId: () => "leaf",
		getEntryCount: () => count,
		getEntries: () => {
			reads++;
			return Array.from({ length: count }, () => ({ type: "usage", usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost: { total: 0.5 } } }));
		},
	};
	const ctx = { sessionManager: manager } as never;
	const first = tracker.computeUsageStats(ctx);
	expect(first).toEqual({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost: 0.5, latestCacheHitRate: null });
	expect(tracker.computeUsageStats(ctx)).toBe(first);
	expect(reads).toBe(1);
	count = 2;
	expect(tracker.computeUsageStats(ctx).output).toBe(4);
	expect(reads).toBe(2);
	tracker.reset();
	expect(tracker.computeUsageStats(ctx).output).toBe(4);
	expect(reads).toBe(3);
});
