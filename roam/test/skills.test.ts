import assert from "node:assert/strict";
import { test } from "node:test";
import { compact, indexRenderer, skills } from "../dynamic-context/skills.ts";

const row = `  <skill>
    <name>project</name>
    <description>Make things. Only in this project &amp; with permission.</description>
    <location>/work/Ann&apos;s &amp; Co/SKILL.md</location>
  </skill>`;
const original = `The following skills provide specialized instructions for specific tasks.
Use the read tool to load a skill's file when the task matches its description.
Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.

<available_skills>
${row}
</available_skills>`;

test("preserves restrictions and decodes paths once, without printing them in the index", () => {
  const entry = skills(original)?.get("project");
  assert.equal(entry?.filePath, "/work/Ann's & Co/SKILL.md");
  assert.equal(entry?.baseDir, "/work/Ann's & Co");
  const text = compact(original)!;
  assert.match(text, /project: Make things\. Only in this project &amp; with permission\./);
  assert.doesNotMatch(text, /\/work/);
});

test("unknown formats and ambiguous catalogs keep the original prompt, never a partial index", () => {
  for (const text of [
    undefined, "", "Another plugin's prompt", `${original}\nMore rules.`,
    original.replace(row, `${row}\n${row}`), original.replace("/work", "relative"),
    original.replace("&amp;", "&other;"), original.replace("<location>", "<path>"),
    original.replace(row, `${row}\n  <future_field/>`), original.replace("/work", "/bad\npath"),
  ]) {
    assert.equal(skills(text), undefined);
    assert.equal(compact(text), text);
  }
});

test("only identical rendered catalogs can reuse a compact index, never a path", () => {
  const render = indexRenderer();
  const changed = original.replace("Make things", "Other things");
  assert.equal(render(1, original), compact(original));
  assert.equal(render(1, original), compact(original));
  assert.equal(render(1, undefined), undefined);
  assert.equal(render(1, changed), compact(changed));
  assert.equal(render(2, original), compact(original));
  assert.equal(render(2, changed + "!"), changed + "!");
  assert.equal(render(1, changed.replace("/work", "relative")), changed.replace("/work", "relative"));
});
