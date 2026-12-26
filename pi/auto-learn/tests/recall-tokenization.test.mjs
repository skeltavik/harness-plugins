import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import { feedbackMatch, signature } from "../src/recall.mjs";

const segmenter = new Intl.Segmenter("und", { granularity: "word" });
const words = text => Array.from(segmenter.segment(text.normalize("NFKC").toLowerCase()))
  .filter(part => part.isWordLike).map(part => part.segment);
function reference(query, key, scope) {
  if (typeof query !== "string" || query.length > 2000) return null;
  const tokens = words(query);
  if (tokens.length > 64) return null;
  const distinct = [...new Set(tokens)];
  if (distinct.length < 3 || distinct.length > 32) return null;
  const hashes = new Map(distinct.map(word => [word,
    createHmac("sha256", key).update(scope).update("\0").update(word).digest("hex").slice(0, 32),
  ]));
  return { terms: [...hashes.values()].sort(), order: tokens.map(word => hashes.get(word)) };
}

test("streamed Unicode word segmentation preserves exact signatures and length boundaries", () => {
  const fixtures = [
    null, "", "a b", "a b c", "ÉÉN café Één １２３ test",
    "中文 测试 日本語 한국어 العربية ελληνικά",
    "l’amour n’est pas là; 🥳 😀", "word".repeat(501),
    Array.from({length: 32}, (_, i) => "word" + i).join(" "),
    Array.from({length: 33}, (_, i) => "word" + i).join(" "),
    ...[63, 64, 65, 66, 256].map(n => Array.from({length: n}, (_, i) => "w" + i%3).join(" ")),
    ...[63, 64, 65].map(n => Array.from({length: n}, (_, i) => ["Å", "漢字", "３"][i%3]).join(" 🫶 ")),
  ];
  for (const fixture of fixtures) {
    for (const scope of ["project", "other"]) {
      assert.deepEqual(signature(fixture, "fixture-key", scope), reference(fixture, "fixture-key", scope));
    }
  }
  assert.equal(signature(Array.from({length:64},(_,i)=>"w"+i%3).join(" "),"fixture-key","project").order.length,64);
  assert.equal(signature(Array.from({length:65},(_,i)=>"w"+i%3).join(" "),"fixture-key","project"),null);
});

test("feedback still examines the full explanation and requires a unique ordered match", () => {
  const fact = { content: "Café zeven queue" };
  const duplicate = { content: fact.content };
  const prefix = "vooraf ".repeat(80);
  const input = prefix + "CAFÉ naar zeven test queue";
  assert.equal(feedbackMatch(input, [fact]), fact);
  assert.equal(feedbackMatch(input, [fact, duplicate]), undefined);
  assert.equal(feedbackMatch(prefix + "queue zeven café", [fact]), undefined);
  assert.equal(feedbackMatch(input + "?", [fact]), undefined);
  assert.equal(feedbackMatch(input, [{content: "café café café"}]), undefined);
});

test("signature stops segmenting as soon as the 65th word is observed", () => {
  const original = Intl.Segmenter.prototype.segment;
  let observed = 0;
  Intl.Segmenter.prototype.segment = function (text) {
    const source = original.call(this, text);
    return {
      *[Symbol.iterator]() {
        for (const part of source) {
          if (part.isWordLike) observed++;
          yield part;
        }
      },
    };
  };
  try {
    assert.equal(signature("alpha beta gamma ".repeat(100), "fixture-key", "project"), null);
    assert.equal(observed, 65);
  } finally {
    Intl.Segmenter.prototype.segment = original;
  }
});
