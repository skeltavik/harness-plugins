import { expect, test } from "bun:test";
import { tokenize, bm25Scores, rankPrecedents } from "./learning.ts";

const stopwords = new Set(["the", "and", "for", "with", "from", "that", "this", "into", "only", "allow", "block", "not"]);
function reference(text: string): string[] {
  const tokens: string[] = [];
  for (const raw of text.toLowerCase().match(/[a-z0-9_./:-]{2,}/g) ?? []) {
    if (!stopwords.has(raw)) tokens.push(raw);
    for (const part of raw.split(/[/.:_-]+/)) {
      if (part.length >= 3 && part !== raw && !stopwords.has(part)) tokens.push(part);
    }
  }
  return tokens;
}

test("tokenization preserves full tokens, repeated parts, and stopword filtering", () => {
  expect(tokenize("AB abc-ABC/def__a:22 foo..foo ./ :--- the/from-allow --end")).toEqual(
    ["ab", "abc-abc/def__a:22", "abc", "abc", "def", "foo..foo", "foo", "foo", "./", ":---", "the/from-allow", "--end", "end"],
  );
});

test("boundary scan exactly matches split semantics across mixed ASCII and Unicode inputs", () => {
  const words = ["abc", "A1", "x", "the", "allow", "foo", "123", "é", "İ", "😀", "K", "a"];
  const separators = ["/", ".", ":", "_", "-", "//", "_:-.", " ", "\n", "—", ""];
  for (const left of words) {
    for (const right of words) {
      for (const separator of separators) {
        const input = `${separator}${left}${separator}${right}${separator}`;
        expect(tokenize(input)).toEqual(reference(input));
      }
    }
  }
});

test("full tokens and segment matches retain identical lexical ranking", () => {
  const query = "Review docs/readme.md with local-file local-file";
  const docs = ["docs/readme.md review", "README.md local-file", "local file local-file", "from the project"];
  const expanded = (text: string) => reference(text);
  // Fixed fixture: both the full token and eligible segments must count in BM25.
  const tokens = docs.map(expanded);
  expect(tokens[0]).toEqual(["docs/readme.md", "docs", "readme", "review"]);
  const scores = bm25Scores(query, docs);
  const sig = { tool: "read", operation: "read", target: "workspace" } as const;
  const ranked = rankPrecedents(docs.map((text, i) => ({
    id: String(i), decision: "allow" as const, kind: "rule", count: 1, updatedAt: 0, text,
  })), sig, query, { topK: 4, minScore: 0, now: 0 });
  expect(ranked.filter(row => row.lexical > 0).length).toBeGreaterThan(0);
  expect(scores[0]).toBeGreaterThan(scores[3]);
});
