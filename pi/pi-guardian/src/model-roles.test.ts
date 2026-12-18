import { expect, test } from "bun:test";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolveEmbeddingBackend } from "./embeddings.ts";
import { type EmbeddingAdapters, selectDecision } from "./model-roles.ts";
import { pickStage2Models, requestChatText, requestClassification, resolveActiveClassifier } from "./pi-models.ts";

test("three independent roles use two registry capabilities and an opaque binary adapter", async () => {
	const calls: string[] = [];
	const decision = { provider: "lab", id: "verdict", api: "tree" };
	const chat = { provider: "other", id: "explain", api: "stream" };
	const ctx = {
		sessionManager: {},
		modelRegistry: {
			getAvailableOfType: async (kind: string) => kind === "classifier" ? [decision] : [],
			getAvailable: () => [chat],
			classify: async (model: typeof decision) => {
				calls.push(model.provider);
				return { stopReason: "stop", answers: {} };
			},
			streamSimple: (model: typeof chat) => ({ async result() {
				calls.push(model.provider);
				return { stopReason: "stop", content: [{ type: "text", text: "ok" }] };
			} }),
			getProvider: () => { calls.push("unexpected HTTP"); },
		},
	} as unknown as ExtensionContext;
	const selected = await resolveActiveClassifier(ctx, "lab/verdict");
	await requestClassification(ctx, selected.model, { state: {}, questions: {} }, new AbortController().signal);
	const [writer] = pickStage2Models(ctx, ["other/explain"]);
	expect((await requestChatText(ctx, writer, { systemPrompt: "", userText: "sample", maxTokens: 10, timeoutMs: 200 }))?.text).toBe("ok");
	const adapters: EmbeddingAdapters = new Map([["binary", async ({provider, id}) => ({
		identity: "fixture-v1",
		async embed(texts, signal) {
			signal.throwIfAborted();
			calls.push(provider + "/" + id);
			return texts.map(text => Array.from(new Uint8Array([text.length, 7])));
		},
	})]]);
	const backend = await resolveEmbeddingBackend(ctx, "unknown/family/encoder", "binary", adapters);
	expect(await backend?.embed(["abc"])).toEqual([[3, 7]]);
	expect(await resolveEmbeddingBackend(ctx, "unknown/family/encoder", "missing", adapters)).toBeNull();
	expect(calls).toEqual(["lab", "other", "unknown/family/encoder"]);
	expect(pickStage2Models(ctx, ["lab/verdict"])).toEqual([]);
	expect(selectDecision([{spec:"a"}, {spec:"b"}], "auto")).toBeUndefined();
	expect(selectDecision([], "auto")).toBeUndefined();
});

test("adapter identity scopes the cache and invalid or cancelled batches abstain", async () => {
	const controller = new AbortController();
	const ctx = { signal: controller.signal } as ExtensionContext;
	let identity = "first";
	const adapters: EmbeddingAdapters = new Map([["custom", async () => ({
		identity, async embed() { return [[NaN]]; },
	})]]);
	const resolve = () => resolveEmbeddingBackend(ctx, "vendor/one", "custom", adapters);
	const backend = await resolve();
	expect(await backend?.embed(["text"])).toBeNull();
	identity = "second";
	expect((await resolve())?.source).not.toBe(backend?.source);
	controller.abort();
	expect(await resolve()).toBeNull();
});

test("the review engine accepts a non-Pi host with in-process decision and language calls", async () => {
	const { evaluateStage1, runStage2VerifyAndExplain } = await import("./stages.ts");
	const selected: string[] = [];
	const choice = (value: string) => ({ type: "choice" as const, choice: value, probabilities: { [value]: 1 } });
	const host: import("./review-context.ts").ReviewContext = {
		cwd: "/synthetic", sessionManager: { getBranch: () => [] },
		async decision(spec) {
			selected.push(spec);
			return { spec, label: "local", async classify({ state, questions }) {
				expect(state.planned_action).toBeDefined();
				expect(questions.risk_level.type).toBe("choice");
				return { modelId: spec, answers: {
					risk_level: choice("high"), risk_category: choice("none"), user_authorization: choice("unknown"),
					prompt_injection: { type: "bool", probability: 0 },
				} };
			} };
		},
		language(spec) {
			selected.push(String(spec));
			return [async () => ({ text: '{"verdict":"ask","missing_fact":"Which project?"}', complete: true, modelId: String(spec) })];
		},
	};
	const memory = { version: 1 as const, precedents: [] };
	const first = await evaluateStage1(host, undefined, "local/decision", "fixture", {}, "balanced", memory);
	const second = await runStage2VerifyAndExplain(host, undefined, "fixture", {}, first, "balanced", memory, "process/explain");
	expect(first.effectiveVerdict).toBe("ask");
	expect(second?.missingFact).toBe("Which project?");
	expect(selected).toEqual(["local/decision", "process/explain"]);
});

