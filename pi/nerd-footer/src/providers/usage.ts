import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AssistantMessageStreamEvent, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { DisplayedTps, UsageStats } from "../types.ts";

interface CachedUsageStats {
	sessionId: string;
	leafId: string | null;
	entryCount: number;
	stats: UsageStats;
}

export class UsageTracker {
	private cachedUsage: CachedUsageStats | null = null;
	private streamFirstDeltaAt: number | null = null;
	private streamStartAt: number | null = null;
	private streamDeltaChars = 0;
	private streamPartialOutputTokens = 0;
	private isStreamingAssistant = false;
	private lastTps: number | null = null;
	private lastTpsRenderAt = 0;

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
		this.isStreamingAssistant = false;
		this.streamStartAt = null;
		this.streamFirstDeltaAt = null;
		this.streamDeltaChars = 0;
		this.streamPartialOutputTokens = 0;
		this.lastTps = null;
		this.lastTpsRenderAt = 0;
	}

	computeUsageStats(ctx: ExtensionContext): UsageStats {
		const sm = ctx.sessionManager;
		const sessionId = sm.getSessionId();
		const leafId = sm.getLeafId();
		const entryCount =
			typeof sm.getEntryCount === "function" ? sm.getEntryCount() : sm.getEntries().length;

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

		for (const entry of sm.getEntries()) {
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

	onMessageStart(role: string): void {
		if (role !== "assistant") return;
		this.isStreamingAssistant = true;
		this.streamStartAt = this.now();
		this.streamFirstDeltaAt = null;
		this.streamDeltaChars = 0;
		this.streamPartialOutputTokens = 0;
	}

	onMessageUpdate(role: string, ev: AssistantMessageStreamEvent): void {
		if (role !== "assistant") return;
		const now = this.now();

		if (
			(ev.type === "text_delta" || ev.type === "thinking_delta" || ev.type === "toolcall_delta") &&
			typeof ev.delta === "string"
		) {
			if (this.streamFirstDeltaAt === null) this.streamFirstDeltaAt = now;
			this.streamDeltaChars += ev.delta.length;
		}

		if (ev.partial?.usage?.output && ev.partial.usage.output > 0) {
			if (this.streamFirstDeltaAt === null) this.streamFirstDeltaAt = now;
			this.streamPartialOutputTokens = ev.partial.usage.output;
		}

		if (now - this.lastTpsRenderAt >= 200) {
			this.lastTpsRenderAt = now;
			this.onRender();
		}
	}

	onMessageEnd(message: AssistantMessage | { role: string }): void {
		if (message.role !== "assistant") return;
		const m = message as AssistantMessage;
		const now = this.now();
		const startRef = this.streamFirstDeltaAt ?? this.streamStartAt;
		const elapsedSec = startRef !== null ? (now - startRef) / 1000 : 0;
		const outTokens =
			m.usage?.output > 0
				? m.usage.output
				: this.streamPartialOutputTokens > 0
					? this.streamPartialOutputTokens
					: this.streamDeltaChars / 4;

		if (elapsedSec >= 0.05 && outTokens > 0) {
			this.lastTps = outTokens / elapsedSec;
		}

		this.isStreamingAssistant = false;
		this.streamStartAt = null;
		this.streamFirstDeltaAt = null;
		this.streamDeltaChars = 0;
		this.streamPartialOutputTokens = 0;
		this.onRender();
	}

	onAgentSettled(): void {
		this.isStreamingAssistant = false;
	}

	getDisplayedTps(): DisplayedTps | null {
		if (this.isStreamingAssistant && this.streamFirstDeltaAt !== null) {
			const elapsedSec = (this.now() - this.streamFirstDeltaAt) / 1000;
			if (elapsedSec >= 0.25) {
				const estTokens =
					this.streamPartialOutputTokens > 0
						? this.streamPartialOutputTokens
						: this.streamDeltaChars / 4;
				if (estTokens > 0) {
					return { tps: estTokens / elapsedSec, live: true };
				}
			}
		}
		if (this.lastTps !== null && this.lastTps > 0) {
			return { tps: this.lastTps, live: false };
		}
		return null;
	}
}
