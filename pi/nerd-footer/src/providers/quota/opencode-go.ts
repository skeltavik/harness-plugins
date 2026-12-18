import type { ProviderUsageMeter } from "../../types.ts";
import { fetchUsageJson, finite, firstPartyApiKey, percentRemaining, record } from "./http.ts";
import type { ProviderUsageAdapter } from "./tracker.ts";

const ID = "opencode-go";
const ORIGIN = "https://opencode.ai";

export function parseOpenCodeGoUsage(payload: unknown): ProviderUsageMeter[] {
	const usage = record(record(payload)?.usage);
	const meters: ProviderUsageMeter[] = [];
	for (const [key, unit, count] of [
		["rolling", "hour", 5],
		["weekly", "week", 1],
		["monthly", "month", 1],
	] as const) {
		const window = record(usage?.[key]);
		// API units are already percentages: 0.5 means 0.5% used.
		const used = finite(window?.percent);
		if (used === undefined || used < 0) continue;
		meters.push({ kind: "percent", window: { unit, count }, remaining: percentRemaining(used) });
	}
	return meters;
}

export const openCodeGoUsage: ProviderUsageAdapter = {
	id: ID,
	async load(ctx, signal) {
		const payload = await fetchUsageJson(`${ORIGIN}/zen/go/v1/usage`, async () => {
			const token = await firstPartyApiKey(ctx, ID, ORIGIN);
			return token ? { Authorization: `Bearer ${token}` } : undefined;
		}, signal);
		return parseOpenCodeGoUsage(payload);
	},
};
