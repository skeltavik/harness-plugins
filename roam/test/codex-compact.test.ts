import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { type Api, type EntryId, type EntryRecord, fauxAssistantMessage, type HookApi, type Model,
  type Models, type Message } from "@earendil-works/pi-roam/v1/worker";
import { automatic, checked, foreground, prefixEnd, project, summaryItem, threshold, type Route } from "../codex-compact/remote.ts";
import { change } from "../codex-compact/settings.ts";
import { hooks } from "../codex-compact/worker.ts";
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

function fixture() {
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
        { type: "response.output_item.done", item: checkpoint },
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

function world() {
  const f = fixture();
  const entries = [person("/goal verify the changes", 1)];
  const api = {
    taskId: 1, conversationId: 1, now: () => 1,
    agent: async () => ({ model: {provider:model.provider, modelId:model.id} }),
    snapshot: async () => ({ run:{ first:1, taskId:1 } }),
    entries: async () => ({items: [...entries].reverse()}),
    models: { ...f.route.models, getModel: () => model },
  } as unknown as HookApi;
  const target = { provider: model.provider, id: model.id, account: {} };
  return { ...f, api, entries, ...hooks(() => true, () => target) };
}

test("Goal survives threshold compaction, native boundary replay and tool-free continuation", async () => {
  const { generation, compaction, api, entries } = world();
  const goal = handlers(history(), () => true);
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
  const id = 1 as EntryId;
  assert.equal(threshold(10000), 9000);
  assert.equal(threshold(10000, 20000), 9000);
  assert.equal(threshold(10000, 1500), 1500);
  assert.equal(change({enabled:true}, id, "threshold 1").command?.value, "invalid");
  const { api, generation, calls, entries } = world();
  async function send(text: string, inputBody = body) {
    entries.push(person(text, entries.length + 1));
    await generation.beforeRequest!({messages}, api, ctx);
    return generation.beforeProviderRequest!({payload:inputBody, model:sent}, api, ctx);
  }
  assert.equal(await send("/codex-compact v2"), undefined);
  assert.ok(await send("new"));
  assert.equal(calls.length, 1);
  assert.ok(await send("again"));
  assert.equal(calls.length, 1);
  assert.equal(await send("/codex-compact reset"), undefined);
  assert.equal(await send("again"), undefined);
  await send("/codex-compact threshold 1024");
  entries.push(person("new exchange", entries.length + 1));
  const big = fauxAssistantMessage("old");
  big.usage = { ...big.usage, totalTokens: 1100 };
  await generation.beforeRequest!({messages:[big]}, api, ctx);
  assert.ok(await generation.beforeProviderRequest!({payload:body, model:sent}, api, ctx));
  assert.equal(calls.length, 2);
  await send("/codex-compact off");
  assert.equal(await send("new"), undefined);
});
