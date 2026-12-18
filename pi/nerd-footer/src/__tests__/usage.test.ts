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
