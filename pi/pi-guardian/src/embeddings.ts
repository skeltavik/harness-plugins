import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { bindEmbeddings, type EmbeddingAdapters } from "./model-roles.ts";
import { piEmbeddingHttp } from "./pi-embedding-http.ts";

export type { EmbeddingBackend } from "./model-roles.ts";

export function resolveEmbeddingBackend(ctx: ExtensionContext, model: string,
	adapterName?: string, adapters?: EmbeddingAdapters) {
	// An explicit adapter is exclusive. Never send its inputs to the legacy transport.
	const adapter = adapterName === undefined ? piEmbeddingHttp(ctx)
		: adapterName === "opencode-go" ? piEmbeddingHttp(ctx, true) : adapters?.get(adapterName);
	return bindEmbeddings(model, adapter, ctx.signal, adapterName);
}
