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
import { HeldThings, type HeldThing } from "@earendil-works/pi-roam/v1/worker/harness";
import { SkillsKind } from "@earendil-works/pi-roam/v1/prompt";
import { Brain } from "../auto-learn/contract.ts";
import { catalog } from "./catalog.ts";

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
            h.respond([answer([fauxToolCall("lore", input)], { stopReason: "toolUse" }), answer("ok")]);
            assert.equal((await h.ask("Help with delivery", ctx)).status, "done");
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
          assert.match(prompt, /without asking for approval/);
          assert.ok(prompt.includes('\\"mode\\":\\"auto\\"'));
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
            await other.ask("Help me", ctx);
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
