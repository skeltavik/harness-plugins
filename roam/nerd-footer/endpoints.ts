// Never take destinations from the page, the provider's payload or its configured base URL.
const codex = "https://chatgpt.com/backend-api/wham/usage";
const go = "https://opencode.ai/zen/go/v1/usage";
export const creditsURL =
  "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";

export function usageURL(kind: string, provider: string, method: string) {
  if (kind !== "pi.providers." + provider) return;
  if (provider === "openai-codex" && method === "oauth") return codex;
  if (provider === "opencode-go" && method === "api_key") return go;
}

// Check the final destination and verb before attaching authorization.
export function allowedRequest(usage: string, target: string, body?: string) {
  if (usage === go) return target === go && body === undefined;
  if (usage !== codex) return false;
  return body === undefined
    ? target === codex || target === creditsURL
    : target === creditsURL + "/consume";
}
