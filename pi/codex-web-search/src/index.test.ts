import { afterEach, expect, test } from "bun:test";
import extension, {
  formatSearchResult,
  recentSearchContext,
  resolveSearchConfig,
  searchCodex,
  type Credential,
} from "./index.ts";

const baseUrl = "https://chatgpt.com/backend-api";
const accountBase = "test-account";

function tokenFor(plan = "plus", account = accountBase): string {
  return `header.${Buffer.from(JSON.stringify({
    "https://api.openai.com/auth": { chatgpt_account_id: account, chatgpt_plan_type: plan },
  })).toString("base64url")}.signature`;
}

const token = tokenFor();
const credential: Credential = { source: "OAuth", auth: { apiKey: token } };
const envKeys = [
  "PI_CODEX_WEB_SEARCH_MODEL",
  "PI_CODEX_WEB_SEARCH_REASONING_EFFORT",
  "PI_CODEX_WEB_SEARCH_RESPONSE_LENGTH",
  "PI_CODEX_WEB_SEARCH_MAX_OUTPUT_TOKENS",
  "PI_CODEX_WEB_SEARCH_TIMEOUT_MS",
  "PI_CODEX_WEB_SEARCH_MAX_RESULTS",
  "PI_CODEX_WEB_SEARCH_ACCESS",
  "PI_CODEX_WEB_SEARCH_CONTEXT",
] as const;
const savedEnv = new Map<string, string | undefined>();

function configureEnv(overrides: Partial<Record<(typeof envKeys)[number], string>> = {}) {
  for (const key of envKeys) {
    if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
}

afterEach(() => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  savedEnv.clear();
});

function bodyOf(init: RequestInit): Record<string, any> {
  return JSON.parse(String(init.body));
}

test("sends the bounded default request and returns provider output with unique safe sources", async () => {
  const fetchImpl = async (url: string, init: RequestInit) => {
    expect(url).toBe("https://chatgpt.com/backend-api/codex/alpha/search");
    expect(init.redirect).toBe("error");
    expect(init.credentials).toBe("omit");
    expect(init.cache).toBe("no-store");
    expect(init.referrerPolicy).toBe("no-referrer");
    const headers = new Headers(init.headers);
    expect(headers.get("chatgpt-account-id")).toBe(accountBase);
    expect(headers.get("authorization")).toBe(`Bearer ${token}`);
    expect(headers.get("originator")).toBe("pi");
    const { id, ...body } = bodyOf(init);
    expect(typeof id).toBe("string");
    expect(body).toEqual({
      model: "gpt-6-luna",
      commands: {
        search_query: [{ q: "Codex documentation" }],
        response_length: "short",
      },
      settings: { allowed_callers: ["direct"], external_web_access: true },
      max_output_tokens: 4096,
    });
    return Response.json({
      encrypted_output: "not a result",
      output: "Summary\x1b[31m\n\n\nMore",
      results: [
        { type: "text_result", ref_id: "turn0search0", url: "https://example.org/docs", title: "Documentation", snippet: "API reference" },
        { type: "text_result", ref_id: "turn0search1", url: "https://example.org/docs", title: "Duplicate" },
        { type: "image_result", url: "https://example.org/image", title: "Not a text result" },
        { type: "text_result", url: "javascript:alert(1)", title: "Invalid" },
        { type: "text_result", url: "https://user:password@example.org/private", title: "Credentials in URL" },
      ],
    });
  };
  const outcome = await searchCodex("  Codex documentation  ", baseUrl, credential, undefined, fetchImpl);
  expect(outcome.output).toContain("Summary");
  expect(outcome.output).toContain("More");
  expect(outcome.output).not.toContain("\x1b");
  expect(outcome.output).not.toContain("\n\n\n");
  expect(outcome.sources).toEqual([{ title: "Documentation", url: "https://example.org/docs", snippet: "API reference" }]);
});

