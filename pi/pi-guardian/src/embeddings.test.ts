import { expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate, setTimeout as delay } from "node:timers/promises";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolveEmbeddingBackend } from "./embeddings.ts";
import guardian, { __test } from "./index.ts";
import { encodeVector } from "./learning.ts";
import { loadSettings } from "./settings.ts";

async function fetchEmbeddings(ctx: ExtensionContext, model: string, input: string[]) {
	const backend = await resolveEmbeddingBackend(ctx, model);
	return backend ? backend.embed(input) : null;
}

const ctx = {
	modelRegistry: {
		getProvider: (id: string) => id === "gateway" ? { baseUrl: "https://fixture.invalid/api/v1/?version=2" } : undefined,
		getProviderAuth: async () => ({ auth: { apiKey: "fixture-token" } }),
	},
} as unknown as ExtensionContext;

test("qualified embeddings preserve the API base query and order indexed results by input", async () => {
	const fetch = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({
		data: [
			{ index: 1, embedding: [0, 1] },
			{ index: 0, embedding: [1, 0] },
		],
	}));
	try {
		expect(await fetchEmbeddings(ctx, "gateway/vendor/model", ["first", "second"])).toEqual([[1, 0], [0, 1]]);
		const [url, options] = fetch.mock.calls[0]!;
		expect(String(url)).toBe("https://fixture.invalid/api/v1/embeddings?version=2");
		expect(new Headers(options?.headers).get("Authorization")).toBe("Bearer fixture-token");
		expect(JSON.parse(String(options?.body))).toEqual({ model: "vendor/model", input: ["first", "second"] });
	} finally {
		fetch.mockRestore();
	}
});

test("oMLX uses loopback only, refuses redirects, and does not resolve cloud authentication", async () => {
	const previous = process.env.OMLX_API_KEY;
	const key = "synthetic-test-secret-omlx";
	process.env.OMLX_API_KEY = key;
	const local = {
		get modelRegistry(): never { throw new Error("must not resolve cloud authentication"); },
	} as unknown as ExtensionContext;
	const fetch = spyOn(globalThis, "fetch")
		.mockResolvedValueOnce(Response.json({ data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }] }))
		.mockResolvedValueOnce(new Response(null, { status: 503 }));
	try {
		const secrets = __test.loadLocalSecretValuesForScrubbing();
		expect(secrets).toContainEqual({ secret: key, label: "OMLX_API_KEY" });
		expect(await fetchEmbeddings(local, "omlx/local-test-model", ["first", "second"])).toEqual([[1, 0], [0, 1]]);
		const [url, options] = fetch.mock.calls[0]!;
		expect(String(url)).toBe("http://127.0.0.1:8000/v1/embeddings");
		expect(options?.redirect).toBe("error");
		expect(new Headers(options?.headers).get("Authorization")).toBe(`Bearer ${key}`);
		expect(JSON.parse(String(options?.body))).toEqual({ model: "local-test-model", input: ["first", "second"] });
		expect(await fetchEmbeddings(local, "omlx/local-test-model", ["unavailable"])).toBeNull();
		expect(fetch).toHaveBeenCalledTimes(2);
	} finally {
		fetch.mockRestore();
		if (previous === undefined) delete process.env.OMLX_API_KEY;
		else process.env.OMLX_API_KEY = previous;
	}
});

test("invalid or incomplete batches fall back to lexical similarity", async () => {
	const fetch = spyOn(globalThis, "fetch");
	try {
		for (const data of [
			[{ index: 0, embedding: [1] }],
			[{ index: 0, embedding: [1] }, { index: 0, embedding: [2] }],
			[{ index: 0, embedding: [1] }, { index: 2, embedding: [2] }],
			[{ index: 0, embedding: [1] }, { index: 1.5, embedding: [2] }],
			[{ embedding: [] }, { embedding: [] }],
			[{ embedding: [1] }, { embedding: [2, 3] }],
			[{ embedding: ["1"] }, { embedding: [2] }],
			[{ embedding: [1e100] }, { embedding: [2] }],
		]) {
			fetch.mockResolvedValueOnce(Response.json({ data }));
			expect(await fetchEmbeddings(ctx, "gateway/vendor/model", ["first", "second"])).toBeNull();
		}
		fetch.mockResolvedValueOnce(Response.json({ data: [{ embedding: [1] }, { embedding: [2] }] }));
		expect(await fetchEmbeddings(ctx, "gateway/vendor/model", ["first", "second"])).toEqual([[1], [2]]);
	} finally {
		fetch.mockRestore();
	}
});

