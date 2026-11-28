import { expect, test } from "bun:test";
import { searchCodex } from "./index.ts";

const baseUrl = "https://chatgpt.com/backend-api";
const token = `header.${Buffer.from(JSON.stringify({
  "https://api.openai.com/auth": { chatgpt_account_id: "test-account", chatgpt_plan_type: "plus" },
})).toString("base64url")}.signature`;
const credential = { source: "OAuth", auth: { apiKey: token } };

test("sends only the search query and returns unique navigable sources", async () => {
  const sources = await searchCodex("  Codex documentation  ", baseUrl, credential, undefined, async (url, init) => {
    expect(url).toBe("https://chatgpt.com/backend-api/codex/alpha/search");
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("chatgpt-account-id")).toBe("test-account");
    const { id, ...body } = JSON.parse(String(init?.body));
    expect(typeof id).toBe("string");
    expect(body).toEqual({
      model: "gpt-6-luna",
      commands: { search_query: [{ q: "Codex documentation" }], response_length: "short" },
      settings: { external_web_access: true },
      max_output_tokens: 2048,
    });
    return Response.json({ encrypted_output: "not a result", output: "provider-formatted output", results: [
      { type: "text_result", ref_id: "turn0search0", url: "https://example.org/docs", title: "Documentation", snippet: "API reference" },
      { type: "text_result", ref_id: "turn0search1", url: "https://example.org/docs", title: "Duplicate" },
      { type: "text_result", url: "javascript:alert(1)", title: "Invalid" },
      { type: "text_result", url: "https://user:password@example.org/private", title: "Credentials in URL" },
    ] });
  });
  expect(sources).toEqual([{ title: "Documentation", url: "https://example.org/docs", snippet: "API reference" }]);
});

test("refuses unauthenticated, proxied and managed workspace requests before fetching", async () => {
  const forbidden = async () => { throw new Error("unexpected network request"); };
  const workspace = Buffer.from(JSON.stringify({
    "https://api.openai.com/auth": { chatgpt_account_id: "test-workspace", chatgpt_plan_type: "enterprise" },
  })).toString("base64url");
  await expect(searchCodex("test", baseUrl, undefined, undefined, forbidden)).rejects.toThrow(/login/i);
  await expect(searchCodex("test", baseUrl, { ...credential, source: "API key" }, undefined, forbidden)).rejects.toThrow(/login/i);
  await expect(searchCodex("test", "https://proxy.example.org", credential, undefined, forbidden)).rejects.toThrow(/official/i);
  await expect(searchCodex("test", baseUrl, { ...credential, auth: { ...credential.auth, baseUrl: "https://proxy.example.org" } }, undefined, forbidden)).rejects.toThrow(/official/i);
  await expect(searchCodex("test", baseUrl, { ...credential, auth: { apiKey: `header.${workspace}.signature` } }, undefined, forbidden)).rejects.toThrow(/workspace/i);
});

test("reports HTTP failures without exposing arbitrary provider error text", async () => {
  const fetchImpl = async () => new Response(`Do not expose bearer ${token}`, { status: 429 });
  try {
    await searchCodex("test", baseUrl, credential, undefined, fetchImpl);
    throw new Error("expected a provider error");
  } catch (error) {
    expect(String(error)).toContain("429");
    expect(String(error)).not.toContain(token);
  }
});
