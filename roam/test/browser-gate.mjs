import { run } from "node:test";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { strict as assert } from "node:assert";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const folder = fileURLToPath(new URL(".", import.meta.url));
const cases = JSON.parse(readFileSync(join(folder,"browser-cases.json"), "utf8"));
const files = readdirSync(folder).filter(name => name.endsWith("-browser.test.ts")).sort();
assert.deepEqual(files, Object.keys(cases).sort(), "update browser-cases.json after reviewing the suite");
const pending = new Set(Object.values(cases).flat());
assert(pending.size > 0);
const chromium = process.env.CHROMIUM_BIN ?? (process.platform === "darwin"
  ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "google-chrome");
const version = spawnSync(chromium, ["--version"], { encoding: "utf8", timeout: 10000 });
assert.equal(version.status, 0, "Chromium unavailable: set CHROMIUM_BIN");
console.log(version.stdout.trim());
process.env.PI_ROAM_BROWSER_TESTS = "1";
const translation = "English storage on a disposable profile: migrate, capture, edit, sweep and approve two technologies";
const translationDisabled = process.env.PI_ROAM_LOCAL_TRANSLATION !== "1";
const tests = run({
  files: files.map(f => join(folder,f)), concurrency: 3, timeout: 120000,
  execArgv: ["--import","@earendil-works/pi-roam/v1/testing/register"],
});
for await (const { type, data } of tests) {
  if (type === "test:fail") { console.error(data.name, data.details.error); process.exitCode = 1; }
  if (type !== "test:pass" || data.details.type !== "test") continue;
  assert(pending.delete(data.name), "unlisted or duplicate case: " + data.name);
  assert(!data.todo && (!data.skip || (translationDisabled && data.name === translation)), "unexpected skip: " + data.name);
  console.log(data.skip ? "LOCAL TRANSLATION DISABLED" : "PASS", data.name);
}
assert.deepEqual([...pending], [], "browser cases missing");