test("unavailable providers and canceled turns do not send embedding requests", async () => {
	const fetch = spyOn(globalThis, "fetch");
	try {
		expect(await fetchEmbeddings(ctx, "other/model", ["fixture"])).toBeNull();
		expect(await fetchEmbeddings({ ...ctx, signal: AbortSignal.abort() }, "gateway/model", ["fixture"])).toBeNull();
		expect(fetch).not.toHaveBeenCalled();
	} finally {
		fetch.mockRestore();
	}
});

test("an embedding request stops waiting for a stalled response body on abort", async () => {
	const controller = new AbortController();
	const started = Promise.withResolvers<void>();
	const body = Promise.withResolvers<unknown>();
	const response = Response.json(null);
	spyOn(response, "json").mockImplementation(() => {
		started.resolve();
		return body.promise;
	});
	const fetch = spyOn(globalThis, "fetch").mockResolvedValue(response);
	try {
		const result = fetchEmbeddings({ ...ctx, signal: controller.signal }, "gateway/model", ["fixture"]);
		await started.promise;
		controller.abort();
		expect(await Promise.race([result, setImmediate("embedding body still pending")])).toBeNull();
		expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
	} finally {
		body.resolve({ data: [{ embedding: [1] }] });
		fetch.mockRestore();
	}
});

test("legacy unqualified models still use the Copilot adapter", async () => {
	const legacy = {
		modelRegistry: {
			getProviderAuth: async (id: string) => {
				expect(id).toBe("github-copilot");
				return { auth: { apiKey: "fixture-token", baseUrl: "https://legacy.invalid" } };
			},
		},
	} as unknown as ExtensionContext;
	const fetch = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [{ embedding: [1] }] }));
	try {
		expect(await fetchEmbeddings(legacy, "legacy-embedding", ["fixture"])).toEqual([[1]]);
		const [url, options] = fetch.mock.calls[0]!;
		expect(String(url)).toBe("https://legacy.invalid/embeddings");
		expect(new Headers(options?.headers).get("Copilot-Integration-Id")).toBe("vscode-chat");
	} finally {
		fetch.mockRestore();
	}
});

