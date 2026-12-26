import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { learn } from "../auto-learn/plugin.ts";
import { Prompt, respond } from "../auto-learn/agent.ts";
import { BACKGROUND_CONTEXT as ctx, withTicks, until } from "@earendil-works/pi-roam/v1";
import { builtInPlugin, owner, person, testHarness, TEST_MODEL_PROVIDER, testServer, type TestHarness, within } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { sessionOf } from "@earendil-works/pi-roam/v1";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionControl, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { ids, testModelProvider } from "@earendil-works/pi-roam/v1/testing";
import { Jobs } from "../async-workloads/contract.ts";
import { Brain, Reflection, Turn } from "../auto-learn/contract.ts";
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

test("Dreaming reviews only eligible completed turns without another chat request", async t => {
  const { repo } = await catalog(t);
  // Accelerate only the quiet interval in this disposable host.
  const path = join(repo, "roam/auto-learn/dream.ts");
  await writeFile(path, (await readFile(path, "utf8")).replace("IDLE = 5 * 60_000", "IDLE = 1200"));
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const principal = await owner(server, ctx);
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    const provider = await testModelProvider(server, {
      workspace: pi, by: principal, script: ["[0,1]", "OK"],
    }, ctx);
    await server.host.root(async c => {
      const by = { kind: "person", person: principal.person } as const;
      const { workspace } = await makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
        workspace: pi, name: "Sleeping", by,
        input: { model: { provider, model: ids.model("faux-1"), thinking: "off" }, location: null },
      }, c);
      const session = sessionOf(workspace);
      const agent = await c.get(SessionControl, { session });
      let count = 0;
      const send = async (text: string) => {
        await agent.send({ author: { ...by, name: principal.name }, text, requestId: "test" + ++count }, c);
        for (let i = 0; i < 250; i++) {
          const result = await agent.answer({ entries: 24 }, c);
          if (result.answers.length >= count && result.state === "idle") return;
          await delay(20);
        }
        throw new Error("No answer to turn " + count);
      };
      const other = await person(server, { name: "Other" }, ctx);
      await server.host.root(async scope => {
        const me = withTicks(await scope.get(Brain, {}), "review")!;
        await assert.rejects(scope.get(Reflection, { session }));
        const revision = () => me.snapshot.value.revision;
        const dream = (action: "dream_on" | "dream_off" | "dream_now") => me.dream({ action, revision: revision() }, scope);
        assert.equal(await dream("dream_on"), false);
        assert.ok(await me.change({ action: "enable", revision: 0 }, scope));
        await send("I prefer not to discuss pineapples.");
        assert.equal(me.dreaming.value.on, false);
        assert.ok(await dream("dream_on"));
        await send("Mijn wachtwoord is verborgen in Orion.");
        await send("Welke voorkeur heb ik voor Orion?");
        const text = "Ik heb liever korte antwoorden.";
        await send(text);
        await until(me.dreaming, d => d.queued === 1, within("first queued turn", scope));
        await send(text);
        await until(me.dreaming, d => d.runs === 1, within("automatic background review", scope));
        assert.equal(me.dreaming.value.outcome, "model", JSON.stringify(me.dreaming.value));
        assert.equal((await agent.answer({ entries: 24 }, c)).answers.length, 5);
        const jobs = await scope.get(Jobs, { session });
        const feed = withTicks(jobs, "read")!;
        await until(feed.items, items => items.some(item => item.kind === "plugin" && item.status === "done"), within("Jobs entry", scope));
        const reflection = feed.items.value.find(item => item.kind === "plugin")!;
        assert.equal(reflection.label, "Dreaming");
        assert.equal(await withTicks(jobs, "send")!.output(reflection.id, scope), "");
        assert.equal(me.dreaming.value.notes[0].support, 2);
        assert.equal(me.snapshot.value.nodes.length, 1);
        assert.equal(me.snapshot.value.nodes[0].status, "approved");
        await server.host.root(async c => {
          const second = withTicks(await c.get(Brain, {}), "review")!;
          assert.equal(second.dreaming.value.on, false);
          assert.equal(second.dreaming.value.runs, 0);
          assert.equal(second.snapshot.value.nodes.length, 0);
        }, ctx, { principal: other });
        await send("Voortaan gebruiken we Bun voor Atlas.");
        await until(me.dreaming, d => !!d.queued, within("second queued turn", scope));
        assert.ok(await dream("dream_now"));
        await until(me.dreaming, d => d.runs === 2, within("local review during cooldown", scope));
        assert.equal(me.dreaming.value.outcome, "local");
        assert.equal(me.snapshot.value.nodes.length, 2);
        assert.equal(me.snapshot.value.nodes[1].status, "pending");
        await send(text);
        await until(me.dreaming, d => !!d.queued, within("forget fence", scope));
        assert.ok(await me.change({ action: "forget", id: me.snapshot.value.nodes[0].id, revision: revision() }, scope));
        assert.equal(me.dreaming.value.queued, 0);
        assert.equal(me.dreaming.value.notes.length, 1);
        assert.ok(await me.change({ action: "pause", revision: revision() }, scope));
        assert.equal(me.dreaming.value.on, false);
        assert.equal(await dream("dream_now"), false);
      }, ctx, { principal });
      assert.deepEqual(server.errors, []);
    }, ctx);
  } finally { await server.close(ctx); }
});

test("Dreaming restores queued references on restart, without replaying previous model calls", async t => {
  const { repo } = await catalog(t);
  let server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const principal = await owner(server, ctx);
    const pi = await server.host.root(async c => (await c.get(Things, {})).pi({}, c), ctx);
    const provider = await testModelProvider(server, { workspace: pi, by: principal, script: ["OK"] }, ctx);
    await server.host.root(async c => {
      const me = withTicks(await c.get(Brain, {}), "review")!;
      assert.ok(await me.change({ action: "enable", revision: 0 }, c));
      assert.ok(await me.dream({ action: "dream_on", revision: 1 }, c));
    }, ctx, { principal });
    await server.host.root(async c => {
      const by = { kind: "person", person: principal.person } as const;
      const { workspace } = await makeWorkspace(await c.get(Things, {}), SessionWorkspace, {
        workspace: pi, name: "Restart", by,
        input: { model: { provider, model: ids.model("faux-1"), thinking: "off" }, location: null },
      }, c);
      const agent = await c.get(SessionControl, { session: sessionOf(workspace) });
      await agent.send({ author: { ...by, name: principal.name }, text: "I prefer succinct explanations.", requestId: "draft" }, c);
    }, ctx);
    await server.host.root(async c => {
      const me = withTicks(await c.get(Brain, {}), "review")!;
      await until(me.dreaming, d => d.queued === 1, within("queued before restart", c));
      assert.equal(me.snapshot.value.nodes.length, 0);
    }, ctx, { principal });
    server = await server.restart(ctx);
    await server.host.root(async c => {
      const me = withTicks(await c.get(Brain, {}), "review")!;
      assert.equal(me.dreaming.value.queued, 1);
      assert.equal(me.dreaming.value.calls, 0);
      assert.ok(await me.dream({ action: "dream_now", revision: me.snapshot.value.revision }, c));
      await until(me.dreaming, d => d.runs === 1, within("restored review", c));
      assert.equal(me.dreaming.value.outcome, "local");
      assert.equal(me.snapshot.value.nodes[0].text, "I prefer succinct explanations.");
      assert.equal(me.dreaming.value.queued, 0);
    }, ctx, { principal });
    assert.deepEqual(server.errors, []);
  } finally { await server.close(ctx); }
});
