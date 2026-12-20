import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { EmbeddingAdapter } from "./model-roles.ts";
import { embeddingAuth } from "./pi-embedding-auth.ts";

// Compatibility transport for the existing Pi provider settings.
export function piEmbeddingHttp(ctx: ExtensionContext, go = false): EmbeddingAdapter {
	return async ({provider, id}, signal) => {
		const auth = go ? await goAuth(ctx, provider) : await embeddingAuth(ctx, provider, signal);
		if (!auth) return null;
		const endpoint = new URL(auth.baseUrl);
		if (endpoint.protocol !== "https:" && endpoint.protocol !== "http:") return null;
		endpoint.pathname = `${endpoint.pathname.replace(/\/+$/u, "")}/embeddings`;
		endpoint.hash = "";
		return {
			identity: endpoint.href,
			async embed(input, requestSignal) {
				const res = await fetch(endpoint, {
					method: "POST", redirect: "error", headers: auth.headers,
					body: JSON.stringify({ model: id, input }), signal: requestSignal,
				});
				requestSignal.throwIfAborted();
				return res.ok ? decodeEmbeddingBatch(await res.json(), input.length) : null;
			},
		};
	};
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

// Pi exposes several native API roots for this provider, with no shared
// embedding base URL. Opt into the official embedding endpoint explicitly.
async function goAuth(ctx: ExtensionContext, provider: string) {
	if (provider !== "opencode-go") return null;
	const auth = (await ctx.modelRegistry.getProviderAuth(provider))?.auth;
	const baseUrl = "https://opencode.ai/inference/go/openai/v1";
	if (!auth?.apiKey || (auth.baseUrl && auth.baseUrl !== baseUrl)) return null;
	return { baseUrl, headers: new Headers({
		"Content-Type": "application/json", Authorization: `Bearer ${auth.apiKey}`,
	}) };
}
