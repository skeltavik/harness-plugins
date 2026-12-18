import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolveLegacyCopilotAuth } from "./legacy-copilot-embeddings.ts";
import { withProviderDeadline } from "./provider-request.ts";

const EMBEDDING_TIMEOUT_MS = 2_500;

export interface EmbeddingBackend {
	model: string;
	source: string;
	embed(redactedTexts: string[]): Promise<number[][] | null>;
}

/**
 * Bind one batch or cache lookup to the configured model and effective Pi endpoint.
 * Only the digest is stored with vectors. Credentials and raw URLs are kept in memory.
 */
export async function resolveEmbeddingBackend(ctx: ExtensionContext, model: string): Promise<EmbeddingBackend | null> {
	const separator = model.indexOf("/");
	const modelId = model.slice(separator + 1);
	const provider = model.slice(0, separator);
	if (!modelId) return null;
	try {
		const auth = await withProviderDeadline(EMBEDDING_TIMEOUT_MS, [ctx.signal], async (signal) => separator < 0 || provider === "github-copilot"
			? resolveLegacyCopilotAuth(ctx, signal)
			: provider === "omlx" ? resolveOmlxAuth() : resolveEmbeddingAuth(ctx, provider));
		if (!auth || ctx.signal?.aborted) return null;
		const endpoint = new URL(auth.baseUrl);
		if (endpoint.protocol !== "https:" && endpoint.protocol !== "http:") return null;
		endpoint.pathname = `${endpoint.pathname.replace(/\/+$/u, "")}/embeddings`;
		endpoint.hash = "";
		const source = createHash("sha256").update(JSON.stringify([model, endpoint.href])).digest("hex");
		return { model, source, embed: (texts) => requestEmbeddings(endpoint, auth.headers, modelId, texts, ctx.signal) };
	} catch {
		return null;
	}
}

async function requestEmbeddings(
	endpoint: URL, headers: HeadersInit, model: string, redactedTexts: string[], signal?: AbortSignal,
): Promise<number[][] | null> {
	if (redactedTexts.length === 0) return [];
	try {
		return await withProviderDeadline(EMBEDDING_TIMEOUT_MS, [signal], async (requestSignal) => {
			const res = await fetch(endpoint, {
				method: "POST",
				redirect: "error",
				headers,
				body: JSON.stringify({ model, input: redactedTexts }),
				signal: requestSignal,
			});
			requestSignal.throwIfAborted();
			if (!res.ok) return null;
			const payload: unknown = await res.json();
			requestSignal.throwIfAborted();
			return decodeEmbeddingBatch(payload, redactedTexts.length);
		});
	} catch {
		return null;
	}
}

function decodeEmbeddingBatch(payload: unknown, count: number): number[][] | null {
	if (!payload || typeof payload !== "object" || !("data" in payload) ||
		!Array.isArray(payload.data) || payload.data.length !== count) return null;

	const vectors: number[][] = new Array(count);
	let dimensions: number | undefined;
	for (const [position, row] of payload.data.entries()) {
		if (!row || typeof row !== "object") return null;
		const index = row.index === undefined ? position : row.index;
		const vector: unknown = row.embedding;
		if (typeof index !== "number" || !Number.isInteger(index) || index < 0 ||
			index >= count || vectors[index]) return null;
		if (!Array.isArray(vector) || vector.length === 0 ||
			(dimensions !== undefined && vector.length !== dimensions) ||
			!vector.every((value) => typeof value === "number" && Number.isFinite(Math.fround(value)))) return null;
		dimensions = vector.length;
		vectors[index] = vector;
	}
	return vectors;
}

function resolveOmlxAuth() {
	const headers = new Headers({ "Content-Type": "application/json" });
	let key = process.env.OMLX_API_KEY;
	if (!key) {
		try {
			const config = JSON.parse(readFileSync(join(homedir(), ".omlx", "settings.json"), "utf8"));
			if (typeof config?.auth?.api_key === "string") key = config.auth.api_key;
		} catch {
			// A local server can run without authentication.
		}
	}
	if (key) headers.set("Authorization", `Bearer ${key}`);
	return { baseUrl: "http://127.0.0.1:8000/v1", headers };
}

async function resolveEmbeddingAuth(ctx: ExtensionContext, providerId: string) {
	const provider = ctx.modelRegistry.getProvider(providerId);
	if (!provider) return null;
	const auth = (await ctx.modelRegistry.getProviderAuth(providerId))?.auth;
	const baseUrl = auth?.baseUrl ?? provider.baseUrl;
	if (!auth || !baseUrl) return null;
	const headers = new Headers({ "Content-Type": "application/json" });
	if (auth.apiKey) headers.set("Authorization", `Bearer ${auth.apiKey}`);
	for (const source of [provider.headers, auth.headers]) {
		for (const [name, value] of Object.entries(source ?? {})) {
			if (value === null) headers.delete(name);
			else headers.set(name, value);
		}
	}
	return { baseUrl, headers };
}
