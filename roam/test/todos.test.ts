import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { testHarness, TEST_MODEL_PROVIDER, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { catalog } from "./catalog.ts";

test("todo survives manual compaction and worker restart, /todos reads a fresh snapshot", async t => {
  const { repo } = await catalog(t);
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const h = await testHarness(server, { plugins: [join(repo, "roam/todos")], settings: "agent thing" }, ctx);
    try {
      const call = async (args: { items?: { text: string; status: string }[] }) => {
        h.respond([reply([fauxToolCall("todo", args)], { stopReason: "toolUse" }), reply("Done.")]);
        assert.equal((await h.ask("Checklist", ctx)).status, "done");
        return h.results().at(-1)!;
      };
      const items = [{ text: "Verify build", status: "in_progress" }];
      assert.deepEqual(JSON.parse((await call({})).text), []);
      assert.deepEqual(JSON.parse((await call({ items })).text), items);
      assert.equal((await call({ items: [{ text: "  ", status: "pending" }] })).isError, true);
      const { durable } = await h.harness(ctx);
      const root = await durable.root(ctx);
      await root.configure({ compaction: { keepRecentTokens: 1 } }, ctx);
      h.respond([reply("A summary without the checklist.")]);
      const task = await root.compact(undefined, ctx);
      const { outcome } = (await durable.waitForTask(task, ctx)).state;
      assert.ok(outcome.status === "completed" && (outcome.result.entryId || outcome.result.submissionId));
      await durable.waitForIdle(ctx);
      assert.ok((await root.entries({}, 100, undefined, ctx)).items.some(e => e.kind === "pi.compaction"));
      await h.restart(ctx);
      let prompt = "";
      h.respond([({ messages }) => {
        prompt = JSON.stringify(messages.at(-1));
        return reply("One task.");
      }]);
      await h.ask("/todos", ctx);
      assert.match(prompt, /Verify build/);
      assert.deepEqual(JSON.parse((await call({})).text), items);
      assert.deepEqual(JSON.parse((await call({ items: [] })).text), []);
      assert.deepEqual(JSON.parse((await call({})).text), []);
      assert.deepEqual(h.errors, []);
    } finally { await h.close(ctx); }
  } finally { await server.close(ctx); }
});
