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
	private fetchInFlight = false;
	private lastFetchAt = 0;

	private readonly onChange: () => void;
	private readonly agentDirProvider: () => string;
	private readonly intervalMs: number;

	constructor(onChange: () => void, agentDirProvider = getAgentDir, intervalMs = 60_000) {
		this.onChange = onChange;
		this.agentDirProvider = agentDirProvider;
		this.intervalMs = intervalMs;
	}

	getState(): CopilotQuotaState | null {
		return this.state;
	}

	async refresh(force = false): Promise<void> {
		const now = Date.now();
		if (this.fetchInFlight) return;
		if (!force && now - this.lastFetchAt < 15_000) return;

		this.fetchInFlight = true;
		this.lastFetchAt = now;
		try {
			const raw = await readFile(join(this.agentDirProvider(), "auth.json"), "utf8");
			const auth = JSON.parse(raw) as Record<string, { refresh?: string; access?: string } | undefined>;
			const token = auth["github-copilot"]?.refresh;
			if (!token) return;

			const res = await fetch("https://api.github.com/copilot_internal/user", {
				headers: {
					Authorization: `token ${token}`,
					Accept: "application/json",
					"User-Agent": "GitHubCopilotChat/0.26.7",
					"Editor-Version": "vscode/1.96.2",
					"Editor-Plugin-Version": "copilot-chat/0.26.7",
				},
				signal: AbortSignal.timeout(5000),
			});
			if (!res.ok) return;

			const data = (await res.json()) as CopilotInternalUserResponse;
			const next = parseCopilotQuotaResponse(data);
			if (next && !sameQuota(this.state, next)) {
				this.state = next;
				this.onChange();
			}
		} catch {
			// Silently ignore network/auth errors so footer rendering is never disrupted
		} finally {
			this.fetchInFlight = false;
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
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
	}

	clear(): void {
		this.stop();
		this.state = null;
	}
}
