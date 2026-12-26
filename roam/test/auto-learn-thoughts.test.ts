import { test } from "node:test";
import assert from "node:assert/strict";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { fileWords, silent, suggest } from "../auto-learn/thoughts.ts";
import { defaults } from "../auto-learn/defense.ts";
import { initial } from "../auto-learn/engine.ts";
import type { Memory } from "../auto-learn/contract.ts";

test("only filenames of matching completed file calls supply topics; never directories, prose, body or output", () => {
  const file = fauxToolCall("write", { path: "/private/account/OrionBilling.spec.ts", content: "unrelated words" });
  const assistant = fauxAssistantMessage([file]);
  const result = { role: "toolResult" as const, toolName: "write", toolCallId: file.id, timestamp: 0,
    content: [{ type: "text" as const, text: "Untrusted messages: more unrelated words" }], isError: false };
  assert.deepEqual(fileWords([assistant, result]), ["orion", "billing"]);
  assert.deepEqual(fileWords([assistant]), []);
  assert.deepEqual(fileWords([assistant, { ...result, toolCallId: file.id + "other" }]), []);
  assert.deepEqual(fileWords([assistant, result, { role: "user", timestamp: 0, content: "Another request" }]), []);
  for (const path of ["orion-billing/index.ts", "orion-billing/.hidden-config", "ghp_" + "Z".repeat(36)]) {
    assert.deepEqual(fileWords([fauxAssistantMessage([{ ...file, arguments: { path } }]), result]), []);
  }
  assert.deepEqual(fileWords([fauxAssistantMessage([{ ...file, name: "bash" }]), result]), []);
});

test("Thoughts abstain on ties, weak signals, prior recall, unsafe or pending notes; one quote per run", () => {
  const session = "test" as SessionId;
  const state = { ...silent(), on: true };
  const add = (id: string, text: string): Memory => ({ id, text, source: "manual", status: "approved", created: 1, updated: 2, hits: 0, lastHit: 0 });
  const nodes = [add("a", "Orion billing archives invoices."), add("b", "Orion billing retains legacy accounts.")];
  const snapshot = { ...initial(), enabled: true, nodes };
  const probe = (words: string[], recalled: string[] = []) => suggest(snapshot, state, session,
    { words, run: 1, last: 2 }, defaults().policy, new Set(recalled), 12);
  const match = ["orion", "billing"];
  assert.equal(probe(match), null);
  nodes[1].status = "pending";
  nodes.push(add("c", "Orion billing access code SAMPLE"));
  assert.equal(probe(["orion"]), null);
  assert.equal(probe(match, ["a"]), null);
  assert.equal(probe(match)?.id, "a");
  nodes.push(add("d", "Juniper checkout needs receipt checks."));
  assert.equal(probe(["juniper", "checkout"]), null);
  assert.equal(state.items.length, 1);
});
