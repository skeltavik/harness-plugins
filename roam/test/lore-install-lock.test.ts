import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (file: string) => readFileSync(new URL("../lore/" + file, import.meta.url), "utf8");

test("Lore's optional installer uses its hash-required wheel lock", () => {
  const name = "requirements-linux-x86_64-py313.txt";
  const rows = read(name).replace(/\\\r?\n/g, " ").split(/\r?\n/).map(s => s.trim())
    .filter(s => s && !s.startsWith("#"));
  const pins = new Map<string, string>();
  for (const row of rows) {
    const matches = /^([a-z0-9-]+)==([^\s]+)((?:\s+--hash=sha256:[a-f0-9]{64})+)$/.exec(row);
    assert.ok(matches, `missing exact pin or SHA-256: ${row}`);
    assert.match(matches[2], /^\d+(?:\.\d+)+$/);
    assert.ok(!pins.has(matches[1]), `duplicate package: ${matches[1]}`);
    pins.set(matches[1], matches[2]);
  }
  for (const line of read("requirements.in").split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith("#"))) {
    const [pkg, version] = line.split("==");
    assert.ok(version);
    assert.equal(pins.get(pkg), version, `lock drift for ${pkg}`);
  }
  assert.ok(pins.has("huggingface-hub"), "the download CLI is part of the lock");
  const docs = read("README.md").replace(/\\\r?\n/g, " ");
  const install = docs.split("\n").find(s => s.trim().startsWith("uv pip install "));
  assert.ok(install);
  for (const flag of ["--only-binary=:all:", "--require-hashes", "--exclude-newer '48 hours'", "-r roam/lore/" + name]) {
    assert.ok(install.includes(flag), `missing installer guard: ${flag}`);
  }
  assert.match(docs, /"\$root\/venv\/bin\/hf" download hotchpotch\/bekko-embedding-v1-a25m --revision [a-f0-9]{40}\b/);
});