test("missing capabilities never send an explicit language or embedding request to another provider", async () => {
	const { piReviewContext } = await import("./pi-review.ts");
	const { evaluateStage1, runStage3ReasonAndVerify } = await import("./stages.ts");
	let calls = 0;
	const ctx = {
		cwd: "/synthetic", sessionManager: { getBranch: () => [] }, model: { provider: "unlisted", id: "session" },
		modelRegistry: { getAvailable: () => [], streamSimple: () => { calls++; }, getProviderAuth: () => { calls++; } },
	} as unknown as ExtensionContext;
	const host = piReviewContext(ctx);
	const memory = { version: 1 as const, precedents: [] };
	const first = await evaluateStage1(host, undefined, "other/judge", "fixture", {}, "balanced", memory);
	expect(first).toMatchObject({ effectiveVerdict: "ask", fallback: true });
	expect(host.language("other/explain")).toEqual([]);
	expect(await runStage3ReasonAndVerify(host, new AbortController().signal, "fixture", {}, first, null,
		"balanced", memory, ["other/explain"])).toBeNull();
	expect(await resolveEmbeddingBackend(ctx, "other/vector", "missing")).toBeNull();
	expect(await resolveEmbeddingBackend(ctx, "other/vector", "opencode-go")).toBeNull();
	expect(calls).toBe(0);
});

test("a new embedding binding needs explicit backfill and only receives this project's eligible entries", async () => {
	const { mkdtempSync, rmSync, writeFileSync } = await import("node:fs");
	const { join } = await import("node:path");
	const { tmpdir } = await import("node:os");
	const { createGuardianRuntime } = await import("./runtime.ts");
	const root = mkdtempSync(join(tmpdir(), "guardian-rebind-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	try {
		const cwd = join(root, "first");
		const ctx = { cwd, ui: { notify() {} } } as unknown as ExtensionContext;
		const requests: string[] = [];
		const adapters: EmbeddingAdapters = new Map([["binary", async () => ({
			identity: "new", async embed(texts) { requests.push(...texts); return texts.map(() => [1, 0]); },
		})]]);
		const model = "example/vector";
		writeFileSync(join(root, "auto-mode.json"), JSON.stringify({
			similarityBackend: "embeddings", embeddingModel: model, embeddingAdapter: "binary",
		}));
		const entry = { kind: "rule", decision: "allow", scope: "project", count: 1, createdAt: 1, updatedAt: 1,
			projectCwd: cwd, embedding: { model, source: "old", b64: "AAAAAA==" } };
		writeFileSync(join(root, "auto-mode-memory.json"), JSON.stringify({ version: 1, precedents: [
			{ ...entry, id: "one", note: "first task" },
			{ ...entry, id: "two", note: "second task", projectCwd: join(root, "second") },
			{ ...entry, id: "three", kind: "action", action: "exact lookup", readPreference: "bound" },
		] }));
		const runtime = createGuardianRuntime({ registerFlag() {}, on() {}, events: { on() {} } } as never, adapters);
		await runtime.embedMissingPrecedents(ctx);
		expect(requests).toEqual([]);
		expect(runtime.embeddingStatus(cwd)).toMatchObject({ total: 1, embedded: 0 });
		await runtime.embedMissingPrecedents(ctx, undefined, true);
		expect(requests).toHaveLength(1);
		expect(requests[0]).toContain("first task");
		expect(runtime.embeddingStatus(cwd)).toMatchObject({ total: 1, embedded: 1 });
	} finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(root, { recursive: true, force: true });
	}
});
