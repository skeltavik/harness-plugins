import { installed } from "../lore/encoder.ts";
import { strict as assert } from "node:assert";
import { test } from "node:test";
import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx, withTicks, until } from "@earendil-works/pi-roam/v1";
import {
  builtInPlugin,
  owner,
  person,
  testServer,
  testHarness,
  TEST_MODEL_PROVIDER,
  within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage as answer, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { Personal, Turn } from "../lore/contract.ts";
import { Evaluation } from "../lore/evaluation.ts";
import { HeldThings, type HeldThing } from "@earendil-works/pi-roam/v1/worker/harness";
import { SkillsKind } from "@earendil-works/pi-roam/v1/prompt";
import { Brain } from "../auto-learn/contract.ts";
import { catalog } from "./catalog.ts";

// A scripted provider has one response queue. Drain background work before
// replacing that queue, except in explicit concurrency tests below.
async function drain(h: Awaited<ReturnType<typeof testHarness>>) {
  const { durable } = await h.harness(ctx);
  await durable.waitForIdle(within("foreground", ctx));
  const pending = (await durable.snapshot(Evaluation, ctx))?.pending;
  if (pending) await durable.waitForTask(pending.task, within("review", ctx));
  const doc = await durable.snapshot(Evaluation, ctx);
  assert.equal(doc?.pending, undefined);
  return doc;
}

test("Lore: learn without opening the app, recall with a fresh worker, review privately and stop", async (t) => {
  const { repo, plugins: paths } = await catalog(t);
  const plugins = [...paths, ...["environments", "prompt", "tools", "mentions"].map(builtInPlugin)];
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const principal = await owner(server, ctx);
    const second = await person(server, { name: "Second" }, ctx);
    const h = await testHarness(server, { plugins, settings: "agent thing" }, ctx);
    try {
      await server.host.root(
        async (scope) => {
          await assert.rejects(scope.get(Turn, { session: h.session }));

          const command = async (input: Record<string, string | number>) => {
            h.respond([
              answer([fauxToolCall("lore", input)], { stopReason: "toolUse" }),
              answer("ok"),
              answer("uncertain"),
            ]);
            assert.equal((await h.ask("Help with delivery", ctx)).status, "done");
            await drain(h);
            return h.results().at(-1)!.text;
          };

          const sample = {
            action: "save",
            name: "returns",
            kind: "skill",
            content: "Check when the first attempt was made.",
            description: "Investigate a return deadline",
            reason: "Timing matters",
            version: 0,
          };
          // First turn, before even holding the app's Personal endpoint.
          let prompt = "";
          h.respond([
            (input) => {
              prompt = JSON.stringify(input.messages.at(-1));
              return answer([fauxToolCall("lore", sample)], { stopReason: "toolUse" });
            },
            answer("ok"),
          ]);
          await h.ask("For future deliveries, check the first attempt.", ctx);
          assert.doesNotMatch(prompt, /Use relevant Lore lessons|"lessons"/);
          assert.match(h.results().at(-1)!.text, /saved/);
          const me = withTicks(await scope.get(Personal, {}), "review")!;
          const current = () => me.library.value;
          assert.equal(current().mode, "auto");
          assert.equal(current().revision, 1);
          assert.equal(current().drafts.length, 0);
          await until(me.library, (v) => !!v.active.length, within("first lesson", scope));
          const other = await testHarness(server, { plugins, settings: "agent thing" }, ctx);
          try {
            let prompt = "";
            other.respond([
              (input) => {
                prompt = JSON.stringify(input.messages.at(-1));
                return answer([fauxToolCall("lore", { action: "read", name: "returns", kind: "skill" })], {
                  stopReason: "toolUse",
                });
              },
              answer("ok"),
            ]);
            await other.ask("What is the return deadline?", ctx);
            assert.match(prompt, /Investigate a return deadline/);
            assert.doesNotMatch(prompt, /first attempt/);
            assert.match(other.results().at(-1)!.text, /first attempt/);
          } finally {
            await other.close(ctx);
          }
          const before = current().active[0];
          const correction = {
            ...sample,
            version: before.version,
            content: "Check the first attempt timestamp in the shop log.",
          };
          assert.match(await command(correction), /conflict/);
          h.respond([
            answer([fauxToolCall("lore", { action: "read", name: "returns", kind: "skill" })], {
              stopReason: "toolUse",
            }),
            answer([fauxToolCall("lore", correction)], { stopReason: "toolUse" }),
            answer("ok"),
          ]);
          await h.ask("Correction: the timestamp is in the shop log.", ctx);
          assert.match(h.results().at(-1)!.text, /saved/);
          await until(me.library, (v) => v.history.length === 1, within("recorded revision", scope));
          assert.equal(current().history[0].content, sample.content);
          assert.equal(
            await me.change({ revision: current().revision, action: "undo", id: before.id }, scope),
            "saved",
          );
          await until(me.library, (v) => v.active[0]?.content === sample.content, within("restored", scope));
          const skills = (await h.host.registry(HeldThings, ctx))
            .value!.things.get(SkillsKind.name)!
            .at(-1) as unknown as HeldThing<typeof SkillsKind>;
          const ref = await scope.get(SkillsKind.contract, { workspace: h.workspace, thing: skills.thing });
          await ref.set!({ project: false }, scope);
          await until(skills.ref.project!, (value) => value === false, within("skills off", scope));
          assert.doesNotMatch(await command({ action: "list" }), /Investigate a return deadline/);
          assert.match(await command(sample), /denied/);
          await ref.set!({ project: true }, scope);
          await until(skills.ref.project!, (value) => value === true, within("skills on", scope));
          await server.host.root(
            async (root) => {
              const theirs = withTicks(await root.get(Personal, {}), "review")!;
              assert.equal(theirs.library.value.active.length, 0);
              assert.equal(theirs.library.value.mode, "off");
            },
            ctx,
            { principal: second },
          );
          assert.equal(await me.change({ action: "mode", mode: "off", revision: current().revision }, scope), "saved");
          assert.match(await command({ action: "read", name: "returns", kind: "skill" }), /off/);
          assert.deepEqual(h.errors, []);
        },
        ctx,
        { principal },
      );
    } finally {
      await h.close(ctx);
    }
    assert.deepEqual(server.errors, []);
  } finally {
    await server.close(ctx);
  }
});

