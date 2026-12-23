import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, type Context, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { RequestAuth } from "@earendil-works/pi-roam/v1/providers";
import { searchTool } from "../codex-web-search/worker.ts";

type Tool = ReturnType<typeof searchTool>;
type Api = Parameters<Tool["execute"]>[1];
type Held = ReturnType<Parameters<typeof searchTool>[0]>[number];

function login(plan = "plus", account = "personal"): RequestAuth {
  const claims = { "https://api.openai.com/auth": { chatgpt_account_id: account, chatgpt_plan_type: plan } };
  return { source: "OAuth", auth: { apiKey: `test.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.test` } };
}

function fixture() {
  const use = new Set(["use"]);
  const info = { providerType: "openai-codex", method: "oauth", status: "signedIn" };
  const state = { kind: "live" };
  const authorizations: [unknown, Context][] = [];
  const requests: { url: string; init: RequestInit }[] = [];
  const ref = {
    info: { value: info }, state: { value: state }, granted: use,
    models: { watch: async () => ({
      value: { rows: [{ model: "gpt-6-luna" }, { model: "gpt-6-sol" }] }, stop: async () => {},
    }) },
    authorize: async (args: unknown, ctx: Context) => {
      authorizations.push([args, ctx]);
      return login("plus", `account-${authorizations.length}`);
    },
  };
  const held = { ref, kind: "pi.providers.openai-codex", thing: "codex", granted: new Set(["use"]) };
  const setup = {
    providers: [held], enabled: true, model: { provider: "codex", modelId: "gpt-6-sol" },
    env: { PI_CODEX_WEB_SEARCH_CONTEXT: "true", PI_CODEX_WEB_SEARCH_ACCESS: "cached" } as Record<string, string | undefined>,
    response: () => Response.json({
      output: "A public answer",
      results: [
        { type: "text_result", url: "javascript:alert(1)" },
        { type: "text_result", url: "https://example.com", snippet: "One" },
        { type: "text_result", url: "https://example.org", snippet: "Two" },
      ],
    }),
  };
  const tool = searchTool(() => setup.providers as unknown as Held[], () => setup.enabled, setup.env, async (url, init) => {
    requests.push({ url, init });
    return setup.response();
  });
  // No history or login API is available. The only model metadata needed is the active choice.
  const api = { agent: async () => ({ model: setup.model, instructions: "private" }) } as unknown as Api;
  const run = (ctx = BACKGROUND_CONTEXT) => tool.execute({
    query: "public docs", additional_queries: ["API"], recency_days: 5, domains: ["Example.COM"],
    response_length: "medium", max_results: 1,
  }, api, ctx);
  return { setup, held, ref, info, state, use, authorizations, requests, tool, run };
}

test("direct web_search gets new request auth per call and sends only public parameters", async () => {
  const { setup, held, authorizations, requests, tool, run } = fixture();
  assert.equal(tool.direct, true);
  assert.equal(tool.name, "web_search");
  setup.providers.push({ ...held, thing: "other", ref: { ...held.ref, authorize: async () => {
    throw new Error("unselected login");
  } } });
  const result = await run();
  assert.match(JSON.stringify(result), /untrusted external information/);
  assert.match(JSON.stringify(result), /https:\/\/example.com/);
  assert.doesNotMatch(JSON.stringify(result), /account-|test\.|javascript|example.org|private/);
  assert.deepEqual(result.details, {
    query: "public docs", model: "gpt-6-sol", responseLength: "medium",
    sources: [{ title: "example.com", url: "https://example.com/", snippet: "One" }],
  });
  setup.providers.pop();
  setup.model = { provider: "local", modelId: "private-local" };
  await run();
  assert.equal(authorizations.length, 2);
  assert.equal(requests.length, 2);
  for (const [i, { url, init }] of requests.entries()) {
    assert.deepEqual(authorizations[i][0], {});
    assert.equal(authorizations[i][1], BACKGROUND_CONTEXT);
    assert.equal(url, "https://chatgpt.com/backend-api/codex/alpha/search");
    assert.equal(init.redirect, "error");
    assert.equal(new Headers(init.headers).get("chatgpt-account-id"), `account-${i + 1}`);
    const { id, ...body } = JSON.parse(String(init.body));
    assert.equal(typeof id, "string");
    assert.deepEqual(body, {
      model: i ? "gpt-6-luna" : "gpt-6-sol",
      commands: {
        search_query: ["public docs", "API"].map(q => ({ q, recency: 5, domains: ["example.com"] })),
        response_length: "medium",
      },
      settings: { allowed_callers: ["direct"], external_web_access: false },
      max_output_tokens: 4096,
    });
  }
});