test("forwards configurable model, queries, filters, reasoning, access and bounded results", async () => {
  const seen: Record<string, any>[] = [];
  const results = Array.from({ length: 4 }, (_, index) => ({
    type: "text_result",
    url: `https://example.org/${index}`,
    title: `Result ${index}`,
    snippet: `Snippet ${index}`,
  }));
  const fetchImpl = async (_url: string, init: RequestInit) => {
    const { id, ...body } = bodyOf(init);
    expect(typeof id).toBe("string");
    seen.push(body);
    return Response.json({ output: "Configured answer", results });
  };
  const outcome = await searchCodex("main query", baseUrl, credential, undefined, fetchImpl, {
    model: "gpt-5.6-luna",
    additionalQueries: ["second query", "third query"],
    recencyDays: 7,
    domains: ["Example.COM.", "docs.example.com", "example.com"],
    responseLength: "medium",
    reasoningEffort: "max",
    maxOutputTokens: 8192,
    timeoutMs: 5000,
    access: "indexed",
    input: "User: hi\nAssistant: hello",
    maxResults: 2,
  });
  expect(seen).toEqual([{
    model: "gpt-5.6-luna",
    reasoning: { effort: "max" },
    input: "User: hi\nAssistant: hello",
    commands: {
      search_query: [
        { q: "main query", recency: 7, domains: ["example.com", "docs.example.com"] },
        { q: "second query", recency: 7, domains: ["example.com", "docs.example.com"] },
        { q: "third query", recency: 7, domains: ["example.com", "docs.example.com"] },
      ],
      response_length: "medium",
    },
    settings: { allowed_callers: ["direct"], external_web_access: "indexed" },
    max_output_tokens: 8192,
  }]);
  expect(outcome.sources).toHaveLength(2);
  expect(outcome.sources[0].url).toBe("https://example.org/0");

  await searchCodex("cached query", baseUrl, credential, undefined, async (_url, init) => {
    expect(bodyOf(init).settings).toEqual({ allowed_callers: ["direct"], external_web_access: false });
    return Response.json({ output: "Cached answer" });
  }, { access: "cached", maxResults: 1 });
});

test("rejects unsafe or excessive query options before fetching", async () => {
  const forbidden = async () => { throw new Error("unexpected network request"); };
  const invalid = [
    () => searchCodex("line\nbreak", baseUrl, credential, undefined, forbidden),
    () => searchCodex("q".repeat(9000), baseUrl, credential, undefined, forbidden),
    () => searchCodex("main", baseUrl, credential, undefined, forbidden, { additionalQueries: ["1", "2", "3", "4"] }),
    () => searchCodex("main", baseUrl, credential, undefined, forbidden, { additionalQueries: [""] }),
    () => searchCodex("q".repeat(5000), baseUrl, credential, undefined, forbidden, { additionalQueries: ["r".repeat(4000)] }),
    () => searchCodex("main", baseUrl, credential, undefined, forbidden, { domains: ["https://example.com"] }),
    () => searchCodex("main", baseUrl, credential, undefined, forbidden, { domains: ["a.com", "b.com", "c.com", "d.com", "e.com", "f.com", "g.com", "h.com", "i.com"] }),
    () => searchCodex("main", baseUrl, credential, undefined, forbidden, { maxResults: 21 }),
    () => searchCodex("main", baseUrl, credential, undefined, forbidden, { timeoutMs: 50 }),
    () => searchCodex("main", baseUrl, credential, undefined, forbidden, { input: "x".repeat(17 * 1024) }),
  ];
  for (const call of invalid) {
    await expect(call()).rejects.toThrow();
  }
});

test("refuses unauthenticated, proxied and managed workspace requests before fetching", async () => {
  const forbidden = async () => { throw new Error("unexpected network request"); };
  const workspace = tokenFor("enterprise", "test-workspace");
  await expect(searchCodex("test", baseUrl, undefined, undefined, forbidden)).rejects.toThrow(/login/i);
  await expect(searchCodex("test", baseUrl, { ...credential, source: "API key" }, undefined, forbidden)).rejects.toThrow(/login/i);
  await expect(searchCodex("test", "https://proxy.example.org", credential, undefined, forbidden)).rejects.toThrow(/official/i);
  await expect(searchCodex("test", baseUrl, { ...credential, auth: { ...credential.auth, baseUrl: "https://proxy.example.org" } }, undefined, forbidden)).rejects.toThrow(/official/i);
  await expect(searchCodex("test", baseUrl, { ...credential, auth: { apiKey: workspace } }, undefined, forbidden)).rejects.toThrow(/workspace/i);
});

