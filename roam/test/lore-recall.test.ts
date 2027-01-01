import { strict as assert } from "node:assert";
import { test } from "node:test";
import { indexLimit, type Lesson } from "../lore/contract.ts";
import { recall, RecallIndex } from "../lore/recall.ts";
import { focus } from "../lore/focus.ts";
import { terms } from "../auto-learn/words.ts";

// Reference implementation using the original word maps, frequency weighting,
// stable recency ties, and first comparable pair in the limited index.
function reference(lessons: readonly Lesson[], focus: readonly string[], vocabulary: Parameters<typeof recall>[2]) {
  const rows = lessons.map((lesson) => {
    const { name, kind, description } = lesson;
    const hits = new Map<string, number>();
    if (focus.length) {
      const { heading, body } = vocabulary!(lesson);
      for (const word of focus) {
        if (heading.has(word)) hits.set(word, 3);
        else if (body.has(word)) hits.set(word, 1);
      }
    }
    return { lesson, item: { name, kind, description }, hits, score: 0 };
  });
  const counts = new Map<string, number>();
  for (const row of rows)
    for (const word of row.hits.keys()) counts.set(word, (counts.get(word) ?? 0) + 1);
  for (const row of rows)
    for (const [word, weight] of row.hits) row.score += weight * Math.log1p(rows.length / counts.get(word)!);
  rows.sort((a, b) => b.score - a.score);
  const index = rows.map((r) => r.item);
  const head = rows.slice(0, indexLimit);
  const common = Math.max(3, rows.length / 2);
  for (const [i, a] of head.entries()) {
    if (!a.score) break;
    const b = head.slice(i + 1).find((b) =>
      b.lesson.scope === a.lesson.scope &&
      [...a.hits.keys()].some((word) => b.hits.has(word) && counts.get(word)! <= common));
    if (b) return { lessons: index, compare: { kind: a.item.kind, name: a.item.name, other: b.item.name } };
  }
  return { lessons: index };
}

const words = Array.from({ length: 64 }, (_, i) => "topic" + i);
function fixture(n: number, density: number, scopes: number): Lesson[] {
  return Array.from({ length: n }, (_, i) => ({
    id: String(i), original: true, scope: "scope" + (i % scopes), workspace: "workspace",
    kind: "reference", name: "lesson" + i,
    description: words.filter((_, j) => (i * 97 + j * 31 + j * i * 3) % 100 < density / 2).join(" "),
    content: words.filter((_, j) => (i * 61 + j * 37 + j * i * 7) % 100 < density).join(" "),
    reason: "context", version: i + 1, at: i,
  }));
}
const vocabulary = (lesson: Lesson) => ({
  heading: terms([lesson.name, ...(lesson.aliases ?? []), lesson.description].join(" ")),
  body: terms(lesson.reason + " " + lesson.content),
});

test("Lore rank: ordered index and first compare pair match reference across empty, sparse, dense and duplicate queries", () => {
  for (const n of [0, 1, 8, 16, 17, 100, 300])
    for (const density of [0, 3, 15, 50, 100])
      for (const scopeCount of [1, 3]) {
        const lessons = fixture(n, density, scopeCount);
        const cache = new Map(lessons.map((l) => [l.version, vocabulary(l)]));
        const get = (lesson: Lesson) => cache.get(lesson.version)!;
        for (const count of [0, 1, 4, 16, 32, 40]) {
          const focus = words.slice(0, count);
          if (count > 1) focus.push(focus[1], focus[0]);
          assert.deepEqual(recall(lessons, focus, get), reference(lessons, focus, get));
        }
      }
});

test("Lore rank: empty focus does not tokenize; aliases and mixed scopes retain exact prompt results", () => {
  const lessons = fixture(24, 15, 3);
  lessons[0].aliases = ["needle"];
  lessons[1].aliases = ["needle"];
  lessons[3].aliases = ["needle"];
  const index = new RecallIndex();
  assert.deepEqual(recall(lessons, [], () => { throw new Error("empty query must not tokenize"); }), {
    lessons: lessons.map(({ name, kind, description }) => ({ name, kind, description })),
  });
  const book = { mode: "suggest" as const, revision: 1, active: lessons, drafts: [], history: [] };
  for (const focus of [[], ["needle", "needle"], ["context"], ["needle"]]) {
    const actual = index.prompt(book, "scope0", true, focus);
    if (!focus.includes("needle")) assert.equal(actual.text, "");
    else {
      const expected = reference([lessons[0], lessons[3]], focus, vocabulary);
      assert.deepEqual(JSON.parse(actual.text!), { mode: book.mode, ...expected });
    }
    assert.deepEqual(index.prompt(book, "scope0", true, focus, actual.token), { token: actual.token });
  }
});

test("Lore prompt: strong matches only, bilingual in both directions, no padding, complete manual list", () => {
  const active = fixture(24, 0, 1);
  active[23].description = "Investigate network problems";
  active[22].description = "Opslag en bestanden";
  active[21].content = "Validate backup integrity";
  for (const lesson of active.slice(0, 6)) lesson.description = "Shared hotel booking";
  const book = { mode: "auto" as const, revision: 1, active, drafts: [], history: [] };
  const index = new RecallIndex();
  const prompt = (...words: string[]) => index.prompt(book, "scope0", true, words).text!;
  for (const query of [["unrelated"], ["context"], ["backup", "reservekopie"], []]) assert.equal(prompt(...query), "");
  for (const [query, expected] of [
    [["netwerk"], [23]], [["files"], [22]], [["reservekopie", "integrity"], [21]], [["hotel"], [0, 1, 2]],
  ] as const) {
    const data = JSON.parse(prompt(...query));
    assert.deepEqual(data.lessons.map((l: Lesson) => l.name), expected.map(i => active[i].name));
    assert.doesNotMatch(JSON.stringify(data), /Validate backup/);
    if (expected.length === 1) assert.equal(data.compare, undefined);
  }
  assert.equal(recall(active, []).lessons.length, 24);
  assert.equal(indexLimit, 3);
});

test("Lore focus: only explicit continuations within a short, same-person conversation window", () => {
  const start = focus("Check the network", "a", "here", 1);
  const next = (text?: string, who = "a", where = "here", time = 2) => focus(text, who, where, time, start);
  assert.deepEqual(next("Ja, doe dat maar."), start);
  assert.deepEqual(next("Go ahead!"), start);
  assert.deepEqual(next("Do it", "b").words, []);
  assert.deepEqual(next("Do it", "a", "elsewhere").words, []);
  assert.deepEqual(next("Do it", "a", "here", 900001).words, []);
  assert.deepEqual(next().words, []);
  for (const text of ["Ja", "Do it for billing instead", "Doe dat met de factuur", "", "Okay"]) {
    assert.ok(!next(text).words.includes("network"));
  }
});
