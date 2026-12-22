import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import { hash } from "../src/patch.mjs";
import { Store } from "../src/store.mjs";

test("Pi reload replaces direct and transitive JS helpers without losing project state", async t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "autolearn-reload-"));
  const cwd = join(dir, "project"), agentDir = join(dir, "agent"), src = join(dir, "src");
  const state = join(agentDir, "autolearn"), root = join(state, "managed-skills");
  const env = { PI_CODING_AGENT_DIR: agentDir, AUTOLEARN_HOME: state, AUTOLEARN_SKILLS_DIR: root };
  const previous = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  let session, store;
  t.after(() => {
    session?.dispose();
    store?.close();
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    rmSync(dir, { recursive: true, force: true });
  });
  Object.assign(process.env, env);
  mkdirSync(cwd);
  mkdirSync(agentDir);
  cpSync(new URL("../src/", import.meta.url), src, { recursive: true });
  // Use the real entry point at a stable path, not an inline SDK factory.
  // Instrument only the disposable copy. The second update changes a leaf alone.
  renameSync(join(src, "store.mjs"), join(src, "base-store.mjs"));
  const updateStore = version => writeFileSync(join(src, "store.mjs"), `
    import { Store as Base } from "./base-store.mjs";
    import { leaf } from "./leaf.mjs";
    export { validExpiry } from "./base-store.mjs";
    export class Store extends Base {
      reviewQueue(...args) {
        this.set("loaded", [${version}, leaf]);
        return super.reviewQueue(...args);
      }
      close() { this.set("closed", [${version}, leaf]); super.close(); }
    }
  `);
  const updateLeaf = version => writeFileSync(join(src, "leaf.mjs"), `export const leaf = ${version};`);
  updateStore(1);
  updateLeaf(1);
  store = new Store(state, root);
  const scope = "repo:" + hash(cwd);
  store.set("mode:" + scope, "propose");
  store.addFact({ scope, content: "The fixture uses queue seven.", source: "review:fixture" });
  const loader = new DefaultResourceLoader({
    cwd, agentDir, additionalExtensionPaths: [join(src, "index.ts")], disabledBuiltinExtensions: ["mcp"],
  });
  await loader.reload();
  assert.deepEqual(loader.getExtensions().errors, []);
  ({ session } = await createAgentSession({ cwd, agentDir, resourceLoader: loader, sessionManager: SessionManager.inMemory(cwd) }));
  const warnings = [];
  await session.bindExtensions({ mode: "tui", uiContext: {
    notify(message, level) { if (level === "warning" || level === "error") warnings.push(message); },
  } });
  assert.deepEqual(store.get("loaded"), [1, 1]);
  for (const [update, after] of [[updateStore, [2, 1]], [updateLeaf, [2, 2]]]) {
    const before = store.get("loaded");
    update(2);
    await session.reload();
    assert.deepEqual(loader.getExtensions().errors, []);
    assert.deepEqual(warnings, []);
    assert.deepEqual(store.get("closed"), before);
    assert.deepEqual(store.get("loaded"), after);
    assert.equal(store.get("mode:" + scope), "propose");
    const runner = session.extensionRunner;
    const recall = runner.getToolDefinition("recall_facts");
    const result = await recall.execute("fixture", { query: "queue seven" }, undefined, undefined, runner.createContext());
    assert.deepEqual(JSON.parse(result.content[0].text), ["The fixture uses queue seven."]);
  }
});
