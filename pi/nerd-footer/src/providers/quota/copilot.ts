import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "../../settings.ts";
import type { ProviderUsageMeter } from "../../types.ts";
import { fetchUsageJson, finite, percentRemaining, record } from "./http.ts";
import type { ProviderUsageAdapter } from "./tracker.ts";

const ID = "github-copilot";

export function parseCopilotQuotaResponse(payload: unknown): ProviderUsageMeter[] {
	const snapshot = record(record(record(payload)?.quota_snapshots)?.premium_interactions);
	if (!snapshot) return [];
	if (snapshot.unlimited === true) return [{ kind: "unlimited" }];

	const limit = finite(snapshot.entitlement);
	const remaining = finite(snapshot.remaining) ?? finite(snapshot.quota_remaining);
	const creditsUsed = finite(snapshot.credits_used);
	if (limit !== undefined && limit > 0 && (creditsUsed !== undefined || remaining !== undefined)) {
		const used = creditsUsed !== undefined && creditsUsed > 0 ? creditsUsed
			: remaining !== undefined ? Math.max(0, limit - remaining) : 0;
		return [{ kind: "count", used, limit, overagePermitted: snapshot.overage_permitted === true }];
	}
	const percent = finite(snapshot.percent_remaining);
	return percent === undefined ? [] : [{ kind: "percent", remaining: percentRemaining(100 - percent) }];
}

export const copilotUsage: ProviderUsageAdapter = {
	id: ID,
	module: "copilotQuota",
	async load(_ctx, signal) {
		const payload = await fetchUsageJson("https://api.github.com/copilot_internal/user", async () => {
			const raw = await readFile(join(getAgentDir(), "auth.json"), { encoding: "utf8", signal });
			const token = record(record(JSON.parse(raw))?.[ID])?.refresh;
			if (typeof token !== "string" || !token) return;
			return {
				Authorization: `token ${token}`,
				"User-Agent": "GitHubCopilotChat/0.26.7",
				"Editor-Version": "vscode/1.96.2",
				"Editor-Plugin-Version": "copilot-chat/0.26.7",
			};
		}, signal);
		return parseCopilotQuotaResponse(payload);
	},
};
