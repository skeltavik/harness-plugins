import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
import { HeldThings, type HeldThing, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { MyPreferences } from "@earendil-works/pi-roam/v1/preferences";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import type { ConversationView, LiveState } from "@earendil-works/pi-roam/v1/web";
import { PREDICTION_DELAY_MS } from "../../pi/next-prompt/src/suggestion.ts";
import { Mode, Suggestions } from "../next-prompt/contract.ts";
import { AccountLimits } from "../nerd-footer/contract.ts";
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

test("Roam catalog: isolated skills, switches, provider access and opt-in predictions", async testCase => {
  // Test a runtime checkout, without the development SDK's own built-in plugins under node_modules.
  const repo = await mkdtemp(join(tmpdir(), "harness-roam-"));
  testCase.after(() => rm(repo, { recursive: true, force: true }));
  const manifest = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
  for (const file of [
    "package.json", "roam/package.json", ...manifest.chord.plugins,
    "pi/dynamic-context/src/core.ts", "pi/codex-web-search/src/core.ts", "pi/next-prompt/src/suggestion.ts",
  ]) {
    await cp(join(source, file), join(repo, file), { recursive: true });
  }
  const plugins = [
    ...manifest.chord.plugins.map((path: string) => join(repo, path)),
    ...["environments", "prompt", "tools", "mentions"].map(builtInPlugin),
  ];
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
      const h = await testHarness(t, { plugins, settings: "agent thing", location: { machine, folder } }, ctx);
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
    b.respond([
      fauxAssistantMessage([fauxToolCall("web_search", { query: "Pi Roam" })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText("No connection.")]),
    ]);
    await b.ask("Search the public web.", ctx);
    assert.match(b.results().at(-1)!.text, /Use of an OpenAI Codex model provider/);
    const settings = (await b.host.registry(SessionSettings, ctx)).value;
    assert.ok(settings?.known);
    const { main: conversation, model } = settings;
    assert.ok(model);
    // Finish the in-process harness before routing to this session's server-managed worker.
    // The test provider still belongs to the session; its default scripted reply is "ok".
    await b.close(ctx);
    sessions.splice(sessions.indexOf(b), 1);
    await t.host.root(async scope => {
      const session = b.session;
      const limits = await scope.get(AccountLimits, { session });
      const usage = await limits.read({ provider: model.provider }, scope);
      assert.notEqual(usage.status, "ready");
      assert.deepEqual(usage.meters, []);
      assert.equal(usage.offer, undefined);
      const pref = await scope.get(MyPreferences, { key: Mode.name });
      assert.equal(pref.current.value.value, "off");
      const target = { session, conversation };
      const predictions = await scope.get(Suggestions, target);
      const agent = await scope.get(AgentConversation, target);
      await agent.submit!({ parts: ["Add tests."], whenBusy: "followUp", requestId: "ask" }, scope);
      const view = await until(agent.view!, value => {
        const feed = value as ConversationView | null;
        return !!feed && !(feed.docs["pi.live"] as LiveState)?.run && feed.entries.at(-1)?.kind === "pi.assistant";
      }, within("model answer", scope)) as ConversationView;
      const request = { answer: view.entries.at(-1)!.id, model };
      assert.equal(await predictions.predict(request, scope), null);
      await pref.set({ version: Mode.version, value: "session" }, scope);
      await new Promise(resolve => setTimeout(resolve, PREDICTION_DELAY_MS));
      assert.equal(await predictions.predict(request, scope), "ok");
      assert.equal(await predictions.predict(request, scope), null);
    }, ctx, { principal });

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
