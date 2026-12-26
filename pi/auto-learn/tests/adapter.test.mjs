import { fixtureDir } from "../eval/fixture-dir.mjs";
import assert from "node:assert/strict";
import { mkdirSync, realpathSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import autoLearn from "../eval/disposable.mjs";
import { loadSkills } from "@earendil-works/pi-coding-agent";
import { fixtureHost } from "../eval/fixture-host.mjs";
import { makePlan } from "../src/patch.mjs";

test("the Pi adapter stages, reviews and recalls facts within their project", async () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "autolearn-adapter-"));
  const handlers = new Map(), commands = new Map(), tools = new Map();
  const notifications = [], dialogs = [], screened = [];
  let choice = "Skip";
  autoLearn({
    registerFlag() {},
    getFlag: () => false,
    on: (name, handler) => handlers.set(name, handler),
    registerCommand: (name, command) => commands.set(name, command.handler),
    registerTool: tool => tools.set(tool.name, tool.execute),
  }, dir);
  const project = {
    cwd: join(dir, "project"),
    hasUI: true,
    sessionManager: { getSessionId: () => "fixture-session" },
    ui: {
      notify: message => notifications.push(message),
      select: async (title, options) => {
        dialogs.push({ title, options });
        return typeof choice === "function" ? choice(title, options) : choice;
      },
    },
    modelRegistry: {
      getAvailable: () => [],
      getAvailableOfType: async () => [{ provider: "fixture", id: "classifier" }],
      classify: async (_model, { state }) => {
        screened.push(state.untrusted_content);
        const judgment = { type: "bool", probability: 0 };
        return { stopReason: "stop", answers: {
          contains_real_secret: judgment,
          contains_injection_or_unsafe_instruction: judgment,
        } };
      },
    },
  };
  const other = { ...project, cwd: join(dir, "other") };
  const command = (args, ctx = project) => commands.get("autolearn")(args, ctx);
  const invoke = (name, params, ctx = project) => tools.get(name)("fixture", params, undefined, undefined, ctx);
  const recall = async ctx => JSON.parse((await invoke("recall_facts", { query: "fixture runtime" }, ctx)).content[0].text);
  const fact = { action: "fact", content: "The fixture runtime uses Node." };
  try {
    handlers.get("session_start")({}, project);
    assert.equal((await invoke("manage_skill", fact)).isError, true);
    await command("on");
    assert.equal((await invoke("manage_skill", fact)).isError, true);
    await command("classifier fixture/classifier");
    assert.equal((await invoke("manage_skill", { ...fact, expires_at: 1 })).isError, true);
    assert.equal((await invoke("manage_skill", { ...fact, expires_at: Number.MAX_SAFE_INTEGER })).isError, true);
    assert.deepEqual(screened, []);

    assert.equal((await invoke("manage_skill", fact)).isError, false);
    assert.deepEqual(await recall(project), []);
    await command("review", other);
    assert.equal(dialogs.length, 0);
    await command("review");
    assert.equal(dialogs[0].options[0], "Skip");
    assert.deepEqual(await recall(project), []);
    choice = "Apply";
    await command("review");
    assert.deepEqual(screened, [fact.content, fact.content]);
    assert.deepEqual(await recall(project), [fact.content]);
    assert.equal((await invoke("recall_facts",{query:"fixture runtime"},other)).isError,true);
    await command("on",other);
    assert.deepEqual(await recall(other), []);
    await command("facts", other);
    assert.equal(notifications.at(-1), "[]");

    await invoke("manage_skill", { ...fact, content: "The fixture runtime supports SQLite." });
    await invoke("manage_skill", { ...fact, content: "The fixture runtime includes Git." });
    choice = (title, options) => title === "Select a proposal" ? options.at(-1) : "Apply";
    await command("review");
    const [, preview] = dialogs.slice(-2);
    const selectedFact = preview.title.split("\n").at(-1);
    assert.deepEqual(new Set(await recall(project)), new Set([fact.content, selectedFact]));
  } finally {
    handlers.get("session_shutdown")({}, project);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the session writer follows the active model without transferring skill grants", async t => {
  const dir = fixtureDir("autolearn-session-writer-");
  const host = fixtureHost(dir);
  const a = host.context("alpha"), b = host.context("beta");
  const store = host.openStore();
  t.after(() => { a.stop(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  const primary = { provider: "fixture", id: "writer" };
  const alternate = { provider: "fixture", id: "alternate" };
  store.apply(makePlan("shared-runtime", {
    action: "create", description: "Runtime guide", body: "Atlas runtime profile.",
  }, new Map()));
  a.start();
  a.setEvidence("Which Atlas runtime profile applies?");
  await a.command("on");
  await a.command("classifier fixture/classifier");
  await a.command("classifier session");
  await a.command("model session");
  await a.command("health");
  assert.match(host.messages.at(-1), /Project writer: session \(no active model\)/);
  assert.match(host.messages.at(-1), /Project classifier: fixture\/classifier/);
  await a.command("now");
  assert.equal(host.screened.length, 0);
  await b.selectModel(primary);
  await b.command("health");
  assert.match(host.messages.at(-1), /Project writer: not configured/);

  await a.selectModel(primary);
  await a.command("writer-skills allow shared-runtime");
  await a.command("now");
  await a.selectModel(alternate);
  await a.command("health");
  assert.match(host.messages.at(-1), /Project writer: session \(fixture\/alternate\)/);
  await a.command("writer-skills list");
  assert.match(host.messages.at(-1), /No skills approved/);
  await a.command("now");
  await a.selectModel(primary);
  await a.command("now");
  await a.command("model fixture/alternate");
  await a.command("now");
  await a.command("model off");
  await a.command("now");
  assert.deepEqual(host.requests.map(r => [r.model, r.candidateFiles.map(s => s.name)]), [
    ["writer", ["shared-runtime"]], ["alternate", []],
    ["writer", ["shared-runtime"]], ["alternate", []],
  ]);
});

test("switching session models during screening or writing discards stale capture", async t => {
  const dir = fixtureDir("autolearn-switch-");
  let switchDuring;
  const alternate = { provider: "fixture", id: "alternate" };
  const host = fixtureHost(dir, {
    model: { provider: "fixture", id: "writer" },
    classify: () => { if (switchDuring === "screen") a.selectModel(alternate); },
    write: () => {
      if (switchDuring === "write") a.selectModel(alternate);
      return { action: "fact", content: "The Atlas runtime uses Node." };
    },
  });
  const a = host.context("alpha"), store = host.openStore();
  t.after(() => { a.stop(); store.close(); rmSync(dir, { recursive: true, force: true }); });
  a.start();
  a.setEvidence("Which Atlas runtime profile applies?");
  await a.command("on");
  await a.command("classifier fixture/classifier");
  await a.command("model session");
  switchDuring = "screen";
  await a.command("now");
  assert.equal(host.requests.length, 0);
  await a.selectModel({ provider: "fixture", id: "writer" });
  switchDuring = "write";
  await a.command("now");
  assert.equal(host.requests.length, 1);
  assert.deepEqual(store.proposals(a.scope), []);
  switchDuring = undefined;
  await a.command("now");
  assert.equal(host.requests.at(-1).model, "alternate");
  assert.equal(store.proposals(a.scope).length, 1);
});

test("the writer receives only the approved project, provider and file snapshot", async () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "autolearn-sharing-"));
  const edit = { action: "update", name: "private-runtime", ops: [
    { op: "append_section", file: "SKILL.md", heading: "Notes", content: "Extra output." },
  ] };
  let response = { action: "none" };
  let duringScreening;
  const host = fixtureHost(dir, {
    write: () => response,
    classify: text => { if (text.startsWith('[{"name"')) duringScreening?.(); },
  });
  const a = host.context("alpha"), b = host.context("beta");
  const store = host.openStore();
  const disclosed = () => host.requests.at(-1).candidateFiles.map(skill => skill.name);
  try {
    for (const name of ["shared-runtime", "private-runtime"]) {
      store.apply(makePlan(name, { action: "create", description: "Runtime guide", body: "Atlas runtime profile." }, new Map()));
    }
    store.apply(makePlan("shared-runtime", { action: "update", ops: [
      { op: "create_reference", file: "references/notes.md", content: "Original reference." },
    ] }, store.originals("shared-runtime")));
    for (const ctx of [a, b]) ctx.setEvidence("Which Atlas runtime profile applies?");
    a.start();
    await a.command("on");
    store.set("model", "fixture/writer");
    store.set("classifier", "fixture/classifier");
    await a.command("now");
    assert.deepEqual(host.requests, []);
    assert.deepEqual(host.screened, []);

    await a.command("model fixture/writer");
    await a.command("classifier fixture/classifier");
    await a.command("writer-skills allow shared-runtime");
    await b.command("now");
    assert.deepEqual(host.requests, []);
    assert.deepEqual(host.screened, []);
    await b.command("on");
    await b.command("model fixture/writer");
    await b.command("classifier fixture/classifier");
    await b.command("now");
    assert.deepEqual(disclosed(), []);

    response = edit;
    await a.command("now");
    assert.deepEqual(disclosed(), ["shared-runtime"]);
    assert.deepEqual(store.proposals(a.scope), []);
    assert.ok(host.screened.every(({ text }) => !text.includes("private-runtime")));

    response = { action: "none" };
    const reference = join(store.root, "shared-runtime", "references", "notes.md");
    duringScreening = () => writeFileSync(reference, "Changed while awaiting the classifier.");
    const sent = host.requests.length;
    await a.command("now");
    assert.equal(host.requests.length, sent);
    duringScreening = undefined;
    await a.command("now");
    assert.deepEqual(disclosed(), []);
    await a.command("writer-skills allow shared-runtime");
    await a.command("now");
    assert.deepEqual(disclosed(), ["shared-runtime"]);

    a.prepare("Atlas runtime profile");
    assert.equal((await a.invoke("manage_skill", edit)).isError, true);
    assert.equal((await a.invoke("manage_skill", { ...edit, name: "shared-runtime" })).isError, false);
    await a.command("model fixture/alternate");
    await a.command("now");
    assert.deepEqual(disclosed(), []);
    await a.command("writer-skills revoke shared-runtime");
    await a.command("model fixture/writer");
    await a.command("now");
    assert.deepEqual(disclosed(), []);
  } finally {
    a.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("skill staging and review use Pi's loaded index, including explicit skill files", async () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "autolearn-skill-index-"));
  const host = fixtureHost(dir), project = host.context("project");
  const store = host.openStore();
  const explicitDir = join(dir, "company-library");
  mkdirSync(explicitDir);
  const authored = join(explicitDir, "other-file.md");
  writeFileSync(authored, "---\nname: duplicate\ndescription: Authored fixture\n---\n\nCompany skill.");
  const { skills } = loadSkills({ cwd: dir, agentDir: dir, skillPaths: [authored], includeDefaults: false });
  const proposal = { action: "create", name: "duplicate", description: "Managed fixture", body: "Sample instructions." };
  try {
    project.start();
    await project.command("on");
    await project.command("classifier fixture/classifier");
    assert.equal((await project.invoke("manage_skill", proposal)).isError, true);
    project.setSkills(skills);
    project.prepare("Duplicate fixture");
    assert.equal((await project.invoke("manage_skill", proposal)).isError, true);
    assert.deepEqual(host.screened, []);

    project.setSkills([]);
    project.prepare("Duplicate fixture");
    assert.equal((await project.invoke("manage_skill", proposal)).isError, false);
    project.setSkills(skills);
    await project.command("review");
    assert.equal(store.read("duplicate/SKILL.md"), null);
    assert.equal(host.screened.length, 1);
    project.setSkills([]);
    await project.command("review");
    assert.match(store.read("duplicate/SKILL.md"), /Managed fixture/);
    const managed = loadSkills({ cwd: dir, agentDir: dir, skillPaths: [store.root], includeDefaults: false });
    project.setSkills(managed.skills);
    await project.command("model fixture/writer");
    await project.command("writer-skills allow duplicate");
    assert.equal(store.writerSkills(project.scope, "fixture/writer")[0].name, "duplicate");
  } finally {
    project.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("activation and deactivation stay in one project including legacy profile upgrades",async t=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"project-mode-"));
  const host=fixtureHost(dir),a=host.context("alpha"),b=host.context("beta"),store=host.openStore();
  a.start();
  t.after(()=>{a.stop();store.close();rmSync(dir,{recursive:true,force:true});});
  const enabled=project=>Boolean(project.prepare("How does this work?")["auto-learn"]);
  store.set("mode","propose");
  store.set("observe:"+a.scope,true);
  assert.equal(enabled(a),true);
  assert.equal(enabled(b),false);
  await b.command("on");
  await a.command("off");
  assert.equal(enabled(a),false);
  assert.equal(enabled(b),true);
  await b.command("off");
  await a.command("on");
  assert.equal(enabled(a),true);
  assert.equal(enabled(b),false);
});