test("Lore: an explicit opt-out survives restart without visiting the app again", async (t) => {
  const { repo, plugins: paths } = await catalog(t);
  const plugins = [...paths, ...["environments", "prompt", "tools", "mentions"].map(builtInPlugin)];
  let server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const principal = await owner(server, ctx);
    await server.host.root(
      async (root) => {
        const me = withTicks(await root.get(Personal, {}), "review")!;
        assert.equal(me.library.value.mode, "auto");
        assert.equal(await me.change({ action: "mode", mode: "off", revision: 0 }, root), "saved");
      },
      ctx,
      { principal },
    );
    server = await server.restart(ctx);
    const h = await testHarness(server, { plugins, settings: "agent thing" }, ctx);
    try {
      let prompt = "";
      h.respond([
        (input) => {
          prompt = JSON.stringify(input.messages.at(-1));
          return answer(
            [
              fauxToolCall("lore", {
                action: "save",
                kind: "memory",
                name: "charts",
                description: "Chart layout",
                version: 0,
                content: "Use compact charts.",
                reason: "Preference",
              }),
            ],
            { stopReason: "toolUse" },
          );
        },
        answer("ok"),
      ]);
      await h.ask("Use compact charts.", ctx);
      assert.doesNotMatch(prompt, /Use relevant Lore lessons/);
      assert.match(h.results().at(-1)!.text, /off/);
    } finally {
      await h.close(ctx);
    }
    assert.deepEqual(server.errors, []);
  } finally {
    await server.close(ctx);
  }
});

