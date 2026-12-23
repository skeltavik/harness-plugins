import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  truncateHead,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  formatSearchText, isOfficialUrl, isRecord, maxDomains, maxQueries, maxQueryChars, maxResultsLimit,
  provider, resolveSearchConfig, responseLengths, searchCodex, searchOptions, sourceText, type SearchOutcome,
} from "./core.ts";
export * from "./core.ts";

const maxContextChars = 4_000;

const WebSearchParams = Type.Object({
  query: Type.String({
    minLength: 1,
    maxLength: maxQueryChars,
    description:
      "A public web search query. Do not include private files, credentials, or conversation history.",
  }),
  additional_queries: Type.Optional(
    Type.Array(Type.String({ minLength: 1, maxLength: 2000 }), {
      maxItems: maxQueries - 1,
      description: "Up to three additional public queries for the same search request.",
    }),
  ),
  recency_days: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 3650,
      description: "Prefer results from the last N days.",
    }),
  ),
  domains: Type.Optional(
    Type.Array(
      Type.String({
        minLength: 1,
        maxLength: 253,
        pattern: "^[A-Za-z0-9.-]+$",
      }),
      {
        maxItems: maxDomains,
        description: "Restrict results to these plain domain names, such as docs.python.org.",
      },
    ),
  ),
  response_length: Type.Optional(
    Type.Union(responseLengths.map((value) => Type.Literal(value)), {
      description: "Requested answer length for this search.",
    }),
  ),
  max_results: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: maxResultsLimit,
      description: "Maximum number of cited sources to return.",
    }),
  ),
});

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is { type: "text"; text: string } =>
      isRecord(block) && block.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("\n");
}

export function recentSearchContext(branch: readonly unknown[], maxChars = maxContextChars): string | undefined {
  const messages: Array<{ role: "user" | "assistant"; text: string }> = [];
  for (const entry of branch) {
    if (!isRecord(entry) || entry.type !== "message" || !isRecord(entry.message)) continue;
    const message = entry.message;
    if (message.role !== "user" && message.role !== "assistant") continue;
    if (message.role === "assistant" && message.stopReason !== "stop") continue;
    const text = sourceText(extractMessageText(message.content), maxContextChars);
    if (text) messages.push({ role: message.role, text });
  }
  const userIndices = messages
    .map((message, index) => (message.role === "user" ? index : -1))
    .filter((index) => index >= 0);
  if (!userIndices.length) return undefined;
  const start = userIndices.length >= 2 ? userIndices[userIndices.length - 2] : userIndices[0];
  const rendered = messages
    .slice(start)
    .map((message) => `${message.role === "user" ? "User" : "Assistant"}: ${message.text}`)
    .join("\n");
  const chars = Array.from(rendered);
  if (chars.length <= maxChars) return rendered;
  return `… ${chars.slice(-(maxChars - 2)).join("")}`;
}

export function formatSearchResult(
  query: string,
  outcome: SearchOutcome,
): { text: string; truncated: boolean; totalLines: number; totalBytes: number } {
  const raw = formatSearchText(query, outcome);
  const truncated = truncateHead(raw, { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES });
  const text = truncated.truncated
    ? `${truncated.content}\n\n[Output truncated: showing ${truncated.outputLines} of ${truncated.totalLines} lines (${formatSize(truncated.outputBytes)} of ${formatSize(truncated.totalBytes)}).]`
    : truncated.content;
  return {
    text,
    truncated: truncated.truncated,
    totalLines: truncated.totalLines,
    totalBytes: truncated.totalBytes,
  };
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "web_search",
    label: "Codex Web Search",
    description:
      "Search the public web via Codex and return a provider answer with cited source links and snippets. " +
      "Only send a standalone public search query; never include private files, credentials, or conversation history.",
    promptSnippet: "Search the public web with Codex and cite source URLs.",
    promptGuidelines: [
      "Use Codex web_search for current public information and documentation; follow up with web_fetch on important source URLs.",
      "Keep search queries public and standalone; do not include private files, credentials, or conversation history.",
    ],
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: true },
    parameters: WebSearchParams,
    async execute(_id, params, signal, _update, ctx) {
      const registry = ctx.modelRegistry;
      const providerUrl = registry.getProvider(provider)?.baseUrl;
      if (!isOfficialUrl(providerUrl)) throw new Error("Codex alpha search requires the official ChatGPT endpoint.");
      signal?.throwIfAborted();
      const credential = await registry.getProviderAuth(provider).catch(() => {
        throw new Error("Could not resolve Pi’s Codex login. Sign in with /login openai-codex.");
      });
      if (credential?.source !== "OAuth" || !credential.auth.apiKey) {
        throw new Error("Sign in to Codex in Pi with /login openai-codex to use web_search.");
      }
      const config = resolveSearchConfig(process.env, ctx.model);
      const { includeContext, ...searchConfig } = config;
      const input = includeContext ? recentSearchContext(ctx.sessionManager.getBranch()) : undefined;
      const outcome = await searchCodex(params.query, providerUrl, credential, signal, undefined, {
        ...searchOptions(params, searchConfig), input,
      });
      const formatted = formatSearchResult(params.query, outcome);
      return {
        content: [{ type: "text", text: formatted.text }],
        details: {
          query: params.query,
          model: config.model,
          responseLength: params.response_length ?? config.responseLength,
          sources: outcome.sources,
          truncated: formatted.truncated,
          ...(formatted.truncated
            ? { totalLines: formatted.totalLines, totalBytes: formatted.totalBytes }
            : {}),
        },
      };
    },
  });
}
