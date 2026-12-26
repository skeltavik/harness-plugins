import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { conversationKey, inputDraft, type ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { type Api, type ConversationId, type EntryId, type EntryRecord, fauxAssistantMessage, type HookApi, type Model,
  type Models, type Message } from "@earendil-works/pi-roam/v1/worker";
import { automatic, checked, foreground, prefixEnd, project, summaryItem, threshold, type Route } from "../codex-compact/remote.ts";
import { join } from "node:path";
import { catalog } from "./catalog.ts";
import { builtInPlugin, testServer, testHarness, TEST_MODEL_PROVIDER } from "@earendil-works/pi-roam/v1/testing";
import { CompactionTask, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { CompactEntry, compactPoints, legacy } from "../codex-compact/settings.ts";
import { hooks } from "../codex-compact/worker.ts";
import { summaryStatus } from "../codex-compact/summary.ts";
import { handlers, history } from "../goal/worker.ts";

const model = { id: "codex-test", provider: "account", api: "openai-codex-responses",
  baseUrl: "https://chatgpt.com/backend-api", contextWindow: 100000 } as Model<Api>;
const sent = { ...model, provider: "openai-codex" };
const checkpoint = { type: "compaction", encrypted_content: "test-checkpoint" };
const user = (text: string) => ({ role: "user", content: [{ type: "input_text", text }] });
const header = { role: "developer", content: "system" };
const prefix = [header, user("first"), { role: "assistant", content: "answer" }];
const question = user("new");
const input = [...prefix, question];
const body = { store: false, stream: true, model: model.id, input };
const messages: Message[] = [{role:"user", content:"old", timestamp:1}];

function fixture(item = checkpoint) {
  const calls: unknown[] = [];
  const opts = { sent, valid: true, failed: false };
  const models: Pick<Models, "complete"> = {
    async complete(_model, context, options) {
      const summary = !!context.systemPrompt;
      const raw = { ...body, input: summary ? [header, user("summarize")] : prefix };
      const payload = await options!.onPayload!(raw, opts.sent);
      calls.push(payload);
      if (summary) return fauxAssistantMessage("Portable summary");
      for (const data of [
        { type: "response.created", response: { id: "test" } },
        { type: "response.output_item.done", item },
        { type: opts.failed ? "response.failed" : "response.completed", response: { id: "test", status: "completed" } },
      ]) await options!.onProviderStreamEvent!(data, opts.sent);
      return fauxAssistantMessage("");
    },
  };
  const route: Route = { model, models, signal: new AbortController().signal, valid: () => opts.valid };
  return { calls, route, opts };
}

test("V2 excludes the new question, checks prefix, avoids splitting tools and respects route/stop", async () => {
  const f = fixture();
  const result = await foreground(f.route, input, {});
  assert.ok(result);
  assert.deepEqual(f.calls, [{ ...body, input: [...prefix, { type:"compaction_trigger" }] }]);
  assert.deepEqual(result.wire, [header, checkpoint, question]);
  const changed = [header, user("different"), ...input.slice(2)];
  assert.equal(project(changed, { prefix: result.saved }), changed);
  assert.equal(prefixEnd([...prefix, { type: "function_call", call_id: "t" }, question]), undefined);
  assert.equal(checked({ ...body, store: true }, model.id), undefined);
  assert.equal(checked({ ...body, input:[checkpoint] }, model.id), undefined);
  f.opts.sent = { ...sent, baseUrl:"https://example.com" };
  await assert.rejects(foreground(f.route, input, {}));
  f.opts.valid = false;
  assert.equal(await automatic(f.route, messages, {}), undefined);
  assert.equal(await automatic({ ...f.route, signal: AbortSignal.abort() }, messages, {}), undefined);
  assert.equal(f.calls.length, 1);
});

test("automatic V2 produces a portable handoff, upgrades only an exact matching summary", async () => {
  const f = fixture();
  let recorded = 0;
  f.route.record = async () => { recorded++; };
  const result = await automatic(f.route, messages, {});
  assert.equal(recorded, 2);
  assert.ok(result);
  assert.equal(result.summary, "Portable summary");
  assert.deepEqual(f.calls[1], { ...body, input: [header, checkpoint, user("summarize")] });
  const cache = { boundary: { saved: result.saved, kept: 5 } };
  assert.deepEqual(project([header, summaryItem(result.summary), question], cache), [header, checkpoint, question]);
  const other = [header, summaryItem("changed"), question];
  assert.equal(project(other, cache), other);
  f.opts.failed = true;
  assert.equal(await automatic(f.route, messages, {}), undefined);
  assert.equal(f.calls.length, 3);
});

function person(text: string, id: number) {
  const draft = inputDraft({kind:"person", person:"p", name:"Test"} as Parameters<typeof inputDraft>[0], text, []);
  return { ...draft.entry, id, conversationId: 1, model: [{role:"user", content:draft.content, timestamp:1}] } as unknown as EntryRecord;
}

const key = (n: number) => conversationKey(n as ConversationId);
const choice = (provider = model.provider) => ({ provider, model: model.id, thinking: "off" }) as ModelChoice;

function world(open?: OpenHarness) {
  const f = fixture();
  const entries = [person("/goal verify the changes", 1)];
  const api = {
    taskId: 1, conversationId: 1, now: () => 1,
    agent: async () => ({ model: {provider:model.provider, modelId:model.id} }),
    snapshot: async () => ({ run:{ first:1, taskId:1 } }),
    entries: async () => ({items: [...entries].reverse()}),
    commit: (write: (tx: object) => Promise<void>) => write({
      appendEntry: ({ kind }: typeof CompactEntry, conversationId: ConversationId, { data }: Pick<EntryRecord, "data">) =>
        entries.push({ kind, conversationId, data, id:entries.at(-1)!.id + 1 } as EntryRecord),
    }),
    models: { ...f.route.models, getModel: () => model },
  } as unknown as HookApi;
  let session: SessionSettings = {
    known: true, ended: false, main: key(1), location: null, model: choice(), conversations: new Map(),
  };
  const accounts = new Map([[model.provider, {}], ["other", {}]]);
  const spend: number[] = [];
  function register(id: number, row: { name?: string; model?: ModelChoice; archived?: true }) {
    if (session.known) session = { ...session, conversations: new Map(session.conversations).set(key(id), row) };
  }
  function child(n: number, provider = model.provider) {
    register(n, { name: "child" + n, model: choice(provider) });
    const item = { ...checkpoint, encrypted_content: "child-" + n };
    const f = fixture(item);
    const entries: EntryRecord[] = [];
    const childApi = {
      ...api, taskId: n, conversationId: n,
      agent: async () => ({ model: { provider, modelId: model.id } }),
      entries: async () => ({ items: [...entries].reverse() }),
      models: { ...f.route.models, getModel: () => ({ ...model, provider }) },
    } as unknown as HookApi;
    return { ...f, api: childApi, item, entries };
  }
  const harness = open ?? { durable: { conversation: async () => api, commit: async () => {} } } as unknown as OpenHarness;
  const h = hooks(() => session, provider => accounts.get(provider), () => harness,
    async api => { spend.push(api.conversationId); });
  const tool = h.control();
  const manage = (args: Parameters<typeof tool.execute>[0], caller = api) =>
    tool.execute(args, caller as unknown as Parameters<typeof tool.execute>[1], ctx);
  return { ...f, api, entries, child, spend, register, manage, ...h };
}

test("interleaved main and subagents use separate accounts, attempts, checkpoints and error recovery", async () => {
  const w = world();
  const a = w.child(2, "other"), b = w.child(3);
  await assert.rejects(w.manage({ action:"v2" }, a.api), /main conversation/);
  await w.manage({ action:"v2" });
  const prepare = (api: HookApi, large = false) => w.generation.beforeRequest!({
    messages: large ? [{ role:"user", content:"x".repeat(5000), timestamp:1 }] : messages,
  }, api, ctx);
  const send = async (api: HookApi) =>
    (await w.generation.beforeProviderRequest!({ payload: body, model: sent }, api, ctx))?.payload;
  const wire = (item: typeof checkpoint) => ({ ...body, input: [header, item, question] });
  await prepare(a.api);
  assert.equal(await send(a.api), undefined); // main's manual request is still queued
  await w.manage({ action:"threshold", tokens:1024 });
  await Promise.all([prepare(w.api), prepare(a.api, true), prepare(b.api, true)]);
  assert.deepEqual(await Promise.all([send(b.api), send(w.api), send(a.api)]),
    [wire(b.item), wire(checkpoint), wire(a.item)]);
  assert.deepEqual(w.spend.sort(), [1, 2, 3]);
  await w.generation.afterResponse!(fauxAssistantMessage("", { stopReason:"error" }), a.api, ctx);
  for (const agent of [w, a, b]) await prepare(agent.api);
  assert.equal(await send(a.api), undefined);
  assert.deepEqual(await send(w.api), wire(checkpoint));
  assert.deepEqual(await send(b.api), wire(b.item));
  assert.deepEqual(w.spend.sort(), [1, 2, 3]);
  await w.manage({ action:"reset" });
  await prepare(b.api);
  assert.equal(await send(b.api), undefined);
  await prepare(a.api, true);
  assert.deepEqual(await send(a.api), wire(a.item));
});

test("subagent automatic handoffs follow local boundaries and main policy; route changes stay native", async () => {
  const w = world();
  const a = w.child(2), b = w.child(3, "other"), unsupported = w.child(4, "unsupported");
  const cut = { reason: "overflow" as const, entries: a.entries, messages, firstKept: 42 as EntryId };
  const compact = (api: HookApi) => w.compaction.beforeCompact!(cut, api, ctx);
  assert.equal(await compact(unsupported.api), undefined);
  w.register(4, { model: choice() }); // unnamed branch
  assert.equal(await compact({ ...a.api, conversationId: 4 as ConversationId }), undefined);
  assert.equal(await w.compaction.beforeCompact!({ ...cut, reason:"manual" }, a.api, ctx), undefined);
  const decision = await compact(a.api);
  assert.ok(decision?.kind === "summary");
  assert.deepEqual(w.spend, [2, 2]);
  a.entries.push({ kind:"pi.compaction", head:42, id:43, conversationId:2 } as EntryRecord);
  w.entries.push({ kind:"pi.compaction", head:51, id:52, conversationId:1 } as EntryRecord);
  const payload = { ...body, input: [header, summaryItem(decision.summary), question] };
  const send = async (api: HookApi) => {
    await w.generation.beforeRequest!({ messages }, api, ctx);
    return (await w.generation.beforeProviderRequest!({ payload, model:sent }, api, ctx))?.payload;
  };
  assert.deepEqual(await send(a.api), { ...body, input: [header, a.item, question] });
  assert.equal(await send(b.api), undefined);
  w.register(2, { name:"child2", archived:true });
  assert.equal(await compact(a.api), undefined);
  w.register(2, { name:"child2", model:choice() });
  assert.equal(await send(a.api), undefined);
  w.register(3, { name:"child3", model:choice() }); // agent hasn't switched yet
  assert.equal(await compact(b.api), undefined);
  await w.manage({ action:"off" });
  assert.equal(await compact(a.api), undefined);
  assert.deepEqual(w.spend, [2, 2]);
});

test("Goal survives threshold compaction, native boundary replay and tool-free continuation", async () => {
  const { generation, compaction, api, entries } = world();
  const goal = handlers(history(async () => 1), () => true);
  const cut = { reason: "threshold" as const, entries, messages, firstKept: 2 as EntryId };
  const decision = await compaction.beforeCompact!(cut, api, ctx);
  assert.equal(decision?.kind, "summary");
  if (decision?.kind !== "summary") throw Error("missing handoff");
  entries.push({kind:"pi.compaction", head:2, id:3, conversationId:1} as EntryRecord);
  const added = await goal.beforeRequest!({ messages }, api, ctx);
  const note = added!.messages.at(-1)!;
  assert.match(JSON.stringify(note), /verify the changes/);
  const reminder = user(String(note.content));
  await generation.beforeRequest!({messages: added!.messages}, api, ctx);
  const raw = { ...body, input:[header, summaryItem(decision.summary), question, reminder] };
  const out = await generation.beforeProviderRequest!({payload:raw, model:sent}, api, ctx);
  assert.deepEqual(out?.payload, { ...body, input:[header, checkpoint, question, reminder] });
  assert.equal((await goal.onYield!(fauxAssistantMessage("partial"), api, ctx))?.kind, "continue");
  assert.equal(await goal.onYield!(fauxAssistantMessage("Verified\nGoal: complete"), api, ctx), undefined);
});

test("manual compaction stays native; failure falls back without starting another goal loop", async () => {
  const { compaction, api, entries, calls, opts } = world();
  const cut = { entries, messages, firstKept: 2 as EntryId };
  assert.equal(await compaction.beforeCompact!({ ...cut, reason:"manual" }, api, ctx), undefined);
  assert.equal(calls.length, 0);
  opts.failed = true;
  assert.equal(await compaction.beforeCompact!({ ...cut, reason:"overflow" }, api, ctx), undefined);
  assert.equal(calls.length, 1);
  assert.equal(await compaction.beforeCompact!({ ...cut, reason:"threshold" }, api, ctx), undefined);
  assert.equal(calls.length, 1);
});

test("settings and automatic threshold, command consumption and cache reset", async () => {
  assert.equal(threshold(10000), 9000);
  assert.equal(threshold(10000, 20000), 9000);
  assert.equal(threshold(10000, 1500), 1500);
  assert.equal(legacy(person("/codex-compact threshold 1", 1)), undefined);
  const { api, generation, calls, entries, control } = world();
  const tool = control();
  const queue = () => tool.execute({ action:"v2" }, api as unknown as Parameters<typeof tool.execute>[1], ctx);
  function update(data: EntryRecord["data"]) {
    entries.push({kind:CompactEntry.kind, data, id:entries.length + 1, conversationId:1} as EntryRecord);
  }
  async function send(text: string, inputBody = body) {
    entries.push(person(text, entries.length + 1));
    await generation.beforeRequest!({messages}, api, ctx);
    return generation.beforeProviderRequest!({payload:inputBody, model:sent}, api, ctx);
  }
  assert.equal(await send("/codex-compact v2"), undefined);
  assert.equal(await send("just text"), undefined);
  assert.equal(calls.length, 0);
  await queue();
  assert.ok(await send("new"));
  assert.equal(calls.length, 1);
  assert.ok(await send("again"));
  assert.equal(calls.length, 1);
  update({action:"reset"});
  assert.equal(await send("again"), undefined);
  update({action:"threshold", tokens:1024});
  entries.push(person("new exchange", entries.length + 1));
  const big = fauxAssistantMessage("old");
  big.usage = { ...big.usage, totalTokens: 1100 };
  await generation.beforeRequest!({messages:[big]}, api, ctx);
  assert.ok(await generation.beforeProviderRequest!({payload:body, model:sent}, api, ctx));
  assert.equal(calls.length, 2);
  update({action:"off"});
  assert.equal(await send("new"), undefined);
});

test("blocking V2 must match the completed task, retained boundary and wrapped text", async () => {
  const receipts = new Map<string, { tasks: number[] }>();
  const tx = { doc(_token: unknown, key: string, value: { tasks: number[] }) {
    receipts.set(key, value);
    return value;
  }};
  let resultId = 3758;
  const open = { durable: {
    commit: (fn: (arg: typeof tx) => Promise<void>) => fn(tx),
    snapshot: (_token: unknown, key: string) => receipts.get(key),
    getTask: (id: number) => id === 1 && { kind: "pi.compaction", conversationId: 1,
      state: { status: "terminal", outcome: { status: "completed", result: { entryId: resultId } } } },
  }} as unknown as OpenHarness;
  const { compaction, api, entries } = world(open);
  const cut = { reason: "overflow" as const, entries, messages, firstKept: 42 as EntryId };
  const decision = await compaction.beforeCompact!(cut, api, ctx);
  assert.ok(decision?.kind === "summary");
  assert.doesNotMatch(JSON.stringify([...receipts]), /Portable summary|test-checkpoint/);
  const check = (summary = decision.summary, head = 42, reason = "overflow") => {
    const entry = { kind: "pi.compaction", id: 3758, head, conversationId: 1, data: { reason },
      model: [{ role: "user", content: [{ type: "text", text: summaryItem(summary).content[0]!.text }] }] };
    const source = { id: 1, entries: async () => ({ items: [entry] }) } as unknown as Parameters<typeof summaryStatus>[1];
    return summaryStatus(open.durable, source, 3758 as EntryId, ctx);
  };
  assert.deepEqual(await check(), { summaryId: 3758, summarySource: "codex-v2", summaryReason: "overflow" });
  assert.equal((await check("different")).summarySource, "unverified");
  assert.equal((await check(undefined, 43)).summarySource, "unverified");
  assert.equal((await check(undefined, 42, "manual")).summarySource, "unverified");
  resultId++;
  assert.equal((await check()).summarySource, "unverified");
});

test("summary ID follows the committed write across restart, not last activity or matching text", async t => {
  const { repo } = await catalog(t);
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const h = await testHarness(server, { plugins: [join(repo, "roam/codex-compact")], settings: "agent thing" }, ctx);
    try {
      async function status(summaryId?: number, action = "status") {
        const args = { action, ...(summaryId === undefined ? {} : { summaryId }) };
        h.respond([fauxAssistantMessage([fauxToolCall("codex_compact", args)], { stopReason: "toolUse" }),
          fauxAssistantMessage("Checked.")]);
        await h.ask("Inspect summary.", ctx);
        const result = h.results().at(-1)!;
        return result.isError ? null : JSON.parse(result.text);
      }
      assert.equal((await status()).summaryId, undefined);
      const open = await h.harness(ctx);
      const root = await open.durable.root(ctx);
      await root.configure({ compaction: { keepRecentTokens: 1 } }, ctx);
      // Use a real Durable background write. Simulate the V2 provider separately
      // since the test harness deliberately isn't a signed-in Codex account.
      h.respond([fauxAssistantMessage("Portable summary")]);
      const taskId = await root.commit(tx => tx.createTask(CompactionTask, { reason: "threshold" },
        { ownership: { kind: "conversation" }, background: true }), ctx);
      const { outcome } = (await open.durable.waitForTask(taskId, ctx)).state;
      assert.ok(outcome.status === "completed" && outcome.result.submissionId);
      const write = await (await open.durable.submission(outcome.result.submissionId, ctx))!.wait(ctx);
      assert.ok(write.entry);
      const [entry] = (await root.entries({ minEntryId: write.entry }, 1, undefined, ctx)).items;
      assert.ok(entry?.head && entry.id === write.entry);
      assert.equal((await status()).summarySource, "unverified");
      const { compaction, api, entries } = world(open);
      const decision = await compaction.beforeCompact!({ reason: "threshold", entries, messages, firstKept: entry.head },
        { ...api, taskId, conversationId: root.id }, ctx);
      assert.equal(decision?.kind, "summary");
      await h.restart(ctx);
      const latest = await status();
      assert.equal(latest.summaryId, entry.id);
      assert.equal(latest.summaryReason, "threshold");
      assert.equal(latest.summarySource, "codex-v2");
      assert.equal(latest.checkpoint, false);
      const fresh = await (await h.harness(ctx)).durable.root(ctx);
      const copy = await fresh.commit(tx => tx.appendEntry(fresh.id, {
        kind: entry.kind, model: entry.model, head: entry.head, data: entry.data,
      }), ctx);
      const other = await status();
      assert.equal(other.summaryId, copy.id);
      assert.equal(other.summarySource, "unverified");
      assert.equal((await status(entry.id)).summarySource, "codex-v2");
      assert.equal(await status(entry.head), null);
      assert.equal(await status(entry.id, "off"), null);
      assert.equal((await status()).enabled, true);
      assert.deepEqual(h.errors, []);
    } finally { await h.close(ctx); }
  } finally { await server.close(ctx); }
});

test("agent controls persist, reject invalid thresholds and never queue V2 on another provider", async t => {
  const { repo } = await catalog(t);
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const h = await testHarness(server, { plugins: [join(repo, "roam/codex-compact")], settings: "agent thing" }, ctx);
    try {
      async function call(action: string, tokens?: number | string, nested = false) {
        const args = { action, ...(tokens === undefined ? {} : { tokens }) };
        const tool = nested ? fauxToolCall("codemode", { code: "return await tools.codex_compact(" + JSON.stringify(args) + ")" })
          : fauxToolCall("codex_compact", args);
        h.respond([fauxAssistantMessage([tool], { stopReason:"toolUse" }), fauxAssistantMessage("Done.")]);
        assert.equal((await h.ask("Compact settings", ctx)).status, "done");
        return h.results().at(-1)!;
      }
      const read = async (action: string, tokens?: number | string) => {
        const result = await call(action, tokens);
        assert.equal(result.isError, false, result.text);
        return JSON.parse(result.text);
      };
      assert.equal((await read("v2")).nextV2, false);
      assert.equal((await read("threshold", 50000)).cap, 50000);
      assert.equal((await call("threshold", 12)).isError, true);
      assert.equal((await call("off", 5000)).isError, true);
      const off = await call("off", undefined, true);
      assert.equal(off.isError, false, off.text);
      assert.match(off.text, /"mode":\s*"off"/);
      h.respond([fauxAssistantMessage("No tool.")]);
      await h.ask("/codex-compact on", ctx);
      await h.restart(ctx);
      const old = await read("status");
      assert.equal(old.mode, "off");
      assert.equal(old.cap, 50000);
      if (process.env.HARNESS_PROJECTIONS!=="off") {
        const open=await h.harness(ctx);
        const point=await compactPoints(()=>open).load((await open.durable.root(ctx)).id,ctx);
        assert.equal(point?.value.enabled,false);
        assert.equal(point?.value.cap,50000);
        assert.deepEqual(Object.keys(point!.value).sort(),["cap","enabled","reset"]);
      }
      assert.equal((await read("reset")).enabled, false);
      assert.equal((await read("on")).mode, "unavailable on this provider");
      assert.equal((await read("threshold", "auto")).cap, undefined);
      assert.deepEqual(h.errors, []);
    } finally { await h.close(ctx); }
  } finally { await server.close(ctx); }
});