test("Lore: optional batch import of previously approved notes without a second approval", async (t) => {
  const legacy = await catalog(t, true);
  const current = await catalog(t);
  const repo = legacy.repo;
  let server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const principal = await owner(server, ctx);
    await server.host.root(
      async (root) => {
        const old = withTicks(await root.get(Brain, {}), "review")!;
        assert(await old.change({ action: "add", text: "I prefer short examples.", revision: 0 }, root));
        await until(old.snapshot, (v) => v.nodes.length === 1, within("old note", root));
        const { id } = old.snapshot.value.nodes[0];
        assert(await old.change({ action: "approve", id, revision: old.snapshot.value.revision }, root));
        await until(old.snapshot, (v) => v.nodes[0]?.status === "approved", within("approved", root));
        assert(
          await old.change(
            { action: "add", text: "Do not migrate this pending note.", revision: old.snapshot.value.revision },
            root,
          ),
        );
      },
      ctx,
      { principal },
    );
    const file = join(repo, "package.json");
    const previous = await readFile(file, "utf8");
    await cp(join(current.repo, "roam/lore"), join(repo, "roam/lore"), { recursive: true });
    await cp(join(current.repo, "package.json"), file);
    server = await server.restart(ctx);
    await server.host.root(
      async (root) => {
        const me = withTicks(await root.get(Personal, {}), "review")!;
        assert.equal(me.legacy.value, 1);
        assert.equal(me.library.value.active.length, 0);
        assert.equal(me.library.value.mode, "auto");
        assert.equal(await me.change({ action: "import", revision: 0 }, root), "saved");
        await until(me.library, (v) => !!v.active.length, within("active import", root));
        assert.deepEqual(
          me.library.value.active.map((d) => d.content),
          ["I prefer short examples."],
        );
        assert.equal(me.library.value.drafts.length, 0);
        assert.equal(await me.change({ action: "import", revision: me.library.value.revision }, root), "unchanged");
      },
      ctx,
      { principal },
    );
    await writeFile(file, previous);
    server = await server.restart(ctx);
    await server.host.root(
      async (root) => {
        const old = withTicks(await root.get(Brain, {}), "review")!;
        assert.equal(old.snapshot.value.nodes.length, 2);
      },
      ctx,
      { principal },
    );
  } finally {
    await server.close(ctx);
  }
});

test("Lore: retrieve two older cases, compare and consolidate in a fresh session; restart and undo", async (t) => {
  const { repo, plugins: paths } = await catalog(t);
  const plugins = [...paths, ...["environments", "prompt", "tools", "mentions"].map(builtInPlugin)];
  let server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const start = () => testHarness(server, { plugins, settings: "agent thing" }, ctx);
  const create = (name: string, description: string, content: string) =>
    fauxToolCall("lore", {
      action: "save",
      kind: "reference",
      name,
      description,
      content,
      version: 0,
      reason: "Observed in testing.",
    });
  const compare = { action: "compare", kind: "reference", name: "sorting", other: "labels" };
  const merge = {
    ...compare,
    action: "merge",
    version: 1,
    otherVersion: 2,
    description: "Sorteer pakketjes met voorrang voor het etiket",
    content: "Sorteer op het vak, behalve bij een leesbaar etiket. Dan gaat het etiket voor.",
    reason: "Het etiket lost twijfel bij sorteren op.",
  };
  const call = (cmd: Record<string, string | number>) => answer([fauxToolCall("lore", cmd)], { stopReason: "toolUse" });
  try {
    const principal = await owner(server, ctx);
    const first = await start();
    try {
      first.respond([
        answer(
          [
            create("sorting", "Sorteer pakketjes", "Controleer het vak."),
            create("labels", "Etiket voor pakketjes", "Bij twijfel gaat het etiket voor."),
            ...Array.from({ length: 17 }, (_, i) => create(`data-${i}`, `Tabel ${i}`, `Gebruik kolom ${i}.`)),
          ],
          { stopReason: "toolUse" },
        ),
        answer("ok"),
      ]);
      await first.ask("Bewaar deze werkwijzen.", ctx);
      assert.equal(first.results().filter((r) => r.text.includes("saved")).length, 19);
    } finally {
      await first.close(ctx);
    }
    const h = await start();
    try {
      let prompt = "";
      h.respond([
        (input) => {
          prompt = JSON.stringify(input.messages.at(-1));
          return call(compare);
        },
        answer("ok"),
        answer("already_known"),
      ]);
      await h.ask("Hoe sorteer ik pakketjes?", ctx);
      await drain(h);
      assert.match(prompt, /Sorteer pakketjes/);
      assert.match(prompt, /Etiket voor pakketjes/);
      assert.match(prompt, /\\"compare\\":/);
      assert.doesNotMatch(prompt, /Controleer het vak|Bij twijfel gaat/);
      assert.match(h.results().at(-1)!.text, /Bij twijfel gaat/);
      assert.doesNotMatch(prompt, /Tabel/);
      for (const [question, matched] of [
        ["Doe dat maar.", true],
        ["What is the weather?", false],
        ["Go ahead.", false],
      ] as const) {
        h.respond([
          (input) => {
            prompt = JSON.stringify(input.messages.at(-1));
            return answer("OK");
          },
          answer("one_off"),
        ]);
        await h.ask(question, ctx);
        await drain(h);
        assert.equal(prompt.includes("Use relevant Lore lessons"), matched);
        assert.equal(prompt.includes("Sorteer pakketjes"), matched);
      }
      // A receipt from the preceding human run does not permit this merge.
      h.respond([call(merge), answer("ok"), answer("uncertain")]);
      await h.ask("Combineer ze.", ctx);
      await drain(h);
      assert.match(h.results().at(-1)!.text, /conflict/);
      h.respond([call(compare), call(merge), answer("ok")]);
      await h.ask("Vergelijk en combineer.", ctx);
      assert.match(h.results().at(-1)!.text, /saved/);
      h.respond([call({ action: "read", kind: "reference", name: "labels" }), answer("ok")]);
      await h.ask("Volg de oude verwijzing.", ctx);
      assert.match(h.results().at(-1)!.text, /behalve bij een leesbaar etiket/);
      assert.deepEqual(h.errors, []);
    } finally {
      await h.close(ctx);
    }
    server = await server.restart(ctx);
    await server.host.root(
      async (root) => {
        const me = withTicks(await root.get(Personal, {}), "review")!;
        const book = me.library.value;
        assert.equal(book.active.length, 18);
        assert.equal(book.history[0].absorbed?.name, "labels");
        assert.equal(
          await me.change({ revision: book.revision, id: book.active[0].id, action: "undo" }, root),
          "saved",
        );
        await until(me.library, (b) => b.active.length === 19, within("both sources restored", root));
        assert.deepEqual(
          me.library.value.active.slice(0, 2).map((row) => row.name),
          ["sorting", "labels"],
        );
      },
      ctx,
      { principal },
    );
    assert.deepEqual(server.errors, []);
  } finally {
    await server.close(ctx);
  }
});

