import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { DisplayedTps, UsageStats } from "../types.ts";

type AssistantMessageStreamEvent = { type: string; delta?: string; partial?: { usage?: { output?: number } } };

interface CachedUsageStats {
	sessionId: string;
	leafId: string | null;
	entryCount: number;
	stats: UsageStats;
}

export class UsageTracker {
	private cachedUsage: CachedUsageStats | null = null;
	private stream: { startedAt: number; chars: number; output: number; lastRenderAt: number } | null = null;
	private displayedTps: DisplayedTps | null = null;

	private readonly onRender: () => void;
	private readonly now: () => number;

	constructor(onRender: () => void, now = () => Date.now()) {
		this.onRender = onRender;
		this.now = now;
	}

	invalidateCache(): void {
		this.cachedUsage = null;
	}

	reset(): void {
		this.cachedUsage = null;
		this.stream = null;
		this.displayedTps = null;
	}

	computeUsageStats(ctx: ExtensionContext): UsageStats {
		const sm = ctx.sessionManager as ExtensionContext["sessionManager"] & { getEntryCount?(): number };
		const sessionId = sm.getSessionId();
		const leafId = sm.getLeafId();
		let entries: ReturnType<typeof sm.getEntries> | undefined;
		const entryCount =
			typeof sm.getEntryCount === "function" ? sm.getEntryCount() : (entries = sm.getEntries()).length;

		if (
			this.cachedUsage &&
			this.cachedUsage.sessionId === sessionId &&
			this.cachedUsage.leafId === leafId &&
			this.cachedUsage.entryCount === entryCount
		) {
			return this.cachedUsage.stats;
		}

		let input = 0;
		let output = 0;
		let cacheRead = 0;
		let cacheWrite = 0;
		let cost = 0;
		let latestCacheHitRate: number | null = null;

		for (const entry of entries ?? sm.getEntries()) {
			if (entry.type === "message" && "message" in entry && entry.message && (entry.message as { role?: string }).role === "assistant") {
				const m = entry.message as AssistantMessage;
				if (!m.usage) continue;
				input += m.usage.input;
				output += m.usage.output;
				cacheRead += m.usage.cacheRead;
				cacheWrite += m.usage.cacheWrite;
				cost += m.usage.cost.total;
				const latestPromptTokens = m.usage.input + m.usage.cacheRead + m.usage.cacheWrite;
				if (latestPromptTokens > 0) {
					latestCacheHitRate = (m.usage.cacheRead / latestPromptTokens) * 100;
				}
			} else if (entry.type === "usage" && "usage" in entry && entry.usage) {
				const u = entry.usage as AssistantMessage["usage"];
				input += u.input;
				output += u.output;
				cacheRead += u.cacheRead;
				cacheWrite += u.cacheWrite;
				cost += u.cost.total;
			}
		}

		const stats: UsageStats = { input, output, cacheRead, cacheWrite, cost, latestCacheHitRate };
		this.cachedUsage = { sessionId, leafId, entryCount, stats };
		return stats;
	}

	onMessageStart(role: string, timestamp?: number): void {
		if (role !== "assistant") return;
		this.stream = { startedAt: timestamp ?? this.now(), chars: 0, output: 0, lastRenderAt: 0 };
		this.displayedTps = null;
	}

	onMessageUpdate(role: string, ev: AssistantMessageStreamEvent): void {
		const stream = this.stream;
		if (role !== "assistant" || !stream) return;

		const delta =
			ev.type === "text_delta" || ev.type === "thinking_delta" || ev.type === "toolcall_delta"
				? ev.delta
				: undefined;
		const output = ev.partial?.usage?.output ?? 0;
		stream.chars += delta?.length ?? 0;
		// Once the provider reports counts, only a new count advances the sample.
		if (output > stream.output) stream.output = output;
		else if (stream.output || !delta) return;

		const now = this.now();
		const elapsedMs = now - stream.startedAt;
		if (elapsedMs < 250) return;
		this.displayedTps = { tps: ((stream.output || stream.chars / 4) * 1000) / elapsedMs, live: true };
		if (now - stream.lastRenderAt >= 200) {
			stream.lastRenderAt = now;
			this.onRender();
		}
	}

	onMessageEnd(message: AssistantMessage | { role: string }): void {
		const stream = this.stream;
		if (message.role !== "assistant" || !stream) return;
		const m = message as AssistantMessage;
		// Final usage includes hidden reasoning, which can precede the first visible delta by seconds.
		const elapsedMs = m.durationMs ?? (this.now() - stream.startedAt);
		const output = m.usage?.output || stream.output || stream.chars / 4;
		this.displayedTps = elapsedMs >= 50 && output > 0 ? { tps: (output * 1000) / elapsedMs, live: false } : null;
		this.stream = null;
		this.onRender();
	}

	onAgentSettled(): void {
		this.stream = null;
		if (this.displayedTps?.live) this.displayedTps = null;
	}

	getDisplayedTps(): DisplayedTps | null {
		return this.displayedTps;
	}
}
