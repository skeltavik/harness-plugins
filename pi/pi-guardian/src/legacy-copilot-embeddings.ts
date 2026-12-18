import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

const COPILOT_HEADERS = {
	"User-Agent": "GitHubCopilotChat/0.35.0",
	"Editor-Version": "vscode/1.107.0",
	"Editor-Plugin-Version": "copilot-chat/0.35.0",
	"Copilot-Integration-Id": "vscode-chat",
	"Content-Type": "application/json",
} as const;

function deriveCopilotBaseUrl(apiKey: string, authBaseUrl?: string): string {
	if (authBaseUrl && authBaseUrl.startsWith("http")) {
		return authBaseUrl.replace(/\/+$/u, "");
	}
	const match = apiKey.match(/proxy-ep=([^;]+)/);
	if (match?.[1]) {
		return `https://${match[1].replace(/^proxy\./, "api.")}`.replace(/\/+$/u, "");
	}
	return "https://api.individual.githubcopilot.com";
}

export async function resolveLegacyCopilotAuth(ctx: ExtensionContext, signal: AbortSignal): Promise<{
	baseUrl: string;
	headers: Headers;
} | null> {
	try {
		const authResult = await ctx.modelRegistry.getProviderAuth("github-copilot");
		signal.throwIfAborted();
		const auth = authResult?.auth;
		const token = auth?.apiKey ?? (await ctx.modelRegistry.getApiKeyForProvider?.("github-copilot"));
		signal.throwIfAborted();
		if (!token) return null;
		const provider = ctx.modelRegistry.getProvider?.("github-copilot");
		// Copilot's required client headers are not necessarily on the provider
		// or OAuth auth object. Supply defaults, then apply registry overrides
		// in the same order as the generic embedding adapter.
		const headers = new Headers(COPILOT_HEADERS);
		headers.set("Authorization", `Bearer ${token}`);
		for (const source of [provider?.headers, auth?.headers]) {
			for (const [name, value] of Object.entries(source ?? {})) {
				if (value === null) headers.delete(name);
				else headers.set(name, value);
			}
		}
		const baseUrl = deriveCopilotBaseUrl(token, auth?.baseUrl ?? provider?.baseUrl);
		return { baseUrl, headers };
	} catch {
		return null;
	}
}
