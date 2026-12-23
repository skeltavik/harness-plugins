import type { ProviderUsageMeter, UsageWindow } from "../../types.ts";
import { fetchUsageJson, finite, firstPartyApiKey, percentRemaining, record } from "./http.ts";
import type { ProviderUsageAdapter } from "./tracker.ts";

type PercentMeter = Extract<ProviderUsageMeter, { kind: "percent" }> & { window: UsageWindow };

const ID = "kimi-coding";
const ORIGIN = "https://api.kimi.com";

const RATIO_WINDOWS = [
	["limit_5h", { unit: "hour", count: 5 }],
	["limit_7d", { unit: "week", count: 1 }],
	["limit_week", { unit: "week", count: 1 }],
	["limit_month_total", { unit: "month", count: 1 }],
] as const;

function nonNegativeInteger(value: unknown): number | undefined {
	if (typeof value === "string" && !/^\d+$/.test(value)) return;
	const parsed = typeof value === "string" ? Number(value) : value;
	return typeof parsed === "number" && Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function parseWindow(value: unknown): UsageWindow | undefined {
	const window = record(value);
	const duration = nonNegativeInteger(window?.duration);
	if (!duration) return;
	switch (window?.timeUnit) {
		case "TIME_UNIT_MINUTE": return { unit: "minute", count: duration };
		case "TIME_UNIT_HOUR": return { unit: "hour", count: duration };
		case "TIME_UNIT_DAY": return { unit: "day", count: duration };
		case "TIME_UNIT_WEEK": return { unit: "week", count: duration };
		case "TIME_UNIT_MONTH": return { unit: "month", count: duration };
	}
}

function countMeter(value: unknown, window: UsageWindow): PercentMeter | undefined {
	const row = record(value);
	const limit = nonNegativeInteger(row?.limit);
	if (!row || !limit) return;
	const used = nonNegativeInteger(row.used);
	const remaining = nonNegativeInteger(row.remaining);
	if ((row.used !== undefined && used === undefined) || (row.remaining !== undefined && remaining === undefined)) return;
	// Proto JSON omits zero-valued counters, so a bare limit represents an untouched window.
	const effectiveUsed = Math.max(used ?? 0, remaining === undefined ? 0 : limit - remaining);
	return { kind: "percent", window, remaining: percentRemaining((effectiveUsed / limit) * 100) };
}

function ratioMeter(value: unknown, window: UsageWindow): PercentMeter | undefined {
	const usedRatio = finite(record(value)?.used_ratio);
	if (usedRatio === undefined || usedRatio < 0 || usedRatio > 1) return;
	return { kind: "percent", window, remaining: percentRemaining(usedRatio * 100) };
}

function windowMinutes(window: UsageWindow): number {
	const count = window.count;
	switch (window.unit) {
		case "minute": return count;
		case "hour": return count * 60;
		case "day": return count * 1_440;
		case "week": return count * 10_080;
		case "month": return count * 43_200;
	}
}

export function parseKimiCodingUsage(payload: unknown): ProviderUsageMeter[] {
	const root = record(payload);
	if (!root) return [];
	const byWindow = new Map<string, PercentMeter>();
	const add = (meter: PercentMeter | undefined, preferWindow = false) => {
		if (!meter) return;
		// Calendar months are not fixed 30-day windows.
		const key = meter.window.unit === "month" ? `month:${meter.window.count}` : `minutes:${windowMinutes(meter.window)}`;
		const previous = byWindow.get(key);
		if (!previous) { byWindow.set(key, meter); return; }
		// Kimi can report stale zero ratios alongside exhausted counters. Use
		// the more-consumed valid report, but keep canonical ratio window labels.
		byWindow.set(key, {
			...(preferWindow ? meter : previous),
			remaining: Math.min(previous.remaining, meter.remaining),
		});
	};

	add(countMeter(root.usage, { unit: "week", count: 1 }));
	if (Array.isArray(root.limits)) {
		for (const value of root.limits) {
			const item = record(value);
			const window = parseWindow(item?.window);
			if (window) add(countMeter(item?.detail ?? item, window));
		}
	}

	// Newer plans include precise ratios alongside count rows for the same windows.
	const usages = record(root.usages);
	for (const [key, window] of RATIO_WINDOWS) add(ratioMeter(usages?.[key], window), true);
	return Array.from(byWindow.values()).sort((a, b) => windowMinutes(a.window) - windowMinutes(b.window));
}

export const kimiCodingUsage: ProviderUsageAdapter = {
	id: ID,
	async load(ctx, signal) {
		const payload = await fetchUsageJson(`${ORIGIN}/coding/v1/usages`, async () => {
			const token = await firstPartyApiKey(ctx, ID, ORIGIN);
			return token ? { Authorization: `Bearer ${token}` } : undefined;
		}, signal);
		return parseKimiCodingUsage(payload);
	},
};
