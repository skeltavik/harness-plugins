import { afterEach, expect, test } from "bun:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { codexUsage, parseCodexUsage } from "../providers/quota/codex.ts";
import { kimiCodingUsage, parseKimiCodingUsage } from "../providers/quota/kimi-coding.ts";
import { openCodeGoUsage, parseOpenCodeGoUsage } from "../providers/quota/opencode-go.ts";
import { ProviderUsageTracker, type ProviderUsageAdapter } from "../providers/quota/tracker.ts";
import { createDefaultSettings } from "../settings.ts";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

const codexPayload = { rate_limit: {
	primary_window: { used_percent: 66, limit_window_seconds: 18_000 },
	secondary_window: null,
} };
const goPayload = { usage: { rolling: { percent: 0.5 }, weekly: null, monthly: { percent: 100 } } };
const kimiPayload = {
	usage: { limit: "100", remaining: "100", resetTime: "2026-12-27T12:59:23.800324Z" },
	limits: [{ window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" }, detail: { limit: "100", used: "3" } }],
	usages: { limit_5h: { used_ratio: 0.25 }, limit_month_total: { used_ratio: 0.4 } },
};

function context(getKey: (id: string) => string | undefined, baseUrl?: string): ExtensionContext {
	return {
		hasUI: true,
		modelRegistry: {
			getProvider: () => ({ baseUrl }),
			getProviderAuth: async (id: string) => ({ auth: { apiKey: getKey(id) } }),
		},
	} as unknown as ExtensionContext;
}

const jwt = "x." + Buffer.from(JSON.stringify({
	"https://api.openai.com/auth": { chatgpt_account_id: "fixture-account" },
})).toString("base64url") + ".x";

function mockFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): void {
	globalThis.fetch = Object.assign(async (url: RequestInfo | URL, init?: RequestInit) => handler(String(url), init), {
		preconnect: originalFetch.preconnect,
	});
}

test("parses just the reported windows, with Codex durations and unscaled Go percentages", () => {
	expect(parseCodexUsage(codexPayload)).toEqual([{ kind: "percent", window: { unit: "hour", count: 5 }, remaining: 34 }]);
	expect(parseCodexUsage({ rate_limit: { secondary_window: { used_percent: 0, limit_window_seconds: 604_800 } } }))
		.toEqual([{ kind: "percent", window: { unit: "week", count: 1 }, remaining: 100 }]);
	expect(parseOpenCodeGoUsage(goPayload)).toEqual([
		{ kind: "percent", window: { unit: "hour", count: 5 }, remaining: 99.5 },
		{ kind: "percent", window: { unit: "month", count: 1 }, remaining: 0 },
	]);
	expect(parseOpenCodeGoUsage({ usage: { rolling: { percent: null } } })).toEqual([]);
	expect(parseOpenCodeGoUsage({ usage: { weekly: { percent: 40 } } }))
		.toEqual([{ kind: "percent", window: { unit: "week", count: 1 }, remaining: 60 }]);
	expect(parseCodexUsage({ rate_limit: { primary_window: { used_percent: "5" } } })).toEqual([]);
});

test("normalizes Kimi subscription count and ratio windows without duplicates", () => {
	expect(parseKimiCodingUsage(kimiPayload)).toEqual([
		{ kind: "percent", window: { unit: "hour", count: 5 }, remaining: 75 },
		{ kind: "percent", window: { unit: "week", count: 1 }, remaining: 100 },
		{ kind: "percent", window: { unit: "month", count: 1 }, remaining: 60 },
	]);
	expect(parseKimiCodingUsage({
		usage: { limit: "200", remaining: "50" },
		limits: [
			{ window: { duration: 2, timeUnit: "TIME_UNIT_HOUR" }, detail: { limit: 200, used: 50 } },
			{ window: { duration: 1, timeUnit: "TIME_UNIT_DAY" }, detail: { limit: "100" } },
		],
	})).toEqual([
		{ kind: "percent", window: { unit: "hour", count: 2 }, remaining: 75 },
		{ kind: "percent", window: { unit: "day", count: 1 }, remaining: 100 },
		{ kind: "percent", window: { unit: "week", count: 1 }, remaining: 25 },
	]);
	expect(parseKimiCodingUsage({ usages: {
		limit_7d: { used_ratio: 0.4 }, limit_week: { used_ratio: 0.2 },
	} })).toEqual([{ kind: "percent", window: { unit: "week", count: 1 }, remaining: 60 }]);
	expect(parseKimiCodingUsage({ usage: { limit: "100", used: "invalid" } })).toEqual([]);
	expect(parseKimiCodingUsage({ usages: { limit_5h: { used_ratio: 2 } } })).toEqual([]);
});

test("contradictory Kimi counts and ratios never overstate remaining quota", () => {
	// Kimi's usage endpoint can return a stale zero ratio despite exhausted counters.
	expect(parseKimiCodingUsage({
		usage: { limit: "100", used: "100" },
		limits: [{ window: { duration: 300, timeUnit: "TIME_UNIT_MINUTE" }, detail: { limit: "100", used: "85" } }],
		usages: { limit_5h: { used_ratio: 0 }, limit_7d: { used_ratio: 0 } },
	})).toEqual([
		{ kind: "percent", window: { unit: "hour", count: 5 }, remaining: 15 },
		{ kind: "percent", window: { unit: "week", count: 1 }, remaining: 0 },
	]);
	expect(parseKimiCodingUsage({ usage: { limit: 100, used: 10, remaining: 20 } }))
		.toEqual([{ kind: "percent", window: { unit: "week", count: 1 }, remaining: 20 }]);
	expect(parseKimiCodingUsage({
		limits: [{ window: { duration: 30, timeUnit: "TIME_UNIT_DAY" }, detail: { limit: 100, used: 25 } }],
		usages: { limit_month_total: { used_ratio: 0.6 } },
	})).toEqual([
		{ kind: "percent", window: { unit: "day", count: 30 }, remaining: 75 },
		{ kind: "percent", window: { unit: "month", count: 1 }, remaining: 40 },
	]);
});

test("loads the first-party endpoints with the corresponding Pi credentials only", async () => {
	const requests = new Map<string, Headers>();
	mockFetch((url, init) => {
		expect(init?.redirect).toBe("error");
		requests.set(url, new Headers(init?.headers));
		return Response.json(url.startsWith("https://chatgpt.com/") ? codexPayload
			: url.startsWith("https://api.kimi.com/") ? kimiPayload : goPayload);
	});
	const ctx = context(id => id === codexUsage.id ? jwt : id === kimiCodingUsage.id ? "fixture-kimi-key" : "fixture-go-key");
	const signal = new AbortController().signal;
	expect(await codexUsage.load(ctx, signal)).toEqual(parseCodexUsage(codexPayload));
	expect(await kimiCodingUsage.load(ctx, signal)).toEqual(parseKimiCodingUsage(kimiPayload));
	expect(await openCodeGoUsage.load(ctx, signal)).toEqual(parseOpenCodeGoUsage(goPayload));
	const codexHeaders = requests.get("https://chatgpt.com/backend-api/wham/usage");
	expect(codexHeaders?.get("Authorization")).toBe(`Bearer ${jwt}`);
	expect(codexHeaders?.get("ChatGPT-Account-Id")).toBe("fixture-account");
	expect(requests.get("https://api.kimi.com/coding/v1/usages")?.get("Authorization")).toBe("Bearer fixture-kimi-key");
	expect(requests.get("https://opencode.ai/zen/go/v1/usage")?.get("Authorization")).toBe("Bearer fixture-go-key");
	requests.clear();
	expect(await kimiCodingUsage.load(context(() => undefined), signal)).toEqual([]);
	expect(await kimiCodingUsage.load(context(() => "proxy-key", "https://proxy.example/"), signal)).toEqual([]);
	expect(await openCodeGoUsage.load(context(() => undefined), signal)).toEqual([]);
	expect(await openCodeGoUsage.load(context(() => "proxy-key", "https://proxy.example/"), signal)).toEqual([]);
	expect(await codexUsage.load(context(() => "not-a-codex-token"), signal)).toEqual([]);
	expect(requests.size).toBe(0);
});

test("loads Kimi usage with OAuth bearer headers", async () => {
	const requests: Headers[] = [];
	mockFetch((_url, init) => {
		requests.push(new Headers(init?.headers));
		return Response.json(kimiPayload);
	});
	const ctx = {
		modelRegistry: {
			getProvider: () => ({ baseUrl: "https://api.kimi.com/coding/v1" }),
			getProviderAuth: async () => ({ auth: { headers: { Authorization: "Bearer fixture-oauth-token" } } }),
		},
	} as unknown as ExtensionContext;
	expect(await kimiCodingUsage.load(ctx, new AbortController().signal)).toEqual(parseKimiCodingUsage(kimiPayload));
	expect(requests[0]?.get("Authorization")).toBe("Bearer fixture-oauth-token");
});

test("Kimi does not send gateway credentials or publish an old account's usage", async () => {
	const controller = new AbortController();
	let calls = 0;
	mockFetch(() => { calls++; return Response.json(kimiPayload); });
	const gateway = {
		modelRegistry: {
			getProvider: () => ({ baseUrl: "https://api.kimi.com/coding/v1" }),
			getProviderAuth: async () => ({ auth: { apiKey: "fixture-gateway-key", baseUrl: "https://proxy.example/" } }),
		},
	} as unknown as ExtensionContext;
	expect(await kimiCodingUsage.load(gateway, controller.signal)).toEqual([]);
	expect(calls).toBe(0);
	let key = "fixture-original";
	const started = Promise.withResolvers<void>();
	const response = Promise.withResolvers<Response>();
	mockFetch(() => { started.resolve(); return response.promise; });
	const pending = kimiCodingUsage.load(context(() => key), controller.signal);
	await started.promise;
	key = "fixture-replacement";
	response.resolve(Response.json(kimiPayload));
	expect(await pending).toEqual([]);
});

test("discards a response if credentials change while the request is in flight", async () => {
	const started = Promise.withResolvers<void>();
	const response = Promise.withResolvers<Response>();
	let key = "original";
	mockFetch(() => { started.resolve(); return response.promise; });
	const pending = openCodeGoUsage.load(context(() => key), new AbortController().signal);
	await started.promise;
	key = "replacement";
	response.resolve(Response.json(goPayload));
	expect(await pending).toEqual([]);
});

test("throttles refreshes and clears old usage on failures or credential removal", async () => {
	let now = 0;
	let calls = 0;
	let changes = 0;
	let key: string | undefined = "fixture-key";
	let status = 200;
	mockFetch(() => {
		calls++;
		return status === 200 ? Response.json(goPayload) : new Response(null, { status });
	});
	const tracker = new ProviderUsageTracker([openCodeGoUsage], () => { changes++; }, 60_000, () => now);
	try {
		await tracker.configure(context(() => key), createDefaultSettings());
		expect(tracker.getSnapshots()).toHaveLength(1);
		await tracker.refresh();
		expect(calls).toBe(1);
		now += 15_000;
		status = 403;
		await tracker.refresh();
		expect(tracker.getSnapshots()).toEqual([]);
		status = 200;
		now += 15_000;
		await tracker.refresh();
		expect(tracker.getSnapshots()).toHaveLength(1);
		key = undefined;
		now += 15_000;
		await tracker.refresh();
		expect(tracker.getSnapshots()).toEqual([]);
		expect(calls).toBe(3);
		expect(changes).toBe(4);
	} finally {
		tracker.stop();
	}
});

test("disabling an adapter aborts it; ignored late replies cannot replace new state", async () => {
	const late = Promise.withResolvers<void>();
	const started = Promise.withResolvers<AbortSignal>();
	let calls = 0;
	const adapter: ProviderUsageAdapter = {
		id: "custom", module: "copilotQuota",
		async load(_ctx, signal) {
			const first = ++calls === 1;
			if (first) { started.resolve(signal); await late.promise; }
			return [{ kind: "percent", remaining: first ? 90 : 10 }];
		},
	};
	const tracker = new ProviderUsageTracker([adapter], () => {});
	const settings = createDefaultSettings();
	const ctx = context(() => undefined);
	try {
		const old = tracker.configure(ctx, settings);
		const signal = await started.promise;
		settings.modules.copilotQuota = false;
		await tracker.configure(ctx, settings);
		expect(signal.aborted).toBe(true);
		settings.modules.copilotQuota = true;
		await tracker.configure(ctx, settings);
		late.resolve();
		await old;
		expect(tracker.getSnapshots()[0]?.meters).toEqual([{ kind: "percent", remaining: 10 }]);
		settings.style = "default";
		await tracker.configure(ctx, settings);
		await tracker.refresh();
		expect(tracker.getSnapshots()).toEqual([]);
		await tracker.configure({ ...ctx, hasUI: false }, createDefaultSettings());
		expect(calls).toBe(2);
	} finally {
		tracker.stop();
	}
});
