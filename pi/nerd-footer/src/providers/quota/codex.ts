import type { ProviderUsageMeter, UsageWindow } from "../../types.ts";
import { fetchUsageJson, finite, firstPartyApiKey, percentRemaining, record } from "./http.ts";
import type { ProviderUsageAdapter } from "./tracker.ts";

const ID = "openai-codex";
const ORIGIN = "https://chatgpt.com";

function accountId(token: string): string | undefined {
	try {
		const claims = record(JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")));
		const id = record(claims?.["https://api.openai.com/auth"])?.chatgpt_account_id;
		return typeof id === "string" && id ? id : undefined;
	} catch {
		return undefined;
	}
}

function parseWindow(seconds: number | undefined): UsageWindow | undefined {
	if (!seconds || seconds < 60) return;
	if (seconds % 604_800 === 0) return { unit: "week", count: seconds / 604_800 };
	if (seconds % 86_400 === 0) return { unit: "day", count: seconds / 86_400 };
	if (seconds % 3_600 === 0) return { unit: "hour", count: seconds / 3_600 };
	return { unit: "minute", count: Math.round(seconds / 60) };
}

export function parseCodexUsage(payload: unknown): ProviderUsageMeter[] {
	const limits = record(record(payload)?.rate_limit);
	const meters: ProviderUsageMeter[] = [];
	for (const [key, fallback] of [["primary_window", "short"], ["secondary_window", "long"]] as const) {
		const window = record(limits?.[key]);
		const used = finite(window?.used_percent);
		if (used === undefined || used < 0) continue;
		const period = parseWindow(finite(window?.limit_window_seconds));
		meters.push({
			kind: "percent",
			...(period ? { window: period } : { label: fallback }),
			remaining: percentRemaining(used),
		});
	}
	return meters;
}

export const codexUsage: ProviderUsageAdapter = {
	id: ID,
	async load(ctx, signal) {
		const payload = await fetchUsageJson(`${ORIGIN}/backend-api/wham/usage`, async () => {
			const token = await firstPartyApiKey(ctx, ID, ORIGIN);
			const id = token && accountId(token);
			return id ? { Authorization: `Bearer ${token}`, "ChatGPT-Account-Id": id } : undefined;
		}, signal);
		return parseCodexUsage(payload);
	},
};
