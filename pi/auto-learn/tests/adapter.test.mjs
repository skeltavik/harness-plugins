import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import autoLearn from "../src/index.ts";

test("the Pi adapter stages, reviews and recalls facts within their project", async () => {
  const dir = mkdtempSync(join(tmpdir(), "autolearn-adapter-"));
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