test("migration keeps previous settings and a paused objective, but never reinterprets new slash text", async t => {
  const { repo } = await catalog(t);
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const h = await testHarness(server, {
      plugins: [join(repo, "roam/goal"), join(repo, "roam/codex-compact")], settings: "agent thing",
    }, ctx);
    try {
      const root = await (await h.harness(ctx)).durable.root(ctx);
      await root.commit(async tx => {
        for (const text of ["/codex-compact threshold 34567", "/goal --tokens 20k old objective", "/goal pause"]) {
          const { kind, model, data } = person(text, 1);
          await tx.appendEntry(root.id, { kind, model, data });
        }
      }, ctx);
      async function inspect() {
        h.respond([fauxAssistantMessage([
          fauxToolCall("goal", {action:"status"}), fauxToolCall("codex_compact", {action:"status"}),
        ], { stopReason:"toolUse" }), fauxAssistantMessage("Checked.")]);
        await h.ask("Inspect both.", ctx);
        const [goal, compact] = h.results().slice(-2).map(r => JSON.parse(r.text));
        assert.equal(goal.goal.meter.objective, "old objective");
        assert.equal(goal.goal.meter.status, "paused");
        assert.equal(goal.goal.meter.budget, 20000);
        assert.equal(compact.cap, 34567);
      }
      await inspect();
      for (const text of ["/goal clear", "/codex-compact threshold auto"]) {
        h.respond([fauxAssistantMessage("Plain text.")]);
        await h.ask(text, ctx);
      }
      await h.restart(ctx);
      await inspect();
      const original=process.env.HARNESS_CHECKPOINTS;
      try {
        process.env.HARNESS_CHECKPOINTS="off";
        await h.restart(ctx);
        await inspect();
      } finally {
        if(original===undefined)delete process.env.HARNESS_CHECKPOINTS;
        else process.env.HARNESS_CHECKPOINTS=original;
      }
      await h.restart(ctx);
      await inspect();
      assert.deepEqual(h.errors, []);
    } finally { await h.close(ctx); }
  } finally { await server.close(ctx); }
});

