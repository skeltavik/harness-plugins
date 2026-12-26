import assert from "node:assert/strict";
import { test } from "node:test";
import { type ConversationKey, INPUT_ENTRY, type ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import {
  type EntryRecord, fauxAssistantMessage, fauxProvider, fauxText, fauxThinking,
} from "@earendil-works/pi-roam/v1/worker";
import { Mode } from "../auto-title/contract.ts";
import { canTitle } from "../auto-title/server.ts";
import { firstName, generateTitle, parseTitle } from "../auto-title/title.ts";
import { firstPermission, nameHistory, offerTitle, opening } from "../auto-title/worker.ts";

const target = { provider: "account", model: "selected", thinking: "off" } as ModelChoice;
const model = fauxProvider({ provider: target.provider, models: [{ id: target.model }] }).getModel();
const conversation = "1" as ConversationKey;
const turn = { conversation, answer: 4, person: "writer", model: target };
const prompt = "Hoe zoek ik in mijn documenten?";
const title = "Zoeken in documenten";

test("opt-in is versioned and the author needs both read and send", () => {
  assert.equal(Mode.default, "off");
  assert.equal(readPreferenceValue(Mode, { version: 0, value: "session" }), "off");
  assert.equal(readPreferenceValue(Mode, { version: 1, value: true }), "off");
  for (const ticks of [undefined, [], ["read"], ["send"], ["configure", "read"]]) assert.equal(canTitle(ticks), false);
  assert.equal(canTitle(["read", "send"]), true);
});

test("only the original human opening, not chat, attachments, expansions or later runs", () => {
  const author = { kind: "person", person: "writer", name: "Writer" };
  const entry = {
    id: 2, kind: INPUT_ENTRY, data: { author, chat: { messages: 1 }, mentions: [{ blocks: 1 }] },
    model: [{ role: "user", content: [
      fauxText("sender"), fauxText("chat"), fauxText(prompt), { type: "image" }, fauxText("expanded file"),
    ] }],
  } as unknown as EntryRecord;
  assert.deepEqual(opening([entry], 1), { author: { person: "writer", name: "Writer" }, text: prompt });
  assert.equal(opening([entry], 3), undefined);
  assert.equal(opening([{ ...entry, kind: "pi.user" }, entry], 1), undefined);
  assert.equal(opening([{ ...entry, data: { author: { kind: "agent" } } }, entry], 1), undefined);
  assert.equal(opening([], 1), undefined);
});

test("match Roam's 100-unit cut; a pre-existing identical name isn't an automatic rename", () => {
  assert.equal(firstName("  one\n\t two\u0000three "), "one two three");
  assert.equal(firstName("a".repeat(99) + "😀"), "a".repeat(99));
  assert.equal(firstName("a".repeat(100) + "b"), "a".repeat(100));
  const names = nameHistory();
  names.observe(prompt);
  names.observe(prompt);
  assert.equal(names.matches(prompt), false);
  names.observe("Handmatig");
  assert.equal(names.matches(prompt), false);
  names.observe(prompt);
  assert.equal(names.matches(prompt), false);
});

test("a manual rename during generation discards even a late successful result", async () => {
  const names = nameHistory();
  names.observe("Session");
  names.observe(prompt);
  const pending = Promise.withResolvers<string>();
  let calls = 0;
  const claim = offerTitle(turn, () => names.matches(prompt), () => { calls++; return pending.promise; });
  assert.equal(await claim(conversation, 4, "other", target), null);
  assert.equal(await claim(conversation, 3, "writer", target), null);
  assert.equal(await claim(conversation, 4, "writer", { ...target, model: "wrong" as ModelChoice["model"] }), null);
  assert.equal(calls, 0);
  const attempt = claim(conversation, 4, "writer", target);
  assert.equal(calls, 1);
  assert.equal(await claim(conversation, 4, "writer", target), null);
  names.observe("Zelf gekozen");
  pending.resolve(title);
  assert.equal(await attempt, null);
  assert.equal(await claim(conversation, 4, "writer", target), null);
  assert.equal(calls, 1);
});

test("bounded, redacted request asks for the opening language and accepts only plain text", async () => {
  const result = await generateTitle({
    getModel: () => model,
    completeSimple: async (resolved, context, options) => {
      assert.equal(resolved, model);
      assert.match(context.systemPrompt!, /same language/);
      assert.equal(context.messages.length, 1);
      const { message } = JSON.parse(context.messages[0].content as string);
      assert.equal(message.length, 1000);
      assert.ok(message.startsWith(prompt + " [redacted] "));
      assert.equal(options?.maxRetries, 0);
      assert.equal(options?.disableContinuation, true);
      assert.equal(options?.maxTokens, 140);
      return fauxAssistantMessage([fauxThinking("private"), fauxText(title)]);
    },
  }, target, prompt + " token=sensitive " + "x".repeat(1200), new AbortController().signal);
  assert.equal(result, title);
  assert.equal(parseTitle("  文書を検索  "), "文書を検索");
  for (const raw of ["", "  ", "NONE", "Titel: Test", "a".repeat(65), "token=abc", "line\nbreak",
    "bad\u202e", "go https://example.com", "/tool", "**Topic**", "Vraag?"]) assert.equal(parseTitle(raw), null);
});

test("no fallback, partial answer or result after cancellation or failure", async () => {
  const controller = new AbortController();
  const run = (completeSimple: () => Promise<ReturnType<typeof fauxAssistantMessage>>) =>
    generateTitle({ getModel: () => model, completeSimple }, target, prompt, controller.signal);
  const fail = async () => assert.fail("unexpected request");
  let calls = 0;
  const unexpected = async () => { calls++; return fail(); };
  assert.equal(await generateTitle({ getModel: () => undefined, completeSimple: unexpected }, target, prompt, controller.signal), null);
  assert.equal(await run(async () => fauxAssistantMessage(title, { stopReason: "length" })), null);
  assert.equal(await run(async () => { throw new Error("provider unavailable"); }), null);
  assert.equal(await run(async () => { controller.abort(); return fauxAssistantMessage(title); }), null);
  assert.equal(await run(unexpected), null);
  assert.equal(calls, 0);
});

test("an opening that was opted out cannot be authorized by a later preference change", async () => {
  const snapshot = firstPermission();
  let enabled = false, checks = 0;
  const check = async () => { checks++; return enabled; };
  assert.equal(await snapshot(check), false);
  enabled = true;
  assert.equal(await snapshot(check), false);
  assert.equal(checks, 1);
  const optedIn = firstPermission();
  assert.equal(await optedIn(check), true);
  assert.equal(await optedIn(check), true);
  const unavailable = firstPermission();
  assert.equal(await unavailable(async () => { throw Error("not available"); }), false);
  assert.equal(await unavailable(check), false);
});

import {optionalText} from "../shared/optional-model.ts";
test("parallel title and next prompt discard both late responses after a model switch",async()=>{
  let modelCurrent=true,calls=0;
  const gate=Promise.withResolvers<void>();
  const both=(["model.title","model.next"] as const).map(operation=>optionalText({
    getModel:()=>model,completeSimple:async()=>{calls++;await gate.promise;return fauxAssistantMessage("late");},
  },target,new AbortController().signal,operation,"system","input",text=>text,undefined,()=>modelCurrent));
  assert.equal(calls,2);
  modelCurrent=false;
  gate.resolve();
  assert.deepEqual(await Promise.all(both),[null,null]);
  assert.equal(calls,2);
});