test("qualified Copilot embedding specs use required headers even when registry auth has no headers", async () => {
	const model = "github-copilot/text-embedding-3-small";
	const token = "fixture-token";
	const context = {
		modelRegistry: {
			getProvider: (id: string) => {
				expect(id).toBe("github-copilot");
				return { baseUrl: "https://api.individual.githubcopilot.com" };
			},
			getProviderAuth: async (id: string) => {
				expect(id).toBe("github-copilot");
				return { auth: { apiKey: token } };
			},
		},
	} as unknown as ExtensionContext;
	const network: { fetch: (...args: Parameters<typeof globalThis.fetch>) => Promise<Response> } = globalThis;
	const fetch = spyOn(network, "fetch").mockImplementation(async (_url, options) => {
		const headers = new Headers(options?.headers);
		// Simulate Copilot rejecting requests that omit client identification.
		if (!["Copilot-Integration-Id", "Editor-Version", "Editor-Plugin-Version", "User-Agent", "Authorization"]
			.every(name => headers.has(name))) return new Response(null, { status: 403 });
		return Response.json({ data: [{ index: 1, embedding: [0, 1] }, { index: 0, embedding: [1, 0] }] });
	});
	try {
		const backend = await resolveEmbeddingBackend(context, model);
		expect(backend?.model).toBe(model);
		expect(await backend?.embed(["first", "second"])).toEqual([[1, 0], [0, 1]]);
		const [url, options] = fetch.mock.calls[0]!;
		expect(String(url)).toBe("https://api.individual.githubcopilot.com/embeddings");
		const headers = new Headers(options?.headers);
		expect(headers.get("Copilot-Integration-Id")).toBe("vscode-chat");
		expect(headers.get("Editor-Version")).toMatch(/^vscode\//);
		expect(headers.get("Editor-Plugin-Version")).toMatch(/^copilot-chat\//);
		expect(headers.get("User-Agent")).toMatch(/^GitHubCopilotChat\//);
		expect(headers.get("Authorization")).toBe("Bearer fixture-token");
		expect(headers.get("Content-Type")).toBe("application/json");
		expect(options?.redirect).toBe("error");
		expect(JSON.parse(String(options?.body))).toEqual({ model: "text-embedding-3-small", input: ["first", "second"] });
		expect(backend?.source).toBe(createHash("sha256").update(JSON.stringify([model, String(url)])).digest("hex"));
		const legacy = await resolveEmbeddingBackend(context, "text-embedding-3-small");
		expect(legacy?.source).toBe(createHash("sha256").update(JSON.stringify(["text-embedding-3-small", String(url)])).digest("hex"));
		expect(legacy?.source).not.toBe(backend?.source);
	} finally {
		fetch.mockRestore();
	}
});

test("Copilot embedding auth preserves endpoint overrides, case-insensitive header precedence and null deletions", async () => {
	const context = {
		modelRegistry: {
			getProvider: () => ({ baseUrl: "https://provider.invalid/v1", headers: {
				"user-agent": "fixture-provider-agent", "Editor-Version": null, "X-Provider": "retained", "X-Shared": "provider",
			} }),
			getProviderAuth: async () => ({ auth: { apiKey: "fixture-token", baseUrl: "https://auth.invalid/api/?version=2", headers: {
				"User-Agent": "fixture-auth-agent", "Editor-Plugin-Version": null, "X-Shared": "auth",
			} } }),
		},
	} as unknown as ExtensionContext;
	const network: { fetch: (...args: Parameters<typeof globalThis.fetch>) => Promise<Response> } = globalThis;
	const fetch = spyOn(network, "fetch").mockImplementation(async () => Response.json({ data: [{ embedding: [1] }] }));
	try {
		for (const spec of ["github-copilot/text-embedding-3-small", "text-embedding-3-small"]) {
			expect(await fetchEmbeddings(context, spec, ["fixture"])).toEqual([[1]]);
			const [url, options] = fetch.mock.calls.at(-1)!;
			expect(String(url)).toBe("https://auth.invalid/api/embeddings?version=2");
			const headers = new Headers(options?.headers);
			expect(headers.get("User-Agent")).toBe("fixture-auth-agent");
			expect(headers.has("Editor-Version")).toBe(false);
			expect(headers.has("Editor-Plugin-Version")).toBe(false);
			expect(headers.get("X-Provider")).toBe("retained");
			expect(headers.get("X-Shared")).toBe("auth");
			expect(headers.get("Copilot-Integration-Id")).toBe("vscode-chat");
			expect(headers.get("Authorization")).toBe("Bearer fixture-token");
		}
	} finally {
		fetch.mockRestore();
	}
});

test("qualified Copilot derives the token endpoint when the registry has no base URL", async () => {
	const context = {
		modelRegistry: {
			getProvider: () => ({}),
			getProviderAuth: async () => ({ auth: {} }),
			getApiKeyForProvider: async () => "fixture-token;proxy-ep=proxy.enterprise.fixture.invalid;",
		},
	} as unknown as ExtensionContext;
	const fetch = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [{ embedding: [1] }] }));
	try {
		expect(await fetchEmbeddings(context, "github-copilot/text-embedding-3-small", ["fixture"])).toEqual([[1]]);
		expect(String(fetch.mock.calls[0]?.[0])).toBe("https://api.enterprise.fixture.invalid/embeddings");
		expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("Copilot-Integration-Id")).toBe("vscode-chat");
	} finally {
		fetch.mockRestore();
	}
});

