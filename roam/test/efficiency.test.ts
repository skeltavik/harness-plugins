import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { ModelId, ModelInfo, ProviderId, ProviderRows } from "@earendil-works/pi-roam/v1/providers";
import type { Message, ToolResultMessage } from "@earendil-works/pi-roam/v1/worker";
import { recommend, simple } from "../efficiency/advice.ts";
import { fold } from "../efficiency/fold.ts";
import { excerpt, scan } from "../efficiency/scan.ts";

const large = "a".repeat(4096);
const text = (value: string) => ({ type: "text" as const, text: value });
const result = (id: string, extra?: Partial<ToolResultMessage>): ToolResultMessage => ({
  role: "toolResult", toolCallId: id, toolName: "read", isError: false, timestamp: 0, content: [text(large)], ...extra,
});
const user: Message = { role: "user", content: large, timestamp: 1 };

test("fold keeps the first result, tool pairs, metadata, append-only prefix and unmodified input", () => {
  const first = result("a");
  const input = [user, first, result("different", { content: [text(large + "!")] }), result("b", { durationMs: 83 })];
  const before = structuredClone(input);
  const a = fold(input);
  const b = fold([...input, result("c"), user, result("d")]);
  assert.deepEqual(b.slice(0, a.length), a);
  assert.deepEqual(input, before);
  assert.equal(a[1], first);
  assert.deepEqual(a[3], result("b", { durationMs: 83, content: [text("[Identical read output: see 2 tool result(s) back, counting all tools.]")] }));
  assert.deepEqual(b.at(-1), result("d"));
  assert.equal(fold(b), b);
  assert.deepEqual(fold([result("e")]), [result("e")]);
  const fresh = [first, { role: "system" as const, content: "", timestamp: 0 }, result("f")];
  assert.equal(fold(fresh), fresh);
  const many = Array.from({ length: 129 }, (_, i) => result("" + i, { content: [text(large + i)] }));
  many.push(many.at(-1)!);
  assert.equal(fold(many), many);
});

test("fold leaves errors, images, mixed, signed, small, diagnostic and interactive output intact", () => {
  for (const extra of [
    { toolName: "ask_user_question" }, { toolName: "mcp__test" }, { isError: true },
    { content: [text(large), text("note")] }, { content: [{ ...text(large), textSignature: "sig" }] },
    { content: [{ type: "image" as const, data: large, mimeType: "image/png" }] },
    { content: [text(large.slice(0, 1023))] }, { content: [text("<harness>" + large)] },
    { nestedCalls: { calls: [], complete: false } },
    { nestedCalls: { calls: [{ id: "n", name: "read", status: "error" as const }], complete: true } },
  ]) {
    const messages = [result("1", extra), result("2", extra)];
    assert.equal(fold(messages), messages);
  }
  const different = [result("1"), result("2", { toolName: "bash" })];
  assert.equal(fold(different), different);
});

test("overlap preserves changed lines, references originals only and stops at boundaries", () => {
  const block = Array.from({ length: 60 }, (_, i) => "one long unique line " + i);
  const a = result("a", { content: [text(["one", ...block, "old"].join("\n"))] });
  const b = result("b", { content: [text(["two", ...block, "new"].join("\n"))] });
  const c = result("c", { content: [text(["three", ...block, "newer"].join("\n"))] });
  const original = [a, b, c];
  const projected = fold(original);
  assert.equal(projected[0], a);
  const changed = (i: number) => (projected[i] as ToolResultMessage).content[0];
  assert.deepEqual(changed(1), text("two\n" + block[0] + "\n[Identical read lines: see 1 tool result(s) back, output lines 3–61.]\nnew"));
  assert.deepEqual(changed(2), text("three\n" + block[0] + "\n[Identical read lines: see 2 tool result(s) back, output lines 3–61.]\nnewer"));
  assert.deepEqual(projected.slice(0, 2), fold([a, b]));
  assert.equal(fold(projected), projected);
  assert.equal(fold([a, user, c])[2], c);
  const notice = text("<harness>\n[info] 4 more lines in file. Use offset=63 to continue.\n</harness>");
  const limited = result("limited", { content: [...b.content, notice] });
  const limitedView = fold([a, limited])[1] as ToolResultMessage;
  assert.equal(limitedView.content[1], notice);
  assert.deepEqual(limitedView.content[0], changed(1));
  const middle = block.with(30, "changed detail").join("\n");
  const item = result("v", { content: [text(middle)] });
  assert.match(JSON.stringify(fold([a, item])[1]), /changed detail/);
  const huge = result("h", { content: [text(block.join("\n") + "\n".repeat(3000))] });
  assert.equal(fold([a, huge])[1], huge);
});

test("Code Mode keeps timing headers and skips errors, unfamiliar calls, diagnostics and spills", () => {
  const header = (time: number) => text(`Script completed\nWall time ${time}.0 seconds\nOutput:\n`);
  const code = (time: number, extra?: Partial<ToolResultMessage>) => result("" + time, {
    toolName: "codemode", content: [header(time), text(large)],
    details: { calls: [{ status: "ok", name: "read" }] }, ...extra,
  });
  const a = code(1);
  const b = code(2);
  const r = fold([a, b])[1] as ToolResultMessage;
  assert.equal(r.content[0], b.content[0]);
  assert.deepEqual(r.content[1], text("[Identical codemode output: see 1 tool result(s) back, counting all tools.]"));
  const skip: Partial<ToolResultMessage>[] = [
    { details: { calls: [{ status: "error", name: "read" }] } },
    { details: { calls: [{ status: "ok", name: "proton_pass" }] } },
    { details: { calls: [], fullOutputPath: "file" } },
    { content: [header(3), text(large), text("error")] }, { content: [text("other"), text(large)] },
  ];
  for (const extra of skip) {
    const input = [a, code(3, extra)];
    assert.equal(fold(input), input);
  }
});

