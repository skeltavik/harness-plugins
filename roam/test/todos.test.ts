import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { testHarness, TEST_MODEL_PROVIDER, testServer } from "@earendil-works/pi-roam/v1/testing";
import { defineDoc, fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { catalog } from "./catalog.ts";

test("agents can use todo directly and via Code Mode across compaction and restart", async t => {
  const { repo } = await catalog(t);
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const h = await testHarness(server, { plugins: [join(repo, "roam/goal")], settings: "agent thing" }, ctx);
    try {
      const call = async (args: { items?: { text: string; status: string }[] }) => {
        h.respond([reply([fauxToolCall("todo", args)], { stopReason: "toolUse" }), reply("Done.")]);
        assert.equal((await h.ask("Checklist", ctx)).status, "done");
        return h.results().at(-1)!;
      };
      const items = [{ text: "Verify build", status: "in_progress" }];
      assert.deepEqual(JSON.parse((await call({})).text), []);
      // Seed both pre-merge storage formats without using either new tool.
      const legacy = defineDoc<{ items: typeof items }>({
        kind: "skeltavik.todos.items", version: 1, scope: "conversation", history: "latest", fork: "initial",
        initial: () => ({ items: [] }), checkpointWhen: () => true,
      });
      const old = (await h.harness(ctx)).durable;
      const main = await old.root(ctx);
      await main.commit(async tx => {
        (await tx.doc(legacy, main.id)).items = items;
        await tx.appendEntry(main.id, { kind: "bram.goal.action", data: {
          command: { kind: "start", objective: "Ship release", budget: 50000 }, at: 1000,
        } });
        await tx.appendEntry(main.id, { kind: "bram.goal.action", data: { command: { kind: "pause" }, at: 2000 } });
      }, ctx);
      await h.restart(ctx);
      assert.deepEqual(JSON.parse((await call({})).text), items);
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
      h.respond([reply([fauxToolCall("codemode", {
        code: 'const items = await tools.todo({}); items[0].status = "completed"; return await tools.todo({ items });',
      })], { stopReason: "toolUse" }), reply("Updated.")]);
      await h.ask("Mark the task complete.", ctx);
      const result = h.results().at(-1)!;
      assert.equal(result.isError, false, result.text);
      assert.match(result.text, /Verify build/);
      items[0]!.status = "completed";
      assert.deepEqual(JSON.parse((await call({})).text), items);
      assert.deepEqual(JSON.parse((await call({ items: [] })).text), []);
      assert.deepEqual(JSON.parse((await call({})).text), []);
      // Neither completing nor clearing the checklist can certify a goal.
      h.respond([reply([fauxToolCall("goal", { action: "status" })], { stopReason: "toolUse" }), reply("Paused.")]);
      assert.equal((await h.ask("Status?", ctx)).status, "done");
      const { meter } = JSON.parse(h.results().at(-1)!.text).goal;
      assert.equal(meter.objective, "Ship release");
      assert.equal(meter.status, "paused");
      assert.equal(meter.budget, 50000);
      assert.deepEqual(h.errors, []);
    } finally { await h.close(ctx); }
  } finally { await server.close(ctx); }
});
