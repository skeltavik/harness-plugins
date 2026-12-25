import { test } from "node:test";
import assert from "node:assert/strict";
import { mcpSummary } from "../nerd-footer/mcp.ts";
import { parseUsage } from "../nerd-footer/usage.ts";
import { readOffer, selectOffer, redeem } from "../nerd-footer/reset.ts";
import {
  allowedRequest,
  creditsURL,
  usageURL,
} from "../nerd-footer/endpoints.ts";
import { openCodeGoKeyFromModelsFile } from "../nerd-footer/models-file.ts";

test("an unmodified models.json OpenCode Go entry can supply its literal key", () => {
  assert.equal(
    openCodeGoKeyFromModelsFile(
      `{
        // the official provider only
        "providers": {
          "opencode-go": { "apiKey": "sk-opencode-fixture" },
        },
      }`,
    ),
    "sk-opencode-fixture",
  );
  for (const text of [
    `{ "providers": { "opencode-go": { "apiKey": "key", "baseUrl": "https://example.com" } } }`,
    `{ "providers": { "opencode-go": { "apiKey": "key", "headers": {} } } }`,
    `{ "providers": { "opencode-go": { "apiKey": "key", "models": [] } } }`,
    `{ "providers": { "opencode-go": { "apiKey": "$OPENCODE_KEY" } } }`,
    `{ "providers": { "opencode-go": { "apiKey": "!print-key" } } }`,
    `{ "providers": { "opencode-go": { "apiKey": "key with space" } } }`,
    `{ "providers": { "opencode-go": { "apiKey": "" } } }`,
    `{ "providers": { "other": { "apiKey": "key" } } }`,
    `{ "providers": { "opencode-go": { "apiKey": 1 } } }`,
    `{ "providers": { "opencode-go": { "apiKey": "key" } }`,
  ])
    assert.equal(openCodeGoKeyFromModelsFile(text), undefined);
});

test("only built-in accounts with the expected sign-in can check limits", () => {
  assert.equal(usageURL("other.provider", "openai-codex", "oauth"), undefined);
  assert.equal(usageURL("pi.providers.openai", "openai", "oauth"), undefined);
  assert.equal(
    usageURL("pi.providers.openai-codex", "openai-codex", "api_key"),
    undefined,
  );
  assert.equal(
    usageURL("pi.providers.opencode-go", "opencode-go", "oauth"),
    undefined,
  );
});

test("requests stay on the selected provider and only reset consumption can POST", () => {
  const codex = usageURL("pi.providers.openai-codex", "openai-codex", "oauth");
  const go = usageURL("pi.providers.opencode-go", "opencode-go", "api_key");
  assert.equal(codex, "https://chatgpt.com/backend-api/wham/usage");
  assert.equal(go, "https://opencode.ai/zen/go/v1/usage");
  assert.equal(
    creditsURL,
    "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits",
  );
  const consume = creditsURL + "/consume";
  for (const url of [codex, go]) {
    assert.ok(allowedRequest(url, url));
    assert.ok(!allowedRequest(url, url, "{}"));
    assert.ok(!allowedRequest(url, "https://example.org/usage"));
    assert.ok(!allowedRequest(url, creditsURL, "{}"));
    assert.ok(!allowedRequest(url, consume));
  }
  assert.ok(!allowedRequest(codex, go));
  assert.ok(!allowedRequest(go, codex));
  assert.ok(!allowedRequest(go, creditsURL));
  assert.ok(!allowedRequest(go, consume, "{}"));
  assert.ok(allowedRequest(codex, creditsURL));
  assert.ok(allowedRequest(codex, consume, "{}"));
});