test("Lore: mandatory run review, one read-only fallback, no made-up memories", async (t) => {
  const { repo, plugins: paths } = await catalog(t);
  const plugins = [...paths, ...["environments", "prompt", "tools", "mentions"].map(builtInPlugin)];
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const principal = await owner(server, ctx);
    const h = await testHarness(server, { plugins, settings: "agent thing" }, ctx);
    try {
      const finish = async (input: string) => {
        assert.equal((await h.ask(input, ctx)).status, "done");
        const doc = await drain(h);
        assert.equal(doc?.current, undefined);
        return doc?.last;
      };
      const call = (action: string, args = {}) =>
        answer([fauxToolCall("lore", { action, ...args })], { stopReason: "toolUse" });
      let calls = 0;
      const extra = () => {
        calls++;
        return answer("unexpected");
      };
      h.respond([call("skip", { why: "one_off" }), answer("Vier."), extra]);
      const first = await finish("Twee plus twee?");
      assert.equal(first?.result, "one_off");
      assert.equal(first.source, "agent");
      assert.equal(calls, 0);
      await h.restart(ctx);
      assert.deepEqual((await (await h.harness(ctx)).durable.snapshot(Evaluation, ctx))?.last, first);
      let seen = "";
      h.respond([
        call("status"),
        answer("Ja."),
        (request) => {
          calls++;
          seen = JSON.stringify(request.messages);
          return answer("candidate");
        },
        extra,
      ]);
      const next = await finish("Ik werk graag op papier.");
      assert.match(h.results().at(-1)!.text, /one_off/);
      assert.equal(next?.result, "candidate");
      assert.equal(next.source, "review");
      assert.notEqual(next.first, first.first);
      assert.equal(calls, 1);
      assert.match(seen, /op papier/);
      assert.match(seen, /Ja\./);
      assert.doesNotMatch(seen, /Twee plus|\"source\"|Vier\.|sender|toolResult/);
      h.respond([
        call("skip"),
        answer("OK"),
        () => {
          calls++;
          return answer("save my notes");
        },
        extra,
      ]);
      assert.equal((await finish("Hallo"))?.result, "failed");
      assert.match(h.results().at(-1)!.text, /invalid/);
      assert.equal(calls, 2);
      h.respond([
        call("save", { kind: "memory", name: "unknown", version: 45 }),
        answer("OK"),
        answer("uncertain"),
        extra,
      ]);
      assert.equal((await finish("Correctie?"))?.result, "uncertain");
      assert.match(h.results().at(-1)!.text, /conflict/);
      h.respond([answer("OK"), extra]);
      assert.equal((await finish("My password is fictional."))?.result, "private");
      h.respond([answer("OK"), answer("oops", { stopReason: "error" }), extra]);
      assert.equal((await finish("Test the fallback"))?.result, "failed");
      assert.equal(calls, 2);
      h.respond([call("skip", { why: "one_off" }), call("list"), answer("OK"), answer("already_known"), extra]);
      assert.equal((await finish("Any other details?"))?.result, "already_known");
      h.respond([
        answer([fauxToolCall("goal", { action: "start", objective: "Check" })], { stopReason: "toolUse" }),
        answer("partial"),
        answer([fauxToolCall("goal", { action: "complete" })], { stopReason: "toolUse" }),
        answer("Verified."),
        answer("one_off"),
        extra,
      ]);
      assert.equal((await finish("Start the goal"))?.result, "one_off");
      const started = Promise.withResolvers<void>();
      h.respond([
        answer("OK"),
        async (_input, options) => {
          started.resolve();
          await new Promise<void>((resolve) =>
            options?.signal?.addEventListener("abort", () => resolve(), { once: true }),
          );
          return answer("one_off");
        },
        extra,
      ]);
      await h.ask("Restart while evaluating", ctx);
      await started.promise;
      await h.restart(ctx);
      const { durable } = await h.harness(ctx);
      await drain(h);
      assert.equal((await durable.snapshot(Evaluation, ctx))?.last?.result, "interrupted");
      assert.equal(calls, 2);
      await server.host.root(
        async (root) => {
          const me = withTicks(await root.get(Personal, {}), "review")!;
          assert.equal(me.library.value.revision, 0);
          assert.deepEqual(me.library.value.active, []);
          assert.deepEqual(me.library.value.drafts, []);
          assert.equal(await me.change({ action: "mode", mode: "suggest", revision: 0 }, root), "saved");
          h.respond([
            call("save", {
              kind: "memory",
              name: "paper",
              version: 0,
              description: "Paper",
              reason: "Preference",
              content: "I prefer paper.",
            }),
            answer("OK"),
            extra,
          ]);
          const draft = await finish("On paper please.");
          assert.equal(draft?.result, "draft");
          assert.equal(draft.source, "agent");
          assert.equal(me.library.value.active.length, 0);
          assert.equal(me.library.value.drafts.length, 1);
          assert.equal(
            await me.change({ action: "mode", mode: "off", revision: me.library.value.revision }, root),
            "saved",
          );
          h.respond([call("skip", { why: "opt_out" }), answer("Bye"), extra]);
          assert.deepEqual(await finish("Stop"), draft);
          assert.match(h.results().at(-1)!.text, /off/);
          assert.equal(calls, 2);
        },
        ctx,
        { principal },
      );
      assert.deepEqual(h.errors, []);
    } finally {
      await h.close(ctx);
    }
    assert.deepEqual(server.errors, []);
  } finally {
    await server.close(ctx);
  }
});