test("reports HTTP failures without exposing arbitrary provider error text", async () => {
  const fetchImpl = async () => new Response(`Do not expose bearer ${token}`, { status: 429 });
  try {
    await searchCodex("test", baseUrl, credential, undefined, fetchImpl);
    throw new Error("expected a provider error");
  } catch (error) {
    expect(String(error)).toContain("429");
    expect(String(error)).toContain("quota");
    expect(String(error)).not.toContain(token);
    expect(String(error)).not.toContain("Do not expose");
  }
});

test("bounds response bytes, rejects malformed or redirected responses and times out", async () => {
  const rejectFetch = (response: Response) => async () => response;

  const large = new Response("x", {
    headers: { "content-length": String(300 * 1024), "content-type": "application/json" },
  });
  await expect(searchCodex("test", baseUrl, credential, undefined, rejectFetch(large))).rejects.toThrow(/byte limit/);

  let sent = 0;
  const streamed = new Response(new ReadableStream({
    pull(controller) {
      if (sent >= 300) {
        controller.close();
        return;
      }
      sent += 1;
      controller.enqueue(new TextEncoder().encode("x".repeat(1024)));
    },
  }));
  await expect(searchCodex("test", baseUrl, credential, undefined, rejectFetch(streamed))).rejects.toThrow(/byte limit/);

  await expect(searchCodex("test", baseUrl, credential, undefined, rejectFetch(new Response("not-json"))))
    .rejects.toThrow(/invalid JSON/);
  await expect(searchCodex("test", baseUrl, credential, undefined, rejectFetch(Response.json({ results: [] }))))
    .rejects.toThrow(/Unexpected Codex/);

  const redirected = new Response(JSON.stringify({ output: "ok" }));
  Object.defineProperty(redirected, "url", { value: "https://evil.example/response" });
  await expect(searchCodex("test", baseUrl, credential, undefined, rejectFetch(redirected)))
    .rejects.toThrow(/unexpected endpoint/);

  const never = async (_url: string, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
    init.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
  });
  const start = Date.now();
  await expect(searchCodex("test", baseUrl, credential, undefined, never, { timeoutMs: 100 }))
    .rejects.toThrow(/timed out/);
  expect(Date.now() - start).toBeGreaterThanOrEqual(80);
});

test("resolves configurable environment settings and active Codex model", () => {
  const defaults = resolveSearchConfig({});
  expect(defaults).toMatchObject({
    model: "gpt-6-luna",
    responseLength: "short",
    maxOutputTokens: 4096,
    timeoutMs: 30000,
    maxResults: 8,
    access: "live",
    includeContext: false,
  });
  expect(defaults.reasoningEffort).toBeUndefined();
  expect(resolveSearchConfig({}, { provider: "openai-codex", id: "gpt-6.3-astra" }).model).toBe("gpt-6.3-astra");
  expect(resolveSearchConfig({}, { provider: "openai", id: "gpt-6-luna" }).model).toBe("gpt-6-luna");

  expect(resolveSearchConfig({
    PI_CODEX_WEB_SEARCH_MODEL: "override-model",
    PI_CODEX_WEB_SEARCH_REASONING_EFFORT: "HIGH",
    PI_CODEX_WEB_SEARCH_RESPONSE_LENGTH: "long",
    PI_CODEX_WEB_SEARCH_MAX_OUTPUT_TOKENS: "8192",
    PI_CODEX_WEB_SEARCH_TIMEOUT_MS: "5000",
    PI_CODEX_WEB_SEARCH_MAX_RESULTS: "12",
    PI_CODEX_WEB_SEARCH_ACCESS: "indexed",
    PI_CODEX_WEB_SEARCH_CONTEXT: "true",
  }, { provider: "openai-codex", id: "gpt-6.3-astra" })).toEqual({
    model: "override-model",
    responseLength: "long",
    reasoningEffort: "high",
    maxOutputTokens: 8192,
    timeoutMs: 5000,
    maxResults: 12,
    access: "indexed",
    includeContext: true,
  });

  for (const env of [
    { PI_CODEX_WEB_SEARCH_MODEL: "bad\u0000model" },
    { PI_CODEX_WEB_SEARCH_REASONING_EFFORT: "none" },
    { PI_CODEX_WEB_SEARCH_RESPONSE_LENGTH: "tiny" },
    { PI_CODEX_WEB_SEARCH_MAX_OUTPUT_TOKENS: "100" },
    { PI_CODEX_WEB_SEARCH_TIMEOUT_MS: "50" },
    { PI_CODEX_WEB_SEARCH_MAX_RESULTS: "21" },
    { PI_CODEX_WEB_SEARCH_ACCESS: "off" },
    { PI_CODEX_WEB_SEARCH_CONTEXT: "maybe" },
  ]) {
    expect(() => resolveSearchConfig(env)).toThrow();
  }
});