test("the embedding source follows the effective endpoint and model", async () => {
	let baseUrl = "https://first.invalid/v1";
	const context = {
		modelRegistry: {
			getProvider: () => ({ baseUrl: "https://ignored.invalid" }),
			getProviderAuth: async () => ({ auth: { baseUrl } }),
		},
	} as unknown as ExtensionContext;
	const first = await resolveEmbeddingBackend(context, "gateway/model");
	expect(first?.source).toMatch(/^[a-f0-9]{64}$/);
	expect((await resolveEmbeddingBackend(context, "gateway/model"))?.source).toBe(first?.source);
	expect((await resolveEmbeddingBackend(context, "gateway/another-model"))?.source).not.toBe(first?.source);
	baseUrl = "https://second.invalid/v1";
	expect((await resolveEmbeddingBackend(context, "gateway/model"))?.source).not.toBe(first?.source);
});

test("embedding configuration preserves auto and explicit model selectors", () => {
	const root = mkdtempSync(join(tmpdir(), "guardian-embedding-settings-"));
	const path = join(root, "auto-mode.json");
	try {
		expect(loadSettings(path).embeddingModel).toBeUndefined();
		writeFileSync(path, JSON.stringify({ similarityBackend: "embeddings", embeddingModel: "auto" }));
		expect(loadSettings(path).embeddingModel).toBe("auto");
		writeFileSync(path, JSON.stringify({ similarityBackend: "embeddings", embeddingModel: " gateway/vendor/model " }));
		expect(loadSettings(path).embeddingModel).toBe("gateway/vendor/model");
		writeFileSync(path, JSON.stringify({
			similarityBackend: "embeddings", embeddingProvider: "omlx", embeddingModel: "vendor/local-model",
		}));
		expect(loadSettings(path).embeddingModel).toBe("omlx/vendor/local-model");
	} finally {
		rmSync(root, { force: true, recursive: true });
	}
});