test("Lore: pending reviews do not block later turns, run serially and cannot overwrite a newer decision", async (t) => {
  const { repo, plugins } = await catalog(t);
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const h = await testHarness(server, { plugins, settings: "agent thing" }, ctx);
    const release = Promise.withResolvers<void>();
    try {
      const { durable } = await h.harness(ctx);
      const started = Promise.withResolvers<void>();
      const reviews: string[] = [];
      const first = async () => {
        reviews.push("first");
        started.resolve();
        await release.promise;
        return answer("candidate");
      };
      const second = () => {
        reviews.push("second");
        return answer("one_off");
      };
      h.respond([
        answer("A"),
        first,
        answer("B"),
        answer(
          [fauxToolCall("lore", { action: "status" }), fauxToolCall("lore", { action: "skip", why: "uncertain" })],
          { stopReason: "toolUse" },
        ),
        answer("C"),
        second,
      ]);
      assert.equal((await h.ask("First task", ctx)).status, "done");
      await started.promise;
      await durable.waitForIdle(within("not blocked", ctx));
      const a = (await durable.snapshot(Evaluation, ctx))?.pending;
      assert.ok(a);
      assert.equal((await h.ask("Second task", within("next input", ctx))).status, "done");
      await durable.waitForIdle(within("second ready", ctx));
      const b = (await durable.snapshot(Evaluation, ctx))?.pending;
      assert.ok(b && b.first > a.first);
      await h.ask("Third task", ctx);
      await durable.waitForIdle(within("third ready", ctx));
      assert.match(h.results().at(-2)!.text, /pending/);
      const newest = (await durable.snapshot(Evaluation, ctx))?.last;
      assert.equal(newest?.result, "uncertain");
      assert.deepEqual(reviews, ["first"]);
      release.resolve();
      const doc = await drain(h);
      assert.deepEqual(reviews, ["first", "second"]);
      assert.deepEqual(doc?.last, newest);
      assert.deepEqual(h.errors, []);
    } finally {
      release.resolve();
      await h.close(ctx);
    }
  } finally {
    await server.close(ctx);
  }
});

