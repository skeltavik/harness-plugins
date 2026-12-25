import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { owner, testHarness, TEST_MODEL_PROVIDER, testServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage as reply, fauxToolCall, type TaskId } from "@earendil-works/pi-roam/v1/worker";
import type { Questions } from "../ask-user-question/contract.ts";
import { result, validate } from "../ask-user-question/answers.ts";
import { Prompt, settle } from "../ask-user-question/worker.ts";
import { catalog } from "./catalog.ts";

const options = [{ label: "Local", description: "On this computer", preview: "**Local**" },
  { label: "Shared", description: "With the team" }];
const question = { header: "Storage", question: "Where should it go?", options };
const questions: Questions = [question, { header: "Test", question: "Which environments?", multiSelect: true, options }];
const responses = [{ picks: [0], custom: "", notes: "offline" }, { picks: [0, 1], custom: "Staging", notes: "" }];
const input = { task: 1, responses, cancelled: false, globalNote: "Run tests" };

test("questionnaire validates labels, selections, notes, custom text and cancellation", () => {
  validate(questions);
  for (const label of [" ", " OTHER ", "Next", "Type something.", " local "]) {
    assert.throws(() => validate([{ ...question, options: [options[0]!, { label, description: "Test" }] }]));
  }
  assert.throws(() => validate([question, question]));
  assert.throws(() => validate([{ ...question, options: [options[0]!, options[0]!] }]));
  const answer = result(questions, input);
  assert.equal(answer.globalNote, "Run tests");
  assert.deepEqual(answer.answers[0], { questionIndex: 0, question: question.question, kind: "option",
    answer: "Local", notes: "offline", preview: "**Local**" });
  assert.equal(answer.answers[1]?.answer, "Staging");
  assert.deepEqual(answer.answers[1]?.selected, ["Local", "Shared"]);
  assert.deepEqual(result(questions, { ...input, cancelled: true }), { cancelled: true, answers: [] });
  assert.throws(() => result(questions, { ...input, responses: [] }));
  const blank = { picks: [], notes: "", custom: "" };
  const skipped = { ...input, responses: [blank, blank] };
  assert.deepEqual(result(questions, skipped).unanswered, [0, 1]);
  assert.throws(() => result(questions, { ...skipped, globalNote: " " }));
  const partial = result(questions, { ...input, responses: [{ ...blank, custom: "One\nTwo" }, blank] });
  assert.deepEqual(partial.unanswered, [1]);
  assert.equal(partial.answers[0]?.answer, "One\nTwo");
  assert.throws(() => result(questions, { ...input, responses: [blank, { ...blank, picks: [1, 1] }] }));
  for (const picks of [[0, 1], [3], [0, 0]]) {
    assert.throws(() => result(questions, { ...input, responses: [{ picks, notes: "", custom: "" }, responses[1]!] }));
  }
});

test("questions park, survive restart and resume once; Code Mode and Stop clean up", async t => {
  const { repo } = await catalog(t);
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const h = await testHarness(server, { plugins: [join(repo, "roam/ask-user-question")], settings: "agent thing" }, ctx);
    try {
      const { person } = await owner(server, ctx);
      let open = await h.harness(ctx);
      const id = (await open.durable.root(ctx)).id;
      async function park(nested = false) {
        const tool = nested ? fauxToolCall("codemode", {
          code: "return await tools.ask_user_question(" + JSON.stringify({ questions }) + ")",
        }) : fauxToolCall("ask_user_question", { questions });
        h.respond([reply([tool], { stopReason: "toolUse" }), reply("Thanks.")]);
        const receipt = await open.submit(undefined, {
          author: { kind: "person", name: "Test", person },
          text: "Choose", requestId: crypto.randomUUID(),
        }, ctx);
        for (let i = 0; i < 250; i++) {
          const pending = (await open.durable.snapshot(Prompt, id, ctx))?.pending;
          if (pending && (await open.durable.getTask(pending.task as TaskId, ctx))?.state.status === "sleeping")
            return { task: pending.task, receipt };
          await delay(20);
        }
        throw new Error("No parked question: " + JSON.stringify([h.results(), h.errors]));
      }
      const first = await park();
      await h.restart(ctx);
      open = await h.harness(ctx);
      assert.equal((await open.durable.snapshot(Prompt, id, ctx))?.pending?.task, first.task);
      await assert.rejects(settle(open, id, { ...input, task: first.task + 1 }, ctx));
      await settle(open, id, { ...input, task: first.task }, ctx);
      await assert.rejects(settle(open, id, { ...input, task: first.task }, ctx));
      assert.equal((await (await open.durable.submission(first.receipt, ctx))!.wait(ctx)).status, "done");
      assert.deepEqual(JSON.parse(h.results().at(-1)!.text), result(questions, input));
      const second = await park(true);
      await settle(open, id, { ...input, task: second.task, cancelled: true }, ctx);
      await (await open.durable.submission(second.receipt, ctx))!.wait(ctx);
      assert.match(h.results().at(-1)!.text, /"cancelled":\s*true/);
      await park();
      await (await open.durable.root(ctx)).abort(ctx);
      assert.equal((await open.durable.snapshot(Prompt, id, ctx))?.pending, null);
      assert.deepEqual(h.errors, []);
    } finally { await h.close(ctx); }
  } finally { await server.close(ctx); }
});
