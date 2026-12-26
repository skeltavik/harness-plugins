import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT, type PersonId } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, INPUT_ENTRY, type ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
  type EntryId, type EntryRecord, fauxAssistantMessage, fauxProvider, fauxText, fauxThinking,
  type Models, type RunEndApi,
} from "@earendil-works/pi-roam/v1/worker";
import { accept } from "../next-prompt/composer.ts";
import { Mode } from "../next-prompt/contract.ts";
import { claim, excerptFor, type Offer, predict } from "../next-prompt/prediction.ts";
import { canPredict } from "../next-prompt/server.ts";

const person = "writer" as PersonId;
const main = "1" as ConversationKey;
const target = { provider: "account", model: "selected", thinking: "off" } as ModelChoice;
const model = fauxProvider({ provider: target.provider, models: [{ id: target.model }] }).getModel();
const reply = "Can you check the tests?";

test("the caller needs both session rights and their own current opt-in", () => {
  const grant = ["read", "send"];
  assert.equal(Mode.default, "off");
  for (const ticks of [undefined, [], ["read"], ["send"], ["configure", "read"]]) {
    assert.equal(canPredict(ticks, "session"), false);
  }
  for (const value of ["off", true, null, "other"]) {
    assert.equal(canPredict(grant, readPreferenceValue(Mode, { version: Mode.version, value })), false);
  }
  assert.equal(canPredict(grant, readPreferenceValue(Mode, { version: 0, value: "session" })), false);
  assert.equal(canPredict(grant, readPreferenceValue(Mode, { version: 1, value: "session" })), true);
});

// Durable entries are newest first. The harness stores chat after the sender and
// the expanded contents of mentions at the end, not part of what the person said.
const entries = [
  { id: 3, kind: "pi.assistant", model: [fauxAssistantMessage([fauxThinking("private"), fauxText("Done.")])] },
  { id: 2, kind: "pi.toolResult", model: [{ role: "toolResult", content: [fauxText("raw output")] }] },
  {
    id: 1, kind: INPUT_ENTRY,
    data: { author: { kind: "person", person }, chat: { messages: 2 }, mentions: [{ blocks: 1 }] },
    model: [{ role: "user", content: [
      fauxText("sender"), fauxText("chat"), fauxText("Review @file token=secret"), fauxText("file contents"),
    ] }],
  },
] as unknown as EntryRecord[];

test("only the latest author's words and the final reply enter a bounded, redacted request", () => {
  const [answer, tool, input] = entries;
  assert.deepEqual(JSON.parse(excerptFor(entries, person)!), [
    { role: "user", text: "Review @file [redacted]" }, { role: "assistant", text: "Done." },
  ]);
  assert.equal(excerptFor(entries, "reader" as PersonId), undefined);
  assert.equal(excerptFor([answer, tool], person), undefined);
  assert.equal(excerptFor([answer, { ...input, kind: "pi.user" }, input], person), undefined);
  assert.equal(excerptFor([tool, ...entries], person), undefined);
  for (const stopReason of ["error", "length", "aborted", "toolUse"] as const) {
    const partial = { ...answer, model: [fauxAssistantMessage("partial", { stopReason })] } as EntryRecord;
    assert.equal(excerptFor([partial, input], person), undefined);
  }
});

test("no model fallback, continuation, retry, or unfiltered output", async () => {
  const signal = new AbortController().signal;
  for (const wrong of [undefined, { ...model, id: "another" }, { ...model, provider: "other" }]) {
    assert.equal(await predict({
      getModel: () => wrong, completeSimple: async () => assert.fail("must not dispatch"),
    }, target, "excerpt", signal), null);
  }
  for (const output of [
    fauxAssistantMessage("NONE"), fauxAssistantMessage("line\nbreak"), fauxAssistantMessage("/command"),
    fauxAssistantMessage(reply, { stopReason: "length" }), fauxAssistantMessage("token=secret"),
  ]) {
    const result = await predict({
      getModel: () => model,
      completeSimple: async (resolved, context, options) => {
        assert.equal(resolved, model);
        assert.equal(context.messages.length, 1);
        assert.equal(context.messages[0].content, "excerpt");
        assert.equal(options?.maxTokens, 140);
        assert.equal(options?.disableContinuation, true);
        assert.equal(options?.maxRetries, 0);
        return output;
      },
    }, target, "excerpt", signal);
    assert.equal(result, null);
  }
});

