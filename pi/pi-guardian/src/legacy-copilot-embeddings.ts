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
	headers: Record<string, string>;
} | null> {
	try {
		const authResult = await ctx.modelRegistry.getProviderAuth("github-copilot");
		signal.throwIfAborted();
		const token = authResult?.auth?.apiKey ?? (await ctx.modelRegistry.getApiKeyForProvider("github-copilot"));
		if (!token) return null;
		const baseUrl = deriveCopilotBaseUrl(token, authResult?.auth?.baseUrl);
		const headers: Record<string, string> = {
			...COPILOT_HEADERS,
			...(authResult?.auth?.headers ?? {}),
			Authorization: `Bearer ${token}`,
		};
		return { baseUrl, headers };
	} catch {
		return null;
	}
}