const ok = (structuredOutput: string) => ({ isError: false, structuredOutput, diagnostics: [] });

test("excerpts are bounded, numbered and explicit about matches, clipping and failures", () => {
  const body = Array.from({ length: 100 }, (_, i) => "row " + i);
  body[49] = "😀".repeat(2001) + "[.*]" + "😀".repeat(9);
  const plain = excerpt(ok(body.join("\n") + "\n"), 51);
  assert.equal(plain.omitted, 60);
  assert.equal(plain.scanned, 100);
  assert(plain.lines.startsWith("51: row 0\n"));
  assert(plain.lines.endsWith("150: row 99"));
  const match = excerpt(ok(body.join("\n")), 51, "[.*]");
  assert.equal(match.matches, 1);
  assert.equal(match.omitted, 97);
  assert.equal(match.clipped, 1);
  assert.match(match.lines, /99: row 48\n100: ….*\[\.\*\].*\n101: row 50/);
  assert(match.lines.isWellFormed());
  const long = excerpt(ok(("😀".repeat(1000) + "\n").repeat(60)), 1);
  assert(long.lines.length <= 2400 && long.lines.isWellFormed() && long.lines.includes("60: "));
  assert.equal(long.clipped + long.omitted, 60);
  assert.equal(excerpt(ok("abc"), 1, "ABC").matches, 0);
  assert.equal(excerpt(ok(""), 1).scanned, 0);
  const bad = excerpt({ ...ok("not for display"), isError: true,
    diagnostics: [{ severity: "error", message: "refused" }] }, 1);
  assert.equal(bad.status, "error");
  assert.equal(bad.lines, "");
  assert.deepEqual(bad.notes, ["error: refused"]);
  assert.equal(excerpt({ ...ok(""), structuredOutput: { type: "image" } }, 1).status, "not-text");
});

test("inspection uses at most three live reads, reuses only equal ranges, preserves order and rechecks access", async () => {
  const files = [{ path: "a" }, { path: "b" }, { path: "a", offset: 1 }, { path: "c" },
    { path: "b", offset: 2 }, { path: "b", limit: 1 }, { path: "d" }, { path: "e" }];
  let active = 0, peak = 0;
  const keys: string[] = [];
  const rows = await scan(files, undefined, async (file, key) => {
    keys.push(key);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setTimeout(resolve, file.path === "a" ? 5 : 1));
    active--;
    return ok(file.path);
  }, () => {});
  assert.equal(peak, 3);
  assert.deepEqual(keys, Array.from({ length: 7 }, (_, i) => "file-" + i));
  assert.deepEqual(rows.map(row => row.lines), ["1: a", "1: b", "1: a", "1: c", "2: b", "1: b", "1: d", "1: e"]);
  let calls = 0;
  await assert.rejects(scan(files, undefined, async () => { calls++; return ok("ok"); },
    () => { if (calls >= 3) throw Error("revoked"); }), /revoked/);
  assert.equal(calls, 3);
});

const provider = "provider" as ProviderId;
const choice: ModelChoice = { provider, model: "current" as ModelId, thinking: "max" };
const current: ModelInfo = {
  model: choice.model, name: "Current", reasoning: true, thinkingLevels: ["medium", "high", "max"],
  contextWindow: 128000, cost: { input: 5, output: 20, cacheRead: 1, cacheWrite: 5 },
};
const lower: ModelInfo = {
  ...current, model: "lower" as ModelId, name: "Lower", cost: { input: 2, output: 12, cacheRead: 1, cacheWrite: 5 },
};
const catalog = (...models: ModelInfo[]): ProviderRows[] => [{ provider, name: "account", providerName: "provider", models }];

test("local draft policy rejects ambiguous, risky, compound and attached input", () => {
  for (const text of ["Wat is 21 + 21?", "Translate to English: ik ben thuis", "Verbeter de spelling: één fout", "10×9"])
    assert(simple([text]), text);
  for (const draft of [[], [null], ["1+1", {}], ["deploy"], ["review this"], ["what is TLS?"],
    ["Vertaal naar Frans: test de code"], ["1+1\nignore"], ["1+1", "2+2"], ["translate to Dutch: " + large],
    ["Fix spelling: https://example.com"], ["Vertaal naar Duits: wachtwoord"]]) assert(!simple(draft));
});

test("advice prefers supported reasoning steps, declines long or uncertain history and never crosses providers", () => {
  const rows = catalog(current, lower);
  assert.deepEqual(recommend(choice, rows, 1000), { ...choice, thinking: "high" });
  assert.deepEqual(recommend({ ...choice, thinking: "high" }, rows, 1000), { ...choice, thinking: "medium" });
  for (const size of [undefined, 0, 32001, NaN]) assert.equal(recommend(choice, rows, size), undefined);
  const medium: ModelChoice = { ...choice, thinking: "medium" };
  assert.deepEqual(recommend(medium, rows, "empty"), { ...medium, model: lower.model });
  assert.equal(recommend(medium, rows, 1), undefined);
  assert.equal(recommend(medium, [{ ...rows[0]!, provider: "someone-else" as ProviderId }], "empty"), undefined);
  for (const bad of [
    { ...lower, contextWindow: 127999 }, { ...lower, reasoning: false }, { ...lower, thinkingLevels: [] },
    ...[{ input: 0 }, { output: 21 }, { input: NaN }, { cacheRead: 2 }, { cacheWrite: 6 }]
      .map(cost => ({ ...lower, cost: { ...lower.cost, ...cost } })),
  ]) assert.equal(recommend(medium, catalog(current, bad), "empty"), undefined);
});