test("a real Roam subagent on a non-Codex provider still answers and cannot change main settings", async t => {
  const { repo } = await catalog(t);
  const plugins = [join(repo, "roam/codex-compact"), builtInPlugin("subagents")];
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const h = await testHarness(server, { plugins, settings:"agent thing" }, ctx);
    try {
      const code = 'return await tools.pi__subagents__tools__spawn({name:"helper",task:"Check tools",wait:true})';
      h.respond([
        fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason:"toolUse" }),
        fauxAssistantMessage([fauxToolCall("codex_compact", { action:"off" })], { stopReason:"toolUse" }),
        fauxAssistantMessage("Subagent finished"),
        fauxAssistantMessage("Main finished"),
      ]);
      await h.ask("Ask a helper.", ctx);
      const result = h.results().at(-1)!;
      assert.match(result.text, /Subagent finished/);
      h.respond([fauxAssistantMessage([fauxToolCall("codex_compact", { action:"status" })], { stopReason:"toolUse" }),
        fauxAssistantMessage("Checked.")]);
      await h.ask("Inspect.", ctx);
      assert.equal(JSON.parse(h.results().at(-1)!.text).enabled, true);
      assert.deepEqual(h.errors, []);
    } finally { await h.close(ctx); }
  } finally { await server.close(ctx); }
});

test("small requests without a checkpoint never reread history at the provider boundary", async () => {
  const w = world();
  let pages = 0, agents = 0;
  const api = { ...w.api,
    entries: (...args: Parameters<HookApi["entries"]>) => { pages++; return w.api.entries(...args); },
    agent: (...args: Parameters<HookApi["agent"]>) => { agents++; return w.api.agent(...args); },
  };
  await w.generation.beforeRequest!({ messages }, api, ctx);
  assert.equal(await w.generation.beforeProviderRequest!({ payload: body, model: sent }, api, ctx), undefined);
  assert.deepEqual([pages, agents], [1, 1]);
  const settings = { known:true, ended:false, main:key(1), conversations:new Map(), model:choice(), location:null } as const;
  let boundaries = 0;
  const inactive = hooks(() => settings, () => undefined, () => undefined, undefined, async () => ++boundaries);
  await inactive.generation.beforeRequest!({ messages }, api, ctx);
  assert.equal(boundaries, 1); // still freeze the legacy cutoff on first use
  assert.deepEqual([pages, agents], [1, 1]);
});
