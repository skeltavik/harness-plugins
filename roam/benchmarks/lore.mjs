// Run with node --import @earendil-works/pi-roam/v1/testing/register benchmarks/lore.mjs
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { testHarness, TEST_MODEL_PROVIDER, testServer, builtInPlugin } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage as reply, fauxToolCall as tool } from "@earendil-works/pi-roam/v1/worker";
import { catalog } from "../test/catalog.ts";
import { Evaluation } from "../lore/evaluation.ts";
import { RecallIndex } from "../lore/recall.ts";
import { agent, empty } from "../lore/library.ts";

const median = (xs) => +xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)].toFixed(3);
const report = { latencyMs: 200, turns: [], search: [] };
for (const size of [1500, 5500]) {
  const book = empty();
  book.mode = "auto";
  book.active = Array.from({ length: 100 }, (_, i) => ({
    id: String(i),
    kind: "skill",
    name: "sample-" + i,
    description: "Sample procedure number " + i,
    reason: "A correction",
    content:
      "Practical guidance on deliveries in the city, with examples and details. ".repeat(Math.floor(size / 73)) + i,
    scope: "place:1",
    workspace: "test",
    version: i + 1,
    at: i,
    original: true,
  }));
  const focus = ["practical", "deliveries", "city", "details"];
  const place = { scope: "place:1", workspace: "test" };
  const cache = new RecallIndex();
  for (const path of ["full", "rerank", "repeat"]) {
    const times = [];
    let last;
    for (let i = 0; i < 60; i++) {
      const words = path === "rerank" ? [...focus, `term${i}`] : focus;
      const start = performance.now();
      last = agent(
        book,
        place,
        { action: "list" },
        Date.now(),
        words,
        path === "full" ? undefined : cache,
        last?.token,
      );
      if (i >= 10) times.push(performance.now() - start);
    }
    report.search.push({
      path,
      characters: size,
      medianMs: median(times),
      responseBytes: Buffer.byteLength(JSON.stringify(last)),
    });
  }
}
let cleanup;
const { repo, plugins } = await catalog({ after: (f) => (cleanup = f) });
const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
try {
  const h = await testHarness(
    server,
    {
      plugins: [
        ...plugins.filter((p) => p.endsWith("/lore") || p.endsWith("/goal")),
        ...["environments", "prompt", "tools", "mentions"].map(builtInPlugin),
      ],
      settings: "agent thing",
    },
    ctx,
  );
  try {
    const { durable } = await h.harness(ctx);
    for (const path of ["explicit-skip", "automatic"]) {
      const samples = [];
      for (let i = 0; i < 6; i++) {
        let calls = 0,
          guideBytes = 0;
        const step =
          (message) =>
          async ({ messages }) => {
            calls++;
            const text = messages.at(-1)?.content;
            if (typeof text === "string" && text.includes('name="Lore"')) guideBytes += Buffer.byteLength(text);
            await delay(report.latencyMs);
            return message;
          };
        const explicit = path === "explicit-skip";
        h.respond(
          explicit
            ? [
                step(reply([tool("lore", { action: "skip", why: "one_off" })], { stopReason: "toolUse" })),
                step(reply("Four.")),
              ]
            : [step(reply("Four.")), step(reply("one_off"))],
        );
        const start = performance.now();
        assert.equal((await h.ask("What is two plus two?", ctx)).status, "done");
        const answer = performance.now() - start;
        await durable.waitForIdle(ctx);
        const idle = performance.now() - start;
        const pending = (await durable.snapshot(Evaluation, ctx))?.pending;
        if (pending) await durable.waitForTask(pending.task, ctx);
        const complete = performance.now() - start;
        assert.equal((await durable.snapshot(Evaluation, ctx)).last.result, "one_off");
        assert.equal(calls, 2);
        if (i) samples.push({ answer, idle, complete, guideBytes, calls });
      }
      report.turns.push({
        path,
        ...Object.fromEntries(Object.keys(samples[0]).map((k) => [k, median(samples.map((r) => r[k]))])),
      });
    }
  } finally {
    await h.close(ctx);
  }
} finally {
  await server.close(ctx);
  await cleanup();
}
console.log(JSON.stringify(report, null, 2));