const item = {
  id: "one",
  status: "available",
  reset_type: "codex_rate_limits",
  expires_at: null,
};
const available = { available_count: 1, credits: [item] };
const usage = { rate_limit_reset_credits: { available_count: 1 } };
test("no details call without a reported saved reset; no fallback to paid credits", async () => {
  let requests = 0;
  for (const value of [undefined, 0, -1, "1", 2.2])
    assert.equal(
      await readOffer(
        {
          credits: { balance: 10 },
          rate_limit_reset_credits: { available_count: value },
        },
        async () => {
          requests++;
          return Response.error();
        },
      ),
      undefined,
    );
  assert.equal(requests, 0);
  assert.equal(await readOffer(usage, async () => Response.error()), undefined);
});
test("select only an active saved Codex reset, earliest expiry first", () => {
  for (const change of [
    { status: "redeeming" },
    { reset_type: "other" },
    { id: "" },
    { expires_at: "2000-01-01" },
    { expires_at: "invalid" },
  ])
    assert.equal(
      selectOffer({ ...available, credits: [{ ...item, ...change }] }),
      undefined,
    );
  const date = "2026-03-04T00:00:00Z";
  assert.deepEqual(
    selectOffer(
      {
        available_count: 2,
        credits: [
          item,
          { ...item, id: "two", expires_at: date, profile_user_id: "private" },
        ],
      },
      Date.parse(date) - 1,
    ),
    { available: 2, id: "two", expires: Date.parse(date) },
  );
});
test("a changed selection never submits a redemption", async () => {
  let calls = 0;
  assert.equal(
    await redeem(
      async (_, body) => {
        calls++;
        assert.equal(body, undefined);
        return Response.json(available);
      },
      "old",
      "attempt",
    ),
    "changed",
  );
  assert.equal(calls, 1);
});
test("confirmation binds a single credit and attempt; provider outcome is authoritative", async () => {
  for (const [code, outcome] of Object.entries({
    reset: "redeemed",
    already_redeemed: "redeemed",
    nothing_to_reset: "ineligible",
    no_credit: "changed",
    unknown: "uncertain",
  })) {
    const calls: string[] = [];
    const result = await redeem(
      async (url, body) => {
        calls.push(url);
        if (!body) return Response.json(available);
        assert.deepEqual(JSON.parse(body), {
          credit_id: "one",
          redeem_request_id: "attempt",
        });
        return Response.json({ code });
      },
      "one",
      "attempt",
    );
    assert.equal(result, outcome);
    assert.equal(calls.length, 2);
    assert.equal(calls[1], calls[0] + "/consume");
  }
});

test("Codex uses reported windows and absolute or relative reset dates", () => {
  const now = 1800000000000;
  assert.deepEqual(
    parseUsage(
      "openai-codex",
      {
        rate_limit: {
          primary_window: {
            used_percent: 13,
            limit_window_seconds: 18000,
            reset_at: 1800000060,
          },
          secondary_window: {
            used_percent: 100,
            limit_window_seconds: 604800,
            reset_after_seconds: 3600,
          },
        },
      },
      now,
    ),
    [
      { period: "clock", seconds: 18000, left: 87, reset: now + 60000 },
      { period: "week", seconds: 604800, left: 0, reset: now + 3600000 },
    ],
  );
});
test("Go: percent is not a fraction, ignore missing windows", () => {
  assert.deepEqual(
    parseUsage("opencode-go", {
      usage: {
        rolling: { percent: 0.5 },
        weekly: null,
        monthly: { percent: 101 },
      },
    }),
    [
      { period: "clock", seconds: 18000, left: 99.5 },
      { period: "month", left: 0 },
    ],
  );
});
test("Never invent a limit or return a raw provider payload", () => {
  assert.deepEqual(
    parseUsage("openai-codex", {
      rate_limit: { primary_window: { used_percent: "20" } },
    }),
    [],
  );
  assert.deepEqual(
    parseUsage("openai-codex", {
      rate_limit: {
        secondary_window: {
          used_percent: 0,
          limit_window_seconds: 604800,
          extra: 23,
        },
      },
    }),
    [{ period: "week", seconds: 604800, left: 100 }],
  );
  assert.deepEqual(parseUsage("other", null), []);
});

test("MCP lists file names once across locations without claiming a connection", () => {
  const names = ["rea", "cloudflare", "rea", "cloudflare"];
  assert.deepEqual(mcpSummary([], names), {
    files: ["rea", "cloudflare"], count: 2, tone: undefined, trigger: "MCP",
  });
  const server = { name: "cloudflare", status: { kind: "connected" } } as const;
  assert.deepEqual(mcpSummary([server], names), {
    files: ["rea"], count: 2, tone: undefined, trigger: "MCP",
  });
  assert.deepEqual(mcpSummary([server], ["cloudflare"]), {
    files: [], count: 1, tone: "ok", trigger: "1/1",
  });
});

test("MCP keeps distinct managed connections and surfaces failures even with files", () => {
  const connected = { name: "a", status: { kind: "connected" } } as const;
  const login = { name: "a", status: { kind: "signIn" } } as const;
  assert.deepEqual(mcpSummary([connected, login], ["a"]), {
    files: [], count: 2, tone: "warn", trigger: "1/2",
  });
  const failed = { name: "b", status: { kind: "failed" } } as const;
  assert.equal(mcpSummary([login, failed], ["A"]).tone, "low");
  assert.equal(mcpSummary([], []).count, 0);
});
