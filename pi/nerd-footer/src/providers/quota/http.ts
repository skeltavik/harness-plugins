import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

export function record(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? value as Record<string, unknown> : undefined;
}

export function finite(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function percentRemaining(used: number): number {
	return 100 - Math.min(100, Math.max(0, used));
}

// Resolve the credential again before publishing a result, so an in-flight reply
// for an account that logged out or switched credentials can't update the footer.
export async function fetchUsageJson(
	url: string,
	getHeaders: () => Promise<Record<string, string> | undefined>,
	signal: AbortSignal,
): Promise<unknown> {
	const headers = await getHeaders();
	if (!headers || signal.aborted) return;
	const response = await fetch(url, {
		headers: { Accept: "application/json", "User-Agent": "pi-nerd-footer", ...headers },
		signal,
		redirect: "error",
	});
	if (!response.ok) {
		void response.body?.cancel().catch(() => {});
		return;
	}
	const data: unknown = await response.json();
	if (!signal.aborted && JSON.stringify(await getHeaders()) === JSON.stringify(headers)) return data;
}

export async function firstPartyApiKey(
	ctx: ExtensionContext,
	provider: string,
	origin: string,
): Promise<string | undefined> {
	const registry = ctx.modelRegistry;
	const providerUrl = registry.getProvider(provider)?.baseUrl;
	// Never forward a key configured for a custom gateway to the first-party API.
	if (providerUrl && new URL(providerUrl).origin !== origin) return;
	const auth = (await registry.getProviderAuth(provider))?.auth;
	if (auth?.baseUrl && new URL(auth.baseUrl).origin !== origin) return;
	if (auth?.apiKey) return auth.apiKey;

	// OAuth providers such as Kimi For Coding expose a bearer header instead of an API key.
	for (const [name, value] of Object.entries(auth?.headers ?? {})) {
		if (name.toLowerCase() !== "authorization" || !value) continue;
		const match = /^Bearer\s+(\S+)$/i.exec(value);
		if (match) return match[1];
	}
}