async function withQueryPreflight(run: (fixture: {
	call: (endpoint?: number, signal?: AbortSignal, id?: string) => Promise<unknown>;
	prescore: (id: string) => Promise<unknown>;
	startTurn: () => Promise<unknown>;
	finishIntent: () => void;
	settleTurn: () => Promise<unknown>;
	stallAuth: (endpoint?: number) => void;
	finishAuth: (available: boolean) => void;
	pauseFirstClassifier: () => void;
	resumeClassifier: () => void;
	classified: string[][];
	reviewed: string[][];
	requests: Array<{ url: string; signal?: AbortSignal | null; reply: (response: Response) => void }>;
}) => Promise<void>) {
	const root = mkdtempSync(join(tmpdir(), "guardian-embedding-query-"));
	const original = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	const model = "gateway/model";
	const endpoints = ["https://first.invalid/v1", "https://second.invalid/v1"];
	const handlers = new Map<string, (...args: unknown[]) => unknown>();
	const calls: Promise<unknown>[] = [];
	const classified: string[][] = [];
	const reviewed: string[][] = [];
	const classification = Promise.withResolvers<void>();
	let pauseFirst = false;
	const intentReply = Promise.withResolvers<string>();
	const auth = { auth: { apiKey: "fixture-token" } };
	const authReply = Promise.withResolvers<typeof auth | null>();
	let stalledEndpoint: number | undefined;
	const toolName = "fixture_lookup";
	const input = { note: "example" };
	const requests: Parameters<typeof run>[0]["requests"] = [];
	const network: { fetch: (...args: Parameters<typeof globalThis.fetch>) => Promise<Response> } = globalThis;
	const fetch = spyOn(network, "fetch").mockImplementation((url, options) => {
		const { promise, resolve } = Promise.withResolvers<Response>();
		requests.push({ url: String(url), signal: options?.signal, reply: resolve });
		return promise;
	});
	const context = (endpoint: number, signal?: AbortSignal) => ({
		cwd: root,
		hasUI: false,
		signal,
		model: { provider: "gateway", id: "review", api: "fixture-chat" },
		sessionManager: { getBranch: () => [] },
		ui: { notify() {}, setStatus() {} },
		modelRegistry: {
			getProvider: () => ({ baseUrl: endpoints[endpoint] }),
			getProviderAuth: async () => endpoint === stalledEndpoint ? authReply.promise : auth,
			getAvailable: () => [],
			streamSimple: (_: unknown, { systemPrompt, messages }: { systemPrompt: string; messages: Array<{ content: string }> }) => ({ async result() {
				if (systemPrompt.startsWith("You are Stage 2")) {
					const { learned_user_precedents: precedents } = JSON.parse(messages[0].content) as { learned_user_precedents: Array<{ id: string }> };
					reviewed.push(precedents.map(({ id }) => id));
					return { stopReason: "stop", content: [{ type: "text", text: '{"verdict":"allow"}' }] };
				}
				return { stopReason: "stop", content: [{ type: "text", text: await intentReply.promise }] };
			} }),
			getAvailableOfType: async () => [{ provider: "gateway", id: "judge", api: "fixture-decisions" }],
			async classify(_: unknown, { state }: { state: { learned_user_precedents: Array<{ id: string }> } }) {
				classified.push(state.learned_user_precedents.map(({ id }) => id));
				const needsReview = pauseFirst && endpoint === 0;
				if (needsReview) await classification.promise;
				const risk = needsReview ? "high" : "low";
				const authorization = needsReview ? "unknown" : "high";
				return {
					stopReason: "stop", answers: {
						risk_level: { type: "choice", choice: risk, probabilities: { [risk]: 1 } },
						user_authorization: { type: "choice", choice: authorization, probabilities: { [authorization]: 1 } },
						prompt_injection: { type: "bool", probability: 0 },
						risk_category: { type: "choice", choice: "none", probabilities: { none: 1 } },
					},
				};
			},
		},
	}) as unknown as ExtensionContext;
	try {
		const precedents = await Promise.all(endpoints.map(async (_, i) => ({
			id: `note-${i}`, kind: "rule", decision: "allow", scope: "global", note: "Summarize quarterly holidays.",
			count: 1, createdAt: Date.now(), updatedAt: Date.now(),
			embedding: { model, source: (await resolveEmbeddingBackend(context(i), model))?.source, b64: encodeVector([1, 0]) },
		})));
		writeFileSync(join(root, "auto-mode.json"), JSON.stringify({ similarityBackend: "embeddings", embeddingModel: model }));
		writeFileSync(join(root, "auto-mode-memory.json"), JSON.stringify({ version: 1, precedents }));
		guardian({
			on: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
			events: { emit() {}, on() {} },
			registerFlag() {},
			registerCommand() {},
			getAllTools: () => [],
		} as never);
		await run({
			call(endpoint = 0, signal, id = `call-${calls.length}`) {
				const result = Promise.resolve(handlers.get("tool_call")!({
					toolCallId: id, toolName, input,
				}, context(endpoint, signal)));
				calls.push(result);
				return result;
			},
			prescore(id) {
				return Promise.resolve(handlers.get("message_update")!({
					message: { role: "assistant" },
					assistantMessageEvent: { type: "toolcall_end", toolCall: { id, name: toolName, arguments: input } },
				}, context(0)));
			},
			startTurn: () => Promise.resolve(handlers.get("before_agent_start")!({
				messageType: "user", prompt: "Summarize quarterly holidays.",
			}, context(0))),
			finishIntent: () => intentReply.resolve(JSON.stringify({
				primary_goal: "Summarize quarterly holidays",
				current_turn_request: "Look up the holidays",
				authorized_actions: ["look up holidays"], authorized_targets: [], explicit_constraints: [],
			})),
			settleTurn: () => Promise.resolve(handlers.get("agent_settled")!({}, context(0))),
			stallAuth: (endpoint = 0) => { stalledEndpoint = endpoint; },
			finishAuth: (available) => authReply.resolve(available ? auth : null),
			pauseFirstClassifier: () => { pauseFirst = true; },
			resumeClassifier: () => classification.resolve(),
			classified,
			reviewed,
			requests,
		});
	} finally {
		await handlers.get("agent_settled")?.({}, context(0));
		intentReply.resolve("");
		authReply.resolve(null);
		classification.resolve();
		fetch.mockResolvedValue(Response.error());
		for (const request of requests) request.reply(Response.error());
		await Promise.allSettled(calls);
		await handlers.get("session_shutdown")?.({ reason: "quit" });
		fetch.mockRestore();
		if (original === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = original;
		rmSync(root, { force: true, recursive: true });
	}
}

const queryResponse = () => Response.json({ data: [{ embedding: [1, 0] }] });

test("preflight resumes with lexical similarity when provider auth stalls", () => withQueryPreflight(async ({ call, stallAuth, classified, requests }) => {
	stallAuth();
	const review = call();
	await setImmediate();
	expect(classified).toEqual([]);
	expect(await Promise.race([review, delay(3_200, "preflight still pending")])).toBeUndefined();
	expect(requests).toEqual([]);
	expect(classified).toEqual([[]]);
}));

test("preflight fetches query embeddings while turn intent is pending", () => withQueryPreflight(async ({ call, startTurn, finishIntent, classified, requests }) => {
	await startTurn();
	const review = call();
	await setImmediate();
	expect(requests).toHaveLength(1);
	requests[0].reply(queryResponse());
	await setImmediate();
	expect(classified).toEqual([]);
	finishIntent();
	await review;
	expect(classified).toEqual([["note-0"]]);
}));

test("a stale preflight waiting for intent exits while its embedding is still pending", () => withQueryPreflight(async ({ call, startTurn, settleTurn, classified, requests }) => {
	await startTurn();
	const review = call();
	await setImmediate();
	expect(requests).toHaveLength(1);
	await settleTurn();
	expect(await Promise.race([review, setImmediate("preflight still pending")])).toMatchObject({ block: true });
	expect(classified).toEqual([]);
}));

test("ending a turn releases a preflight waiting on embeddings while a new review can reuse the request", () => withQueryPreflight(async ({ call, startTurn, finishIntent, settleTurn, classified, requests }) => {
	await startTurn();
	finishIntent();
	await setImmediate();
	const obsolete = call();
	await setImmediate();
	expect(requests).toHaveLength(1);
	await settleTurn();
	expect(await Promise.race([obsolete, setImmediate("preflight still pending")])).toMatchObject({ block: true });
	expect(classified).toEqual([]);
	expect(requests[0].signal?.aborted).toBe(false);

	const current = call();
	await setImmediate();
	expect(requests).toHaveLength(1);
	requests[0].reply(queryResponse());
	await current;
	expect(classified).toEqual([["note-0"]]);
}));

test("parallel preflights share one query and retry a failed request", () => withQueryPreflight(async ({ call, requests }) => {
	const first = [call(), call()];
	await setImmediate();
	expect(requests).toHaveLength(1);
	requests[0].reply(new Response(null, { status: 503 }));
	await Promise.all(first);

	const retry = [call(), call()];
	await setImmediate();
	expect(requests).toHaveLength(2);
	requests[1].reply(queryResponse());
	await Promise.all(retry);
	const cached = call();
	await setImmediate();
	expect(requests).toHaveLength(2);
	await cached;
}));

test("each concurrent preflight uses its endpoint's vector without replacing a newer cache entry", () => withQueryPreflight(async ({ call, classified, requests }) => {
	const old = call();
	await setImmediate();
	const current = call(1);
	await setImmediate();
	expect(requests.map(({ url }) => url)).toEqual(["https://first.invalid/v1/embeddings", "https://second.invalid/v1/embeddings"]);
	requests[1].reply(queryResponse());
	await current;
	requests[0].reply(queryResponse());
	await old;
	const cached = call(1);
	await setImmediate();
	expect(requests).toHaveLength(2);
	await cached;
	expect(classified).toEqual([["note-1"], ["note-0"], ["note-1"]]);
}));

for (const available of [false, true]) {
	test(`late auth ${available ? "success" : "failure"} cannot displace another endpoint's cached query`, () => withQueryPreflight(async ({ call, stallAuth, finishAuth, classified, requests }) => {
		stallAuth(0);
		const old = call(0);
		await setImmediate();
		const current = call(1);
		await setImmediate();
		expect(requests.map(({ url }) => url)).toEqual(["https://second.invalid/v1/embeddings"]);
		requests[0].reply(queryResponse());
		await current;
		finishAuth(available);
		if (available) {
			await setImmediate();
			expect(requests[1]?.url).toBe("https://first.invalid/v1/embeddings");
			requests[1].reply(queryResponse());
		}
		await old;
		const cached = call(1);
		await setImmediate();
		expect(requests).toHaveLength(available ? 2 : 1);
		await cached;
		expect(classified).toEqual([["note-1"], available ? ["note-0"] : [], ["note-1"]]);
	}));
}

test("Stage 2 uses the originating preflight's embedding after a sibling replaces the cache", () => withQueryPreflight(async ({ call, pauseFirstClassifier, resumeClassifier, classified, reviewed, requests }) => {
	pauseFirstClassifier();
	const first = call();
	await setImmediate();
	requests[0].reply(queryResponse());
	await setImmediate();
	expect(classified).toEqual([["note-0"]]);
	const sibling = call(1);
	await setImmediate();
	requests[1].reply(queryResponse());
	await sibling;
	resumeClassifier();
	await first;
	expect(classified).toEqual([["note-0"], ["note-1"]]);
	expect(reviewed).toEqual([["note-0"]]);
}));

test("cancelling one embedding does not abort a different preflight", () => withQueryPreflight(async ({ call, requests }) => {
	const first = new AbortController();
	const second = new AbortController();
	const old = call(0, first.signal);
	const current = call(0, second.signal);
	await setImmediate();
	expect(requests).toHaveLength(2);
	first.abort();
	expect(requests[0].signal?.aborted).toBe(true);
	expect(requests[1].signal?.aborted).toBe(false);
	requests[0].reply(Response.error());
	requests[1].reply(queryResponse());
	await Promise.all([old, current]);
	const cached = call(0, second.signal);
	await setImmediate();
	expect(requests).toHaveLength(2);
	await cached;
}));

test("prescore and sibling share an embedding and rank the same evidence", () => withQueryPreflight(async ({ call, prescore, classified, requests }) => {
	await prescore("speculative");
	await setImmediate();
	expect(classified).toEqual([]);
	expect(requests).toHaveLength(1);

	const sibling = call();
	await setImmediate();
	expect(requests).toHaveLength(1);
	requests[0].reply(queryResponse());
	await sibling;

	const final = call(0, undefined, "speculative");
	await setImmediate();
	expect(requests).toHaveLength(1);
	await final;
	expect(classified).toEqual([["note-0"], ["note-0"]]);
}));

test("an embedding failure preserves a prescore with the same learned evidence", () => withQueryPreflight(async ({ call, prescore, classified, requests }) => {
	await prescore("speculative");
	await setImmediate();
	expect(classified).toEqual([]);
	expect(requests).toHaveLength(1);

	const final = call(0, undefined, "speculative");
	await setImmediate();
	expect(requests).toHaveLength(1);
	requests[0].reply(new Response(null, { status: 503 }));
	await final;
	expect(classified).toEqual([[]]);
}));

test("a split selector supports other registered providers and abstains without registry support", async () => {
	const dir = mkdtempSync(join(tmpdir(), "embedding-selector-"));
	try {
		writeFileSync(join(dir, "auto-mode.json"), JSON.stringify({ embeddingProvider: "gateway", embeddingModel: "family/vector" }));
		const spec = loadSettings(join(dir, "auto-mode.json")).embeddingModel!;
		expect(spec).toBe("gateway/family/vector");
		expect((await resolveEmbeddingBackend(ctx, spec))?.model).toBe(spec);
		expect(await resolveEmbeddingBackend({ modelRegistry: {} } as ExtensionContext, spec)).toBeNull();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("explicit Go adapter uses the provider key only at its dedicated embedding endpoint", async () => {
	const model = "opencode-go/gemini-embedding-2";
	const fetch = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ data: [{ embedding: [1, 2] }] }));
	let baseUrl: string | undefined;
	const context = { modelRegistry: {
		getProviderAuth: async (id: string) => id === "opencode-go" ? { auth: { apiKey: "fixture", baseUrl } } : undefined,
	} } as unknown as ExtensionContext;
	try {
		const backend = await resolveEmbeddingBackend(context, model, "opencode-go");
		expect(await backend?.embed(["fixture"])).toEqual([[1, 2]]);
		const [url, options] = fetch.mock.calls[0];
		expect(String(url)).toBe("https://opencode.ai/inference/go/openai/v1/embeddings");
		expect(options?.redirect).toBe("error");
		baseUrl = "https://other.invalid";
		expect(await resolveEmbeddingBackend(context, model, "opencode-go")).toBeNull();
		expect(fetch).toHaveBeenCalledTimes(1);
	} finally { fetch.mockRestore(); }
});
