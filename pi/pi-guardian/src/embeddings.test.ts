import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolveEmbeddingBackend } from "./embeddings.ts";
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

test("embedding configuration requires a model in auto-mode.json", () => {
	const root = mkdtempSync(join(tmpdir(), "guardian-embedding-settings-"));
	const path = join(root, "auto-mode.json");
	try {
		expect(loadSettings(path).embeddingModel).toBeUndefined();
		writeFileSync(path, JSON.stringify({ similarityBackend: "embeddings", embeddingModel: "auto" }));
		expect(loadSettings(path).embeddingModel).toBeUndefined();
		writeFileSync(path, JSON.stringify({ similarityBackend: "embeddings", embeddingModel: " gateway/vendor/model " }));
		expect(loadSettings(path).embeddingModel).toBe("gateway/vendor/model");
	} finally {
		rmSync(root, { force: true, recursive: true });
	}
});