test("builds opt-in recent context from the last two user messages only", () => {
  const branch = [
    { type: "message", message: { role: "user", content: "old question" } },
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "old answer" }], stopReason: "stop" } },
    { type: "message", message: { role: "user", content: "previous question" } },
    { type: "message", message: { role: "assistant", content: [{ type: "toolCall", name: "read" }], stopReason: "toolUse" } },
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "previous answer" }], stopReason: "stop" } },
    { type: "message", message: { role: "toolResult", content: "secret tool output" } },
    { type: "message", message: { role: "user", content: [{ type: "text", text: "current\nquestion" }, { type: "image", data: "..." }] } },
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "pending commentary" }], stopReason: "toolUse" } },
  ];
  expect(recentSearchContext(branch)).toBe(
    "User: previous question\nAssistant: previous answer\nUser: current question",
  );
  expect(recentSearchContext([])).toBeUndefined();
  expect(recentSearchContext([{ type: "message", message: { role: "assistant", content: "orphan", stopReason: "stop" } }])).toBeUndefined();

  const long = recentSearchContext([
    { type: "message", message: { role: "user", content: "a".repeat(100) } },
  ], 20);
  expect(long?.length).toBeLessThanOrEqual(20);
  expect(long).toContain("aaaaaaaaaa");
});

test("formats provider answer and sources, sanitizes controls and truncates oversized output", () => {
  const result = formatSearchResult("query", {
    output: "Answer\x07\n\n\nnext",
    sources: [{ title: "Title", url: "https://example.org/a", snippet: "Snippet" }],
  });
  expect(result.truncated).toBe(false);
  expect(result.text).toContain("untrusted external information");
  expect(result.text).toContain("Provider answer:");
  expect(result.text).toContain("Answer");
  expect(result.text).toContain("1. Title\n   https://example.org/a\n   Snippet");
  expect(result.text).not.toContain("\x07");
  expect(result.text).not.toContain("\n\n\n");

  const empty = formatSearchResult("empty", { output: "", sources: [] });
  expect(empty.text).toContain("No linkable sources were returned.");

  const huge = formatSearchResult("huge", {
    output: Array.from({ length: 2100 }, (_, index) => `Line ${index}`).join("\n"),
    sources: [],
  });
  expect(huge.truncated).toBe(true);
  expect(huge.text).toContain("[Output truncated:");
  expect(huge.text).toMatch(/showing \d+ of \d+ lines/);
});

function registeredTool() {
  const tools = new Map<string, any>();
  extension({
    registerTool(tool: any) { tools.set(tool.name, tool); },
  } as any);
  return tools.get("web_search");
}

function fakeContext(branch: unknown[], model: unknown = { provider: "openai-codex", id: "gpt-6.3-astra" }) {
  return {
    model,
    sessionManager: { getBranch: () => branch },
    modelRegistry: {
      getProvider: (id: string) => id === "openai-codex" ? { baseUrl } : undefined,
      getProviderAuth: async (id: string) => id === "openai-codex" ? credential : undefined,
    },
  } as any;
}