test("Lore: queued reviews recheck consent and never send a second request after Off", async (t) => {
  const { repo, plugins } = await catalog(t);
  const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  try {
    const principal = await owner(server, ctx);
    const h = await testHarness(server, { plugins, settings: "agent thing" }, ctx);
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    try {
      const { durable } = await h.harness(ctx);
      let calls = 0;
      h.respond([
        answer("A"),
        async () => {
          calls++;
          started.resolve();
          await release.promise;
          return answer("one_off");
        },
        answer("B"),
        () => {
          calls++;
          return answer("candidate");
        },
      ]);
      await h.ask("First", ctx);
      await started.promise;
      await h.ask("Second", ctx);
      await durable.waitForIdle(within("both answered", ctx));
      await server.host.root(
        async (root) => {
          const me = withTicks(await root.get(Personal, {}), "review")!;
          assert.equal(await me.change({ action: "mode", mode: "off", revision: 0 }, root), "saved");
        },
        ctx,
        { principal },
      );
      release.resolve();
      await drain(h);
      assert.equal(calls, 1);
      assert.deepEqual(h.errors, []);
    } finally {
      release.resolve();
      await h.close(ctx);
    }
  } finally {
    await server.close(ctx);
  }
});

if (installed())
  test("Lore: installed model connects screened cross-language questions to descriptions via the worker", async (t) => {
    const { repo, plugins: paths } = await catalog(t);
    const plugins = [...paths, ...["environments", "prompt", "tools", "mentions"].map(builtInPlugin)];
    const server = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
    try {
      const h = await testHarness(server, { plugins, settings: "agent thing" }, ctx);
      try {
        const description = "Book train tickets with a window seat.";
        h.respond([
          answer(
            [
              fauxToolCall("lore", {
                action: "save",
                name: "seat",
                kind: "memory",
                version: 0,
                description,
                content: "Pick a window when booking rail travel.",
                reason: "Explicit preference.",
              }),
            ],
            { stopReason: "toolUse" },
          ),
          answer("OK"),
        ]);
        await h.ask("Remember my seating preference.", ctx);
        await drain(h);
        assert.match(h.results().at(-1)!.text, /saved/);
        for (const [question, expected] of [
          ["Waar zit ik graag als ik met de spoorwegen reis?", true],
          ["My password is fictional.", false],
        ] as const) {
          let prompt = "";
          h.respond([
            (input) => {
              prompt = JSON.stringify(input.messages.at(-1));
              return answer([fauxToolCall("lore", { action: "skip", why: "one_off" })], { stopReason: "toolUse" });
            },
            answer("OK"),
          ]);
          await h.ask(question, ctx);
          await drain(h);
          assert.equal(prompt.includes(description), expected);
          assert.doesNotMatch(prompt, /Pick a window/);
        }
        assert.deepEqual(h.errors, []);
      } finally {
        await h.close(ctx);
      }
    } finally {
      await server.close(ctx);
    }
  });
