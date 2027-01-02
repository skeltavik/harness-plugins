import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { todo, ListDoc } from "../goal/todos.ts";
import { todoCardKind } from "../goal/format.ts";
import type { List } from "../goal/contract.ts";

// Exercise the real tool's entry point against a transactional document stub.
// A failed transaction leaves the committed list unchanged.
function fixture() {
  let doc: List = { items: [] };
  let writes = 0;
  const api = {
    conversationId: 1,
    async commit(fn: (tx: unknown) => Promise<void>) {
      const draft = structuredClone(doc);
      await fn({ doc: async (key: unknown, id: number) => {
        assert.equal(key, ListDoc);
        assert.equal(id, 1);
        return draft;
      } });
      doc = draft;
      writes++;
    },
    async snapshot(key: unknown, id: number) {
      assert.equal(key, ListDoc);
      assert.equal(id, 1);
      return structuredClone(doc);
    },
  } as unknown as Parameters<typeof todo.execute>[1];
  return { call: (args: Parameters<typeof todo.execute>[0]) => todo.execute(args, api, ctx), writes: () => writes };
}
const item = (text: string, status: List["items"][number]["status"] = "pending") => ({ text, status });

function outputText(result: Awaited<ReturnType<typeof todo.execute>>) {
  const block = result.output?.[0];
  assert.ok(block?.type === "text");
  return block.text;
}

test("one status batch updates only named tasks and returns a compact receipt plus the full structured list", async () => {
  const { call, writes } = fixture();
  const items = [item("Plan", "completed"), item("Build", "in_progress"), item("Verify"), item("Report")];
  await call({items});
  const updates = [item("Build", "completed"), item("Verify", "in_progress")];
  const result = await call({updates});
  const expected = [items[0], updates[0], updates[1], items[3]];
  assert.deepEqual(result.structuredOutput, expected);
  assert.deepEqual(JSON.parse(outputText(result)), { updated: updates, completed: 2, total: 4 });
  assert.deepEqual((await call({})).structuredOutput, expected);
  assert.equal(writes(), 2);
  // Retried status-only updates are idempotent and preserve order.
  assert.deepEqual((await call({updates})).structuredOutput, expected);
  assert.deepEqual((await call({items: []})).structuredOutput, []);
  assert.deepEqual((await call({})).structuredOutput, []);
});

test("ambiguous, stale and mixed update requests never apply a partial edit", async () => {
  const { call, writes } = fixture();
  const items = [item("Same"), item("Unique"), item("Same", "completed")];
  await call({items});
  const invalid = [
    { updates: [] }, { items: [], updates: [item("Unique", "completed")] },
    { updates: [item("Unique", "completed"), item("Unique", "in_progress")] },
    { updates: [item("Unique", "completed"), item("Same", "in_progress")] },
    { updates: [item("Unique", "completed"), item("Missing", "completed")] },
    { updates: [item(" Unique ", "completed")] },
  ];
  for (const args of invalid) {
    await assert.rejects(() => call(args));
    assert.deepEqual((await call({})).structuredOutput, items);
  }
  assert.equal(writes(), 1);
  // Existing full replacements remain valid even for duplicate names.
  assert.deepEqual((await call({items: [item(" Trim ")]})).structuredOutput, [item("Trim")]);
});

test("an earlier status update preserves unrelated items added before the transaction", async () => {
  const { call } = fixture();
  await call({items: [item("Build", "in_progress"), item("Verify")]});
  const updates = [item("Build", "completed")];
  await call({items: [item("Report"), item("Build", "in_progress"), item("Verify", "in_progress")]});
  assert.deepEqual((await call({updates})).structuredOutput,
    [item("Report"), item("Build", "completed"), item("Verify", "in_progress")]);
});

test("status-only delta scales with changed tasks, not the size of the checklist", async () => {
  const { call } = fixture();
  const items = Array.from({length: 80}, (_, i) => item(`Verify expected artifact ${i} against the isolated fixture`));
  await call({items});
  const updates = [item(items[0].text, "completed"), item(items[1].text, "in_progress")];
  const delta = await call({updates});
  const expected = [...updates, ...items.slice(2)];
  const full = await call({items: expected});
  assert.deepEqual(delta.structuredOutput, full.structuredOutput);
  assert.ok(JSON.stringify({updates}).length < JSON.stringify({items: expected}).length / 10);
  assert.ok(outputText(delta).length < outputText(full).length / 10);
});

// Check the classification the actual transcript callback uses, against
// the same read/update/replace/clear requests sent to the real tool.
test("todo transcript distinguishes reads from status updates and other writes", async () => {
  const { call, writes } = fixture();
  const steps = [
    { args: {}, kind: "read", writes: 0 },
    { args: { items: [item("Build")] }, kind: "edit", writes: 1 },
    { args: { updates: [item("Build", "completed")] }, kind: "edit", writes: 2 },
    { args: {}, kind: "read", writes: 2 },
    { args: { items: [] }, kind: "edit", writes: 3 },
  ] as const;
  for (const step of steps) {
    const args = structuredClone(step.args) as Parameters<typeof todo.execute>[0];
    assert.equal(todoCardKind({ kind: "object", value: args }), step.kind);
    await call(args);
    assert.equal(writes(), step.writes);
  }
  // Incomplete or invalid write attempts should not be disguised as reads.
  assert.equal(todoCardKind({ kind: "object", value: { updates: [] } }), "edit");
  assert.equal(todoCardKind({ kind: "object", value: { items: [], updates: [] } }), "edit");
  assert.equal(todoCardKind({ kind: "cut", text: "{\"updates\":" }), "edit");
});