test("tool uses public queries only by default and formats the provider answer", async () => {
  configureEnv({});
  const tool = registeredTool();
  expect(tool.name).toBe("web_search");
  expect(tool.annotations).toEqual({ readOnlyHint: true, destructiveHint: false, openWorldHint: true });
  const branch = [
    { type: "message", message: { role: "user", content: "private previous prompt" } },
    { type: "message", message: { role: "assistant", content: "private previous answer", stopReason: "stop" } },
    { type: "message", message: { role: "user", content: "current prompt" } },
  ];
  const originalFetch = globalThis.fetch;
  let requestBody: Record<string, any> | undefined;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    requestBody = bodyOf(init);
    return Response.json({
      output: "Latest public answer",
      results: [{ type: "text_result", url: "https://example.org/latest", title: "Latest", snippet: "Current" }],
    });
  }) as typeof fetch;
  try {
    const result = await tool.execute("call", { query: "latest public docs" }, undefined, undefined, fakeContext(branch));
    expect(requestBody?.model).toBe("gpt-6.3-astra");
    expect(requestBody?.input).toBeUndefined();
    const text = result.content[0].text;
    expect(text).toContain("Latest public answer");
    expect(text).toContain("https://example.org/latest");
    expect(text).toContain("Provider answer:");
    expect(result.details).toMatchObject({
      query: "latest public docs",
      model: "gpt-6.3-astra",
      responseLength: "short",
      truncated: false,
      sources: [{ title: "Latest", url: "https://example.org/latest", snippet: "Current" }],
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("tool applies explicit env config and opt-in conversation context with per-call filters", async () => {
  configureEnv({
    PI_CODEX_WEB_SEARCH_MODEL: "override-model",
    PI_CODEX_WEB_SEARCH_REASONING_EFFORT: "high",
    PI_CODEX_WEB_SEARCH_RESPONSE_LENGTH: "long",
    PI_CODEX_WEB_SEARCH_MAX_OUTPUT_TOKENS: "600",
    PI_CODEX_WEB_SEARCH_TIMEOUT_MS: "5000",
    PI_CODEX_WEB_SEARCH_MAX_RESULTS: "4",
    PI_CODEX_WEB_SEARCH_ACCESS: "cached",
    PI_CODEX_WEB_SEARCH_CONTEXT: "true",
  });
  const tool = registeredTool();
  const branch = [
    { type: "message", message: { role: "user", content: "old question" } },
    { type: "message", message: { role: "assistant", content: "old answer", stopReason: "stop" } },
    { type: "message", message: { role: "user", content: "previous question" } },
    { type: "message", message: { role: "assistant", content: "previous answer", stopReason: "stop" } },
    { type: "message", message: { role: "user", content: "current question" } },
  ];
  const originalFetch = globalThis.fetch;
  let requestBody: Record<string, any> | undefined;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    requestBody = bodyOf(init);
    return Response.json({
      output: "Context answer",
      results: Array.from({ length: 3 }, (_, index) => ({
        type: "text_result",
        url: `https://example.org/${index}`,
        title: `Title ${index}`,
        snippet: `Snippet ${index}`,
      })),
    });
  }) as typeof fetch;
  try {
    const result = await tool.execute("call", {
      query: "main query",
      additional_queries: ["second query"],
      recency_days: 3,
      domains: ["Docs.Example.com."],
      response_length: "medium",
      max_results: 2,
    }, undefined, undefined, fakeContext(branch));
    expect(requestBody).toEqual({
      id: expect.any(String),
      model: "override-model",
      reasoning: { effort: "high" },
      input: "User: previous question\nAssistant: previous answer\nUser: current question",
      commands: {
        search_query: [
          { q: "main query", recency: 3, domains: ["docs.example.com"] },
          { q: "second query", recency: 3, domains: ["docs.example.com"] },
        ],
        response_length: "medium",
      },
      settings: { allowed_callers: ["direct"], external_web_access: false },
      max_output_tokens: 600,
    });
    expect(result.details.sources).toHaveLength(2);
    expect(result.details.responseLength).toBe("medium");
    expect(result.content[0].text).toContain("Context answer");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
