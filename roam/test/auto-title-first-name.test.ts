import assert from "node:assert/strict";
import { test } from "node:test";
import { firstName } from "../auto-title/title.ts";

// SDK-compatible reference: normalize the *entire* message before clipping.
function reference(text: string) {
  const words = text.replace(/[\s\p{Cc}]+/gu, " ").trim();
  return words.slice(0, words.length > 100 && /[\uD800-\uDBFF]/.test(words[99]!) ? 99 : 100).trimEnd();
}

test("the first-message name stays exact for large pastes, normalization and UTF-16 boundaries", () => {
  const fixtures = [
    "Fix this failure.\n" + "Error: check synthetic.ts:20\n".repeat(4096),
    "a".repeat(99) + "😀" + "x".repeat(4096),
    "a".repeat(100) + " ".repeat(4096),
    "a".repeat(99) + "\ud800" + " ".repeat(4096) + "x",
    " ".repeat(4096) + "First real words",
    "\t".repeat(925) + "a".repeat(99) + "😀" + "x".repeat(4096),
    "\u0000".repeat(1024) + "Topic" + "\r\n".repeat(2048),
    "\uFEFF".repeat(4096) + "\u2028\u0085",
  ];
  for (const text of fixtures) assert.equal(firstName(text), reference(text));
  let seed = 0x9e3779b9;
  const rand = () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return seed >>> 0; };
  const atoms = ["a", "é", "😀", "\ud800", "\udc00", "\u0000", "\u0085", "\t", "\n", "\r", " ", "\u00A0", "\uFEFF", "\u2028", "\u2029", "\u200B", "\u0301", "界"];
  for (let i = 0; i < 5000; i++) {
    const n = rand() % 300;
    let text = "";
    for (let j = 0; j < n; j++) text += atoms[rand() % atoms.length];
    if (i % 3 === 0) text += " ".repeat(4000 + rand() % 1000) + atoms[rand() % atoms.length].repeat(500);
    if (i % 3 === 1) text = "\t".repeat(900 + rand() % 300) + text + "z".repeat(4096);
    if (i % 7 === 0) text = "a".repeat(96 + rand() % 9) + text;
    assert.equal(firstName(text), reference(text), "case " + i);
  }
});
