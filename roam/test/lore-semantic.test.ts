import { strict as assert } from "node:assert";
import { test } from "node:test";
import type { Lesson, Library } from "../lore/contract.ts";
import { SemanticIndex } from "../lore/semantic.ts";
import { RecallIndex } from "../lore/recall.ts";
import { LocalEncoder, installed } from "../lore/encoder.ts";

function entry(version: number, description: string, scope = ""): Lesson {
  return {
    version,
    description,
    scope,
    kind: scope ? "skill" : "memory",
    content: "Private body",
    reason: "Private reason",
    id: String(version),
    name: `note-${version}`,
    at: 0,
    original: true,
    workspace: scope,
  };
}
function library(...active: Lesson[]): Library {
  return { mode: "auto", active, revision: active.length, drafts: [], history: [] };
}

test("Lore embeddings: current permitted descriptions only; version and query reuse; Off, cancellation and fallback", async () => {
  const book = library(entry(1, "bus"), entry(2, "rail", "here"), entry(3, "boat", "away"));
  book.drafts.push(entry(4, "plane"));
  const index = new SemanticIndex();
  const sent: string[][] = [];
  const encode = async (texts: string[]) => {
    sent.push(texts);
    return texts.map((t) => Float32Array.from(t === "bus" ? [0, 1] : [1, 0]));
  };
  const search = (project = true) => index.search(book, "here", project, "train", encode);
  assert.deepEqual(
    [...(await search())!.scores],
    [
      [1, 0],
      [2, 1],
    ],
  );
  assert.deepEqual([...(await search(false))!.scores], [[1, 0]]);
  assert.deepEqual(sent, [["bus", "rail"], ["train"]]);
  book.active[1] = entry(5, "subway", "here");
  book.revision++;
  assert.deepEqual(
    [...(await search())!.scores],
    [
      [1, 0],
      [5, 1],
    ],
  );
  assert.deepEqual(sent.at(-1), ["subway"]);
  assert.equal(await index.search(book, "here", true, "other", async () => undefined), undefined);
  assert.equal(await index.search(book, "here", true, "other", encode, AbortSignal.abort()), undefined);
  book.mode = "off";
  assert.equal(await search(), undefined);
  assert.equal(sent.length, 3);
});

test("Lore embeddings: no partial rankings on cold imports, cached terms alone do not identify a query", async () => {
  const book = library(...Array.from({ length: 40 }, (_, i) => entry(i, `text ${i}`)));
  const index = new SemanticIndex();
  const cache = new RecallIndex();
  const sizes: number[] = [];
  const encode = async (texts: string[]) => {
    sizes.push(texts.length);
    return texts.map((t) => Float32Array.from(t === "one" || t === "text 0" ? [1, 0] : [0, 1]));
  };
  const search = (text: string) => index.search(book, "here", true, text, encode);
  assert.equal(await search("one"), undefined);
  const first = await search("one");
  assert.ok(first);
  assert.deepEqual(sizes, [16, 16, 8, 1]);
  const get = (sim?: typeof first) => cache.prompt(book, "here", true, ["unrelated"], undefined, sim);
  assert.equal(JSON.parse(get(first).text!).lessons[0].name, "note-0");
  const second = await search("two");
  assert.ok(second);
  const found = JSON.parse(get(second).text!);
  assert.equal(found.lessons.length, 3);
  assert.equal(found.lessons[0].name, "note-1");
  assert.equal(get().text, "");
  assert.equal(cache.prompt(book, "here", true, [], undefined, second).text, "");
});

test("Lore local encoder: malformed requests fail closed without starting an interpreter", async () => {
  const encoder = new LocalEncoder();
  try {
    for (const data of [[], [""], ["x".repeat(513)], Array(17).fill("x")])
      assert.equal(await encoder.encode(data), undefined);
    assert.equal(await encoder.encode(["hello"], AbortSignal.abort()), undefined);
  } finally {
    encoder.close();
  }
});

if (installed())
  test("Lore local model: retrieves an English travel preference for a Dutch paraphrase without lexical overlap", async () => {
    const encoder = new LocalEncoder();
    try {
      const book = library(
        entry(1, "Book train tickets with a window seat."),
        entry(2, "Turn off kitchen lights at night."),
      );
      const query = "Waar zit ik graag als ik met de spoorwegen reis?";
      const sim = await new SemanticIndex().search(book, "", true, query, encoder.encode);
      assert.ok(sim);
      const result = new RecallIndex().prompt(book, "", true, ["spoorwegen", "reis"], undefined, sim);
      assert.equal(JSON.parse(result.text!).lessons[0].name, "note-1");
    } finally {
      encoder.close();
    }
  });