test("no login lookup without a live, unambiguous Codex grant and offered model", async () => {
  const changes: ((f: ReturnType<typeof fixture>) => void)[] = [
    f => { f.setup.enabled = false; },
    f => { f.held.kind = "pi.providers.compatible"; },
    f => { f.info.providerType = "openai"; },
    f => { f.info.method = "api_key"; },
    f => { f.info.status = "signInAgain"; },
    f => { f.use.clear(); },
    f => {
      f.held.granted.clear();
      f.setup.providers.push({ ...f.held, thing: "another", granted: new Set(["use"]) });
    },
    f => { f.state.kind = "loading"; },
    f => { f.setup.env.PI_CODEX_WEB_SEARCH_MODEL = "not-offered"; },
    f => {
      f.setup.model.provider = "local";
      f.setup.providers.push({ ...f.held, thing: "another" });
    },
  ];
  for (const change of changes) {
    const f = fixture();
    change(f);
    await assert.rejects(f.run());
    assert.equal(f.authorizations.length, 0);
    assert.equal(f.requests.length, 0);
  }
});

test("rechecks switch and provider access after authorization; honors Stop", async () => {
  for (const revoke of ["switch", "grant", "provider", "abort"]) {
    const { setup, use, ref, requests, run } = fixture();
    const stop = new AbortController();
    const context = withAbortSignal(stop.signal, BACKGROUND_CONTEXT);
    let authorized = false;
    ref.authorize = async (_args, ctx) => {
      authorized = ctx === context;
      if (revoke === "switch") setup.enabled = false;
      if (revoke === "grant") use.clear();
      if (revoke === "provider") setup.providers = [];
      if (revoke === "abort") stop.abort();
      return login();
    };
    await assert.rejects(run(context));
    assert.equal(authorized, true);
    assert.equal(requests.length, 0);
  }
});

test("rejects proxy, API key, malformed account and workspace credentials without disclosing errors", async () => {
  for (const credential of [
    { ...login(), source: "API key" },
    { ...login(), auth: { ...login().auth, baseUrl: "https://proxy.invalid" } },
    { ...login(), auth: { apiKey: "not-a-token" } },
    login("enterprise"), login("unknown"), login("plus", "bad\nid"),
    undefined,
  ]) {
    const { ref, requests, run } = fixture();
    ref.authorize = async () => {
      if (!credential) throw new Error("private authorization failure");
      return credential;
    };
    await assert.rejects(run(), error => {
      assert.doesNotMatch(String(error), /private authorization failure|test\.|not-a-token|proxy\.invalid/);
      return true;
    });
    assert.equal(requests.length, 0);
  }
});

test("provider errors, malformed replies and unbounded responses never reach the model", async () => {
  const { setup, run } = fixture();
  setup.response = () => new Response("private response", { status: 429 });
  await assert.rejects(run(), error => {
    assert.match(String(error), /429/);
    assert.doesNotMatch(String(error), /private response/);
    return true;
  });
  setup.response = () => Response.json({ output: "invalid", results: {} });
  await assert.rejects(run(), /Unexpected/);
  setup.response = () => Response.json({ output: "x".repeat(256 * 1024) });
  await assert.rejects(run(), /byte limit/);
});
