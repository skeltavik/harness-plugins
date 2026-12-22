import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as ctx, type FolderPath, until } from "@earendil-works/pi-roam/v1";
import { ThisDevice, type MachineId } from "@earendil-works/pi-roam/v1/environments";
import { SkillsKind } from "@earendil-works/pi-roam/v1/prompt";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { builtInPlugin, owner, testHarness, TEST_MODEL_PROVIDER, testServer, type TestHarness, within } from "@earendil-works/pi-roam/v1/testing";
import { CodingToolsKind } from "@earendil-works/pi-roam/v1/tools";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { HeldThings, type HeldThing } from "@earendil-works/pi-roam/v1/worker/harness";
import { Tools } from "../dynamic-context/contract.ts";

const source = fileURLToPath(new URL("../../", import.meta.url));

async function ask(h: TestHarness, name: string) {
  h.respond([
    fauxAssistantMessage([fauxToolCall("load_skill", { name })], { stopReason: "toolUse" }),
    fauxAssistantMessage([fauxText("Done.")]),
  ]);
  assert.equal((await h.ask("Load a skill.", ctx)).status, "done");
  return h.results().at(-1)!;
}

test("isolated project skills, live switches, nested read and worker restart", async testCase => {
  // Test a runtime checkout, without the development SDK's own built-in plugins under node_modules.
  const repo = await mkdtemp(join(tmpdir(), "harness-roam-"));
  testCase.after(() => rm(repo, { recursive: true, force: true }));
  for (const file of ["package.json", "roam/package.json", "roam/dynamic-context", "pi/dynamic-context/src/core.ts"]) {
    await cp(join(source, file), join(repo, file), { recursive: true });
  }
  const root = join(repo, "roam/dynamic-context");
  const plugins = [root, ...["environments", "prompt", "tools", "mentions"].map(builtInPlugin)];
  const t = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, ctx);
  const sessions: TestHarness[] = [];
  try {
    const machine = await t.host.root(async scope => {
      const one = await scope.get(OneThing, { kind: ThisDevice.name });
      return await until(one.thing, id => id !== "", within("This device", scope)) as MachineId;
    }, ctx);
    async function project(id: string) {
      const folder = join(t.home, id) as FolderPath;
      for (const name of ["example", "hidden"]) {
        const dir = join(folder, ".pi/skills", name);
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "SKILL.md"), [
          "---", `name: ${name}`, "description: Read docs. More text.",
          `disable-model-invocation: ${name === "hidden"}`, "---", `BODY_${id}_${name}`,
        ].join("\n"));
      }
      const h = await testHarness(t, { plugins, location: { machine, folder } }, ctx);
      sessions.push(h);
      return h;
    }
    const a = await project("first");
    const b = await project("second");
    const [first, second] = await Promise.all([ask(a, "example"), ask(b, "example")]);
    assert.match(first.text, /BODY_first_example/);
    assert.match(second.text, /BODY_second_example/);
    const prompt = a.sections().get("skills") ?? "";
    assert.match(prompt, /example: Read docs\./);
    assert.doesNotMatch(prompt, /More text|hidden|SKILL.md/);
    assert.equal((await ask(a, "hidden")).isError, true);
    assert.equal((await ask(a, "/example/SKILL.md")).isError, true);
    await a.restart(ctx);
    assert.match((await ask(a, "example")).text, /BODY_first_example/);

    const principal = await owner(t, ctx);
    const holding = (await a.host.registry(HeldThings, ctx)).value!;
    const coding = holding.things.get(CodingToolsKind.name)!.at(-1) as unknown as HeldThing<typeof CodingToolsKind>;
    const dynamic = holding.things.get(Tools.name)!.at(-1) as unknown as HeldThing<typeof Tools>;
    const skills = holding.things.get(SkillsKind.name)!.at(-1) as unknown as HeldThing<typeof SkillsKind>;
    async function projectSkills(on: boolean) {
      await t.host.root(async scope => {
        const ref = await scope.get(SkillsKind.contract, { workspace: a.workspace, thing: skills.thing });
        await ref.set!({ project: on }, scope);
      }, ctx, { principal });
      await until(skills.ref.project!, value => value === on, within("project skills", ctx));
    }
    await projectSkills(false);
    assert.equal((await ask(a, "example")).isError, true);
    assert.equal(a.sections().has("skills"), false);
    await projectSkills(true);
    assert.match((await ask(a, "example")).text, /BODY_first_example/);

    async function read(on: boolean) {
      await t.host.root(async scope => {
        const ref = await scope.get(CodingToolsKind.contract, { workspace: a.workspace, thing: coding.thing });
        await ref.switchTool!({ tool: "read", on }, scope);
      }, ctx, { principal });
      await until(coding.ref.disabled!, off => off.includes("read") !== on, within("read switch", ctx));
    }
    await read(false);
    assert.equal((await ask(a, "example")).isError, true);
    assert.match(a.sections().get("skills")!, /<available_skills>/);
    await read(true);
    assert.match((await ask(a, "example")).text, /BODY_first_example/);
    await t.host.root(async scope => {
      const ref = await scope.get(Tools.contract, { workspace: a.workspace, thing: dynamic.thing });
      await ref.switchTool!({ tool: "load_skill", on: false }, scope);
    }, ctx, { principal });
    await until(dynamic.ref.disabled!, off => off.includes("load_skill"), within("loader switch", ctx));
    assert.equal((await ask(a, "example")).isError, true);
    assert.match(a.sections().get("skills")!, /<available_skills>/);
    for (const h of sessions) assert.deepEqual(h.errors, []);
    assert.deepEqual(t.errors, []);
  } finally {
    try { await Promise.all(sessions.map(h => h.close(ctx))); } finally { await t.close(ctx); }
  }
});
