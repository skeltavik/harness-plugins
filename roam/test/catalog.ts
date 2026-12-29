import { existsSync } from "node:fs";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { TestContext } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../../", import.meta.url));

export async function catalog(testCase: TestContext, legacy = false) {
  // Test a runtime checkout, without the development SDK's own built-in plugins under node_modules.
  const repo = await mkdtemp(join(tmpdir(), "harness-roam-"));
  testCase.after(() => rm(repo, { recursive: true, force: true }));
  const manifest = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
  // Auto-Learn is retained as a migration fixture, never part of the production plugin set.
  if (legacy) manifest.chord.plugins = manifest.chord.plugins.map((p: string) => p === "roam/lore" ? "roam/auto-learn" : p);
  for (const file of [
    "package.json", "roam/package.json", "roam/shared", ...(legacy ? [] : ["roam/auto-learn"]), ...manifest.chord.plugins,
    "pi/auto-learn/src/concepts.ts", "pi/auto-learn/src/knowledge.mjs", "pi/auto-learn/src/security.mjs",
    "pi/codex-compact/src/protocol.ts", "pi/dynamic-context/src/core.ts", "pi/codex-web-search/src/core.ts", "pi/next-prompt/src/suggestion.ts",
    "pi/proton-pass/api-keys.ts", "pi/proton-pass/bridge.ts", "pi/proton-pass/desktop.ts", "pi/proton-pass/dialogs.ts",
    "pi/proton-pass/hosts.ts", "pi/proton-pass/item-types.ts", "pi/proton-pass/items.ts", "pi/proton-pass/logins.ts",
    "pi/proton-pass/policy.ts", "pi/proton-pass/sessions.ts", "pi/proton-pass/use-login.ts",
    "pi/proton-pass/workflow.ts",
  ]) {
    await cp(join(source, file), join(repo, file), { recursive: true });
  }
  if (legacy) {
    await writeFile(join(repo, "package.json"), JSON.stringify(manifest));
    await cp(join(repo, "roam/auto-learn/legacy.json"), join(repo, "roam/auto-learn/plugin.json"));
  }
  // Stage every facet above, but testHarness accepts only paths that ship a worker script.
  const dirs: string[] = manifest.chord.plugins.map((path: string) => join(repo, path));
  return { repo, plugins: dirs.filter(dir => existsSync(join(dir, "worker.ts"))) };
}
