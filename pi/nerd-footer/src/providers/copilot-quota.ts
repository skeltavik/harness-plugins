import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "../settings.ts";
import type { CopilotQuotaState } from "../types.ts";

interface CopilotInternalUserResponse {
	quota_snapshots?: {
		premium_interactions?: {
			credits_used?: number;
			entitlement?: number;
			remaining?: number;
			quota_remaining?: number;
			percent_remaining?: number;
			unlimited?: boolean;
			overage_permitted?: boolean;
		};
	};
}

export function parseCopilotQuotaResponse(data: CopilotInternalUserResponse): CopilotQuotaState | null {
	const snap = data.quota_snapshots?.premium_interactions;
	if (!snap) return null;

	const entitlement = snap.entitlement ?? 0;
	const remaining = snap.remaining ?? snap.quota_remaining ?? 0;
	const used =
		typeof snap.credits_used === "number" && snap.credits_used > 0
			? snap.credits_used
			: Math.max(0, entitlement - remaining);

	return {
		used,
		entitlement,
		remaining,
		percentRemaining: snap.percent_remaining ?? 0,
		unlimited: Boolean(snap.unlimited),
		overagePermitted: Boolean(snap.overage_permitted),
	};
}

function sameQuota(a: CopilotQuotaState | null, b: CopilotQuotaState | null): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.used === b.used &&
		a.entitlement === b.entitlement &&
		a.remaining === b.remaining &&
		a.percentRemaining === b.percentRemaining &&
		a.unlimited === b.unlimited &&
		a.overagePermitted === b.overagePermitted
	);
}

export class CopilotQuotaProvider {
	private state: CopilotQuotaState | null = null;
	private timer: ReturnType<typeof setInterval> | null = null;
	private request: AbortController | null = null;
	private lastFetchAt = 0;

	private readonly onChange: () => void;
	private readonly agentDirProvider: () => string;
	private readonly intervalMs: number;

	constructor(
		onChange: () => void,
		agentDirProvider = getAgentDir,
		intervalMs = 60_000,
		private readonly fetchQuota: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init),
	) {
		this.onChange = onChange;
		this.agentDirProvider = agentDirProvider;
		this.intervalMs = intervalMs;
	}

	getState(): CopilotQuotaState | null {
		return this.state;
	}

	private setState(next: CopilotQuotaState | null): void {
		if (sameQuota(this.state, next)) return;
		this.state = next;
		this.onChange();
	}

	private async readToken(): Promise<string | undefined> {
		const raw = await readFile(join(this.agentDirProvider(), "auth.json"), "utf8");
		const auth = JSON.parse(raw) as Record<string, { refresh?: unknown } | undefined>;
		const token = auth["github-copilot"]?.refresh;
		return typeof token === "string" && token ? token : undefined;
	}

	async refresh(force = false): Promise<void> {
		const now = Date.now();
		if (this.request || (!force && now - this.lastFetchAt < 15_000)) return;

		const request = new AbortController();
		this.request = request;
		this.lastFetchAt = now;
		let next: CopilotQuotaState | null = null;
		try {
			const token = await this.readToken();
			if (!token || request.signal.aborted) return;
			const res = await this.fetchQuota("https://api.github.com/copilot_internal/user", {
				headers: {
					Authorization: `token ${token}`,
					Accept: "application/json",
					"User-Agent": "GitHubCopilotChat/0.26.7",
					"Editor-Version": "vscode/1.96.2",
					"Editor-Plugin-Version": "copilot-chat/0.26.7",
				},
				signal: AbortSignal.any([request.signal, AbortSignal.timeout(5000)]),
			});
			if (!res.ok || request.signal.aborted) {
				void res.body?.cancel().catch(() => {});
				return;
			}

			const data = (await res.json()) as CopilotInternalUserResponse;
			if (!request.signal.aborted && await this.readToken() === token) {
				next = parseCopilotQuotaResponse(data);
			}
		} catch {
			// Hide stale quota on credential, network, or response failures.
		} finally {
			if (this.request === request) {
				this.request = null;
				this.setState(next);
			}
		}
	}

	start(): void {
		this.stop();
		void this.refresh(true);
		this.timer = setInterval(() => {
			void this.refresh(true);
		}, this.intervalMs);
	}

	stop(): void {
		this.request?.abort();
		this.request = null;
		this.lastFetchAt = 0;
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
	}

	clear(): void {
		this.stop();
		this.setState(null);
	}
}
