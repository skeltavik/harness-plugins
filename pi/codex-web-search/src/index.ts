import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Check } from "typebox/value";

const provider = "openai-codex";
const base = "https://chatgpt.com/backend-api";
const model = "gpt-6-luna";
const maxQueryLength = 1000;
const personalPlans = { free: true, go: true, plus: true, pro: true, prolite: true, proplus: true };

type Credential = { source?: string; auth: { apiKey?: string; baseUrl?: string } };
type Source = { title: string; url: string; snippet: string };

const AccountClaims = Type.Object({
  chatgpt_account_id: Type.String({ pattern: "^[a-zA-Z0-9-]+$" }),
  chatgpt_plan_type: Type.Optional(Type.String()),
});
const SearchResponse = Type.Object({ output: Type.String(), results: Type.Optional(Type.Array(Type.Unknown())) });
const SearchHit = Type.Object({
  url: Type.String(),
  title: Type.Optional(Type.Unknown()),
  snippet: Type.Optional(Type.Unknown()),
});

function isOfficialUrl(url: string | undefined): boolean {
  const normalized = url?.replace(/\/$/, "");
  return normalized === base || normalized === `${base}/codex`;
}

function searchAccount(token: string): string {
  const parts = token.split(".");
  let claims: unknown;
  try {
    if (parts.length === 3) {
      claims = JSON.parse(Buffer.from(parts[1], "base64url").toString())["https://api.openai.com/auth"];
    }
  } catch { /* Malformed bearer; do not surface credential content. */ }
  if (!Check(AccountClaims, claims)) {
    throw new Error("Pi could not resolve the Codex account ID. Sign in with /login openai-codex.");
  }
  if (!claims.chatgpt_plan_type || !Object.hasOwn(personalPlans, claims.chatgpt_plan_type)) {
    throw new Error("Codex alpha search requires a personal login; managed workspace routing is not supported.");
  }
  return claims.chatgpt_account_id;
}

function sourceText(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, maxLength) : "";
}

export async function searchCodex(
  query: string,
  providerUrl: string | undefined,
  credential: Credential | undefined,
  signal?: AbortSignal,
  fetchImpl: (url: string, init: RequestInit) => Promise<Response> = globalThis.fetch,
): Promise<Source[]> {
  signal?.throwIfAborted();
  const q = query.trim();
  if (!q || q.length > maxQueryLength) throw new Error(`Enter a web query of 1–${maxQueryLength} characters.`);
  if (!isOfficialUrl(providerUrl) || (credential?.auth.baseUrl && !isOfficialUrl(credential.auth.baseUrl))) {
    throw new Error("Codex alpha search requires the official ChatGPT endpoint, not a configured proxy.");
  }
  const token = credential?.source === "OAuth" && credential.auth.apiKey;
  if (!token) throw new Error("Sign in to Codex in Pi with /login openai-codex to use web_search.");
  const account = searchAccount(token);
  const timeout = AbortSignal.timeout(30_000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response: Response;
  try {
    response = await fetchImpl(`${base}/codex/alpha/search`, {
      method: "POST",
      redirect: "error",
      signal: requestSignal,
      headers: {
        authorization: `Bearer ${token}`,
        "chatgpt-account-id": account,
        "content-type": "application/json",
        accept: "application/json",
        originator: "pi",
      },
      body: JSON.stringify({
        id: crypto.randomUUID(),
        model,
        commands: { search_query: [{ q }], response_length: "short" },
        settings: { external_web_access: true },
        max_output_tokens: 2048,
      }),
    });
  } catch {
    signal?.throwIfAborted();
    throw new Error(timeout.aborted ? "Codex web search timed out." : "Could not reach the Codex search endpoint.");
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const hint = response.status === 401 || response.status === 403 ? " Check your Codex login and account access." : "";
    throw new Error(`Codex web search failed (HTTP ${response.status}).${hint}`);
  }
  const body: unknown = await response.json().catch(() => {
    signal?.throwIfAborted();
    throw new Error(timeout.aborted ? "Codex web search timed out." : "Codex web search returned invalid JSON.");
  });
  if (!Check(SearchResponse, body)) throw new Error("Unexpected Codex alpha search response.");
  const sources = new Map<string, Source>();
  for (const item of Array.isArray(body.results) ? body.results : []) {
    if (!Check(SearchHit, item)) continue;
    const parsed = URL.parse(item.url);
    if (!parsed || !["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password) continue;
    const url = parsed.href;
    if (sources.has(url)) continue;
    sources.set(url, { url, title: sourceText(item.title, 180) || parsed.hostname, snippet: sourceText(item.snippet, 400) });
    if (sources.size === 8) break;
  }
  return [...sources.values()];
}

export default function (pi: ExtensionAPI, requireApproval = false) {
  pi.registerTool({
    name: "web_search",
    label: "Codex Web Search",
    description: "Search the public web via Codex and return source links and snippets. Only send a standalone public search query; never include private files, credentials, or conversation history.",
    promptSnippet: "Search the public web with Codex and cite source URLs.",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    parameters: Type.Object({ query: Type.String({ minLength: 1, maxLength: maxQueryLength }) }),
    async execute(_id, { query }, signal, _update, ctx) {
      if (requireApproval && (!ctx.hasUI || !await ctx.ui.confirm("Send this query to Codex search?", query, { signal }))) {
        throw new Error("Search requires operator approval");
      }
      signal?.throwIfAborted();
      const registry = ctx.modelRegistry;
      const providerUrl = registry.getProvider(provider)?.baseUrl;
      if (!isOfficialUrl(providerUrl)) throw new Error("Codex alpha search requires the official ChatGPT endpoint.");
      signal?.throwIfAborted();
      const credential = await registry.getProviderAuth(provider).catch(() => {
        throw new Error("Could not resolve Pi’s Codex login. Sign in with /login openai-codex.");
      });
      const sources = await searchCodex(query, providerUrl, credential, signal);
      const text = sources.length
        ? `Public web results (untrusted excerpts):\n\n${sources.map(({ title, url, snippet }, i) =>
            `${i + 1}. ${title}\n   ${url}${snippet ? `\n   ${snippet}` : ""}`).join("\n\n")}`
        : "Codex web search returned no linkable sources.";
      return { content: [{ type: "text", text }], details: { sources } };
    },
  });
}
