import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { learn } from "../auto-learn/plugin.ts";
import { Prompt, respond } from "../auto-learn/agent.ts";
import { BACKGROUND_CONTEXT as ctx, withTicks, until } from "@earendil-works/pi-roam/v1";
import { builtInPlugin, owner, person, testHarness, TEST_MODEL_PROVIDER, testServer, type TestHarness, within } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { Brain, Turn } from "../auto-learn/contract.ts";
import { catalog } from "./catalog.ts";

async function ask(h: TestHarness, text: string, tools = false) {
  const calls: string[] = [];
  h.respond(Array.from({ length: tools ? 2 : 1 }, (_, index) => context => {
    calls.push(JSON.stringify(context.messages));
    return tools && !index
      ? fauxAssistantMessage([fauxToolCall("goal", { action: "status" })], { stopReason: "toolUse" })
      : fauxAssistantMessage("ok");
  }));
  assert.equal((await h.ask(text, ctx)).status, "done");
  return calls;
}

test("personal recall spans workers, never other people; held changes, retries, pause and restart", async t => {
  const { repo, plugins: paths } = await catalog(t);
  const plugins = [...paths, builtInPlugin("mentions")];
  let server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const sessions: TestHarness[] = [];
  try {
    const principal = await owner(server, ctx);
    const second = await person(server, { name: "Other" }, ctx);
    const one = await testHarness(server, { plugins }, ctx);
    sessions.push(one);
    const two = await testHarness(server, { plugins }, ctx);
    sessions.push(two);
    const remember = "Onthoud: Voor Orion gebruiken we JuniperFmt.";
    const question = "Welke formatter gebruiken we voor Orion?";
    await server.host.root(async scope => {
      const me = withTicks(await scope.get(Brain, {}), "review")!;
      const snapshot = () => me.snapshot.value;
      assert.equal(snapshot().enabled, false);
      await assert.rejects(scope.get(Turn, { session: one.session }));
      await ask(one, remember);
      assert.equal(snapshot().revision, 0);
      assert.equal(await me.change({ action: "enable", revision: 0 }, scope), true);
      assert.equal(await me.change({ action: "pause", revision: 0 }, scope), false);
      assert.match((await ask(one, remember))[0], /recorded a draft/);
      assert.match((await ask(one, "Ik heb liever korte antwoorden."))[0], /use auto_learn add/);
      await until(me.snapshot, s => s.nodes.length === 1, within("captured personal draft", scope));
      const [draft] = snapshot().nodes;
      assert.equal(draft.status, "pending");
      assert.equal(draft.text, "Voor Orion gebruiken we JuniperFmt.");
      assert.doesNotMatch((await ask(two, question))[0], /JuniperFmt/);
      assert.equal(await me.change({ action: "approve", id: draft.id, revision: snapshot().revision }, scope), true);
      const requests = await ask(two, question, true);
      assert.equal(requests.length, 2);
      for (const request of requests) assert.match(request, /<personal-facts>.*JuniperFmt/);
      assert.equal(snapshot().nodes[0].hits, 1);
      assert.doesNotMatch((await ask(two, "Tell me about hummingbirds."))[0], /JuniperFmt/);
      await server.host.root(async other => {
        const mine = withTicks(await other.get(Brain, {}), "review")!;
        assert.equal(mine.snapshot.value.revision, 0);
        assert.equal(await mine.change({ revision: 0, action: "forget", id: draft.id }, other), false);
      }, ctx, { principal: second });
      assert.equal(await me.change({ action: "pause", revision: snapshot().revision }, scope), true);
      assert.doesNotMatch((await ask(two, question))[0], /JuniperFmt/);
      await ask(one, "Remember: The archive is blue.");
      assert.equal(snapshot().nodes.length, 1);
    }, ctx, { principal });
    for (const h of sessions.splice(0)) {
      assert.deepEqual(h.errors, []);
      await h.close(ctx);
    }
    assert.deepEqual(server.errors, []);
    server = await server.restart(ctx);
    await server.host.root(async scope => {
      const me = withTicks(await scope.get(Brain, {}), "review")!;
      const s = me.snapshot.value;
      assert.equal(s.enabled, false);
      assert.equal(s.nodes[0].hits, 1);
      assert.equal(await me.change({ action: "forget", revision: s.revision, id: s.nodes[0].id }, scope), true);
      await until(me.snapshot, next => !next.nodes.length, within("forgotten", scope));
      assert.doesNotMatch(JSON.stringify(me.snapshot.value), /JuniperFmt/);
    }, ctx, { principal });
    assert.deepEqual(server.errors, []);
  } finally {
    for (const h of sessions) await h.close(ctx);
    await server.close(ctx);
  }
});

test("agent access belongs to the requester; refusing, stopping and non-human inputs grant nothing", async t => {
  const { repo, plugins: paths } = await catalog(t);
  const plugins = [...paths, builtInPlugin("mentions")];
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const h = await testHarness(server, { plugins }, ctx);
    try {
      const me = await owner(server, ctx);
      const other = await person(server, { name: "Second" }, ctx);
      const open = await h.harness(ctx);
      const id = (await open.durable.root(ctx)).id;
      const ask = () => fauxAssistantMessage([fauxToolCall("auto_learn", { action: "enable" })], { stopReason: "toolUse" });
      const snapshot = () => open.durable.snapshot(Prompt, id, ctx);
      async function park() {
        h.respond([ask(), ask(), fauxAssistantMessage("Done")]);
        const receipt = await open.submit(undefined, {
          author: { kind: "person", name: me.name, person: me.person }, text: "Enable Auto-Learn.", requestId: crypto.randomUUID(),
        }, ctx);
        for (let i = 0; i < 200; i++) {
          const pending = (await snapshot())?.pending;
          if (pending) return { task: pending.task, receipt };
          await delay(20);
        }
        throw new Error("No consent panel: " + JSON.stringify(h.results()));
      }
      const first = await park();
      await assert.rejects(respond(open, id, other.person, first.task, true, ctx));
      await assert.rejects(respond(open, id, me.person, first.task + 1, true, ctx));
      await respond(open, id, me.person, first.task, false, ctx);
      await assert.rejects(respond(open, id, me.person, first.task, true, ctx));
      await (await open.durable.submission(first.receipt, ctx))!.wait(ctx);
      assert.match(h.results().at(-1)!.text, /denied/);
      await park();
      await (await open.durable.root(ctx)).abort(ctx);
      assert.equal((await snapshot())?.pending, null);
      h.respond([ask(), fauxAssistantMessage("No.")]);
      const pluginSend = await open.submit(undefined, {
        author: { kind: "plugin", name: "Auto-Learn", plugin: learn.name },
        text: "Remember: do not store this.", requestId: crypto.randomUUID(),
      }, ctx);
      await (await open.durable.submission(pluginSend, ctx))!.wait(ctx);
      assert.match(h.results().at(-1)!.text, /human request/);
      await server.host.root(async c => {
        assert.equal(withTicks(await c.get(Brain, {}), "review")!.snapshot.value.revision, 0);
      }, ctx, { principal: me });
    } finally { await h.close(ctx); }
  } finally { await server.close(ctx); }
});