function fresh(completeSimple: Models["completeSimple"], busy = false): Offer {
  return {
    api: {
      conversationId: 1, models: { getModel: () => model, completeSimple },
      entries: async () => ({ items: entries }), snapshot: async () => busy ? { run: {} } : {},
    } as unknown as RunEndApi,
    answer: 3 as EntryId, first: 1 as EntryId, model: target, expires: Date.now() + 5_000,
    lifetime: new AbortController(), closed: undefined, claimed: false,
  };
}

const settings = () => ({ known: true, ended: false, main, model: target, conversations: new Map(), location: null } as const);
const args = { person, model: target, answer: 3 };
test("stale, busy, moved and other people's answers never spend a request; tabs can claim only once", async () => {
  let count = 0;
  const complete = async () => { count++; return fauxAssistantMessage(reply); };
  const offer = fresh(complete);
  const ctx = BACKGROUND_CONTEXT;
  assert.equal(await claim({ ...offer, expires: 0 }, settings, main, args, ctx), null);
  assert.equal(await claim(fresh(complete, true), settings, main, args, ctx), null);
  assert.equal(await claim(offer, settings, main, { ...args, answer: 2 }, ctx), null);
  assert.equal(await claim(offer, settings, main, { ...args, person: "other" as PersonId }, ctx), null);
  assert.equal(await claim(offer, () => ({ ...settings(), model: null }), main, args, ctx), null);
  assert.equal(await claim(offer, settings, "2" as ConversationKey, args, ctx), null);
  assert.equal(count, 0);
  const picks = await Promise.all([claim(offer, settings, main, args, ctx), claim(offer, settings, main, args, ctx)]);
  assert.deepEqual(picks, [reply, null]);
  assert.equal(count, 1);
});

test("a new turn aborts a pending request and a late reply stays hidden", async () => {
  const offer = fresh(async (_model, _context, options) => {
    offer.lifetime.abort();
    assert.equal(options?.signal?.aborted, true);
    return fauxAssistantMessage(reply);
  });
  assert.equal(await claim(offer, settings, main, args, BACKGROUND_CONTEXT), null);
  assert.equal(offer.claimed, true);
});

test("a click inserts once and focuses; even a pending edit, chip or space blocks insertion", () => {
  let draft: unknown[] = [];
  let focused = 0;
  const composer = {
    insert: (text: unknown) => draft.push(text), focus: () => focused++, submit: () => assert.fail("never send"),
  };
  accept(composer, () => draft, reply);
  accept(composer, () => draft, reply);
  assert.deepEqual(draft, [reply]);
  for (const value of [" ", "my edit", { label: "file" }]) {
    draft = [value];
    accept(composer, () => draft, reply);
    assert.deepEqual(draft, [value]);
  }
  assert.equal(focused, 1);
});

test("revoked offers stop before parsing a stale reply or reading live state", async () => {
  const turn = fresh(async () => assert.fail("no dispatch"));
  let reads = 0;
  turn.api = {
    ...turn.api,
    entries: async () => { turn.lifetime.abort(); return { items: entries }; },
    snapshot: async () => { reads++; return {}; },
  } as unknown as RunEndApi;
  assert.equal(await claim(turn, settings, main, args, BACKGROUND_CONTEXT), null);
  assert.equal(reads, 0);
  assert.equal(turn.claimed, false);
});
