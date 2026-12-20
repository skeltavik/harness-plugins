import { readFileSync } from "node:fs";
import { localModelSettings } from "./pi-config.ts";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { resolveLegacyCopilotAuth } from "./legacy-copilot-embeddings.ts";

// Older configurations selected these transports before registry routing
// existed. Keep their credentials local to the original adapter.
export function embeddingAuth(ctx: ExtensionContext, provider: string, signal: AbortSignal) {
	if (!provider || provider === "github-copilot") return resolveLegacyCopilotAuth(ctx, signal);
	if (provider === "omlx") return resolveOmlxAuth();
	return resolveEmbeddingAuth(ctx, provider);
}

function resolveOmlxAuth() {
	const headers = new Headers({ "Content-Type": "application/json" });
	let key = process.env.OMLX_API_KEY;
	if (!key) {
		try {
			const config = JSON.parse(readFileSync(localModelSettings(), "utf8"));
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
