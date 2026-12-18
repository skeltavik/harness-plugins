import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { FooterModuleKey, FooterSettings, ProviderUsageMeter, ProviderUsageSnapshot } from "../../types.ts";

export interface ProviderUsageAdapter {
	readonly id: string;
	readonly module?: FooterModuleKey;
	load(ctx: ExtensionContext, signal: AbortSignal): Promise<readonly ProviderUsageMeter[]>;
}

interface Poll {
	lastFetchAt: number;
	inFlight?: AbortController;
	snapshot?: ProviderUsageSnapshot;
}

export class ProviderUsageTracker {
	private readonly polls = new Map<ProviderUsageAdapter, Poll>();
	private timer?: ReturnType<typeof setInterval>;
	private ctx?: ExtensionContext;

	constructor(
		private readonly adapters: readonly ProviderUsageAdapter[],
		private readonly onChange: () => void,
		private readonly intervalMs = 60_000,
		private readonly now = Date.now,
	) {}

	async configure(ctx: ExtensionContext, settings: FooterSettings): Promise<void> {
		if (!ctx.hasUI || settings.style === "default" || !settings.modules.providerUsage) {
			this.stop();
			return;
		}
		this.ctx = ctx;
		let changed = false;
		for (const adapter of this.adapters) {
			const poll = this.polls.get(adapter);
			if (!adapter.module || settings.modules[adapter.module]) {
				if (!poll) this.polls.set(adapter, { lastFetchAt: -Infinity });
			} else if (poll) {
				poll.inFlight?.abort();
				this.polls.delete(adapter);
				changed ||= Boolean(poll.snapshot);
			}
		}

		if (this.polls.size && !this.timer) {
			this.timer = setInterval(() => void this.refresh(), this.intervalMs);
			this.timer.unref?.();
		} else if (!this.polls.size && this.timer) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
		if (changed) this.onChange();
		await this.refresh();
	}

	getSnapshots(): readonly ProviderUsageSnapshot[] {
		return Array.from(this.polls.values()).flatMap(({ snapshot }) => snapshot ? [snapshot] : []);
	}

	async refresh(provider?: string): Promise<void> {
		const ctx = this.ctx;
		if (!ctx) return;
		await Promise.all(Array.from(this.polls, async ([adapter, poll]) => {
			if (provider && adapter.id !== provider) return;
			const now = this.now();
			if (poll.inFlight || now - poll.lastFetchAt < 15_000) return;
			const request = new AbortController();
			poll.inFlight = request;
			poll.lastFetchAt = now;
			let next: ProviderUsageSnapshot | undefined;
			try {
				const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5_000)]);
				const meters = await adapter.load(ctx, signal);
				if (!signal.aborted && meters.length) {
					next = { provider: adapter.id, meters };
				}
			} catch {
				// Don't display old data when a credential or endpoint no longer works.
			} finally {
				if (this.polls.get(adapter) === poll) {
					poll.inFlight = undefined;
					if (JSON.stringify(poll.snapshot) !== JSON.stringify(next)) {
						poll.snapshot = next;
						this.onChange();
					}
				}
			}
		}));
	}

	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
		this.ctx = undefined;
		const changed = this.getSnapshots().length > 0;
		for (const poll of this.polls.values()) poll.inFlight?.abort();
		this.polls.clear();
		if (changed) this.onChange();
	}
}
