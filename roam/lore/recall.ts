import { uuidv7 } from "@earendil-works/pi-roam/v1";
import { concept } from "../../pi/auto-learn/src/concepts.ts";
import { terms } from "../auto-learn/words.ts";
import { indexLimit, type Lesson, type Library } from "./contract.ts";

type Vocabulary = { heading: Set<string>; body: Set<string> };
const minimumScore = 3;
const concepts = (words: Iterable<string>) => new Set(Array.from(words, concept));
function tokenize({ name, description, aliases, reason, content }: Lesson): Vocabulary {
  return {
    heading: concepts(terms([name, ...(aliases ?? []), description].join(" "))),
    body: concepts(terms(`${reason} ${content}`)),
  };
}

// One instance per person. Only published versions (unique within the book)
// are indexed. Every write and undo advances revision; no draft is searchable.
export class RecallIndex {
  private readonly words = new Map<number, Vocabulary>();
  private last?: { key: string; text: string; token: string };
  private revision = -1;

  private readonly build: typeof tokenize;
  constructor(build = tokenize) {
    this.build = build;
  }

  prompt(book: Library, scope: string, project: boolean, focus: readonly string[], known?: string) {
    if (this.revision !== book.revision) {
      const live = new Set(book.active.map((l) => l.version));
      for (const v of this.words.keys()) if (!live.has(v)) this.words.delete(v);
      this.revision = book.revision;
      this.last = undefined;
    }
    const key = JSON.stringify([book.mode, scope, project, focus]);
    if (this.last?.key === key) {
      const { token, text } = this.last;
      return token === known ? { token } : { token, text };
    }
    const allowed = book.active.filter((l) => l.scope === "" || (project && l.scope === scope));
    const ranked = recall(
      allowed,
      focus,
      (lesson) => {
        let value = this.words.get(lesson.version);
        if (!value) this.words.set(lesson.version, (value = this.build(lesson)));
        return value;
      },
      true,
    );
    const text = ranked.lessons.length
      ? JSON.stringify({
          mode: book.mode,
          ...(!project ? { skills: false } : {}),
          ...ranked,
        })
      : "";
    const token = uuidv7();
    this.last = { key, text, token };
    return { text, token };
  }
}

// Only active, permitted lessons enter this ranking. Words route attention; even
// a perfect match is never evidence that two conclusions are interchangeable.
export function recall(lessons: readonly Lesson[], focus: readonly string[], vocabulary = tokenize, automatic = false) {
  const item = ({ name, kind, description }: Lesson) => ({ name, kind, description });
  if (!focus.length) return { lessons: automatic ? [] : lessons.map(item) };
  // Each focus word contributes once per lesson, in its original query order.
  const words = [...concepts(focus)];
  const counts = words.map(() => 0);
  const rows = lessons.map((lesson) => {
    // Store matching word indices in query order, with the heading bit in
    // the low position. This avoids a separate string-keyed Map per lesson.
    const hits: number[] = [];
    const { heading, body } = vocabulary(lesson);
    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      const inHeading = heading.has(word);
      if (!inHeading && !body.has(word)) continue;
      hits.push(i * 2 + Number(inHeading));
      counts[i]++;
    }
    return { lesson, item: item(lesson), hits, score: 0 };
  });
  // A term's inverse frequency is identical for every lesson in this query.
  // Smooth small libraries: a single heading can qualify even in a book of one.
  const size = rows.length + (automatic ? 2 : 0);
  const inverse = counts.map((count) => (count ? Math.log1p(size / count) : 0));
  for (const row of rows) for (const hit of row.hits) row.score += (hit % 2 ? 3 : 1) * inverse[Math.floor(hit / 2)];
  // A stray word in a long body is insufficient. Never pad with recent
  // entries or suggest a comparison with an entry outside the selection.
  const selected = automatic
    ? rows.filter(({ score, hits }) => score >= minimumScore && (hits.length >= 2 || hits.some((hit) => hit % 2)))
    : rows;
  selected.sort((a, b) => b.score - a.score);
  if (automatic && selected.length > indexLimit) selected.length = indexLimit;
  const index = selected.map((r) => r.item);
  const common = Math.max(3, rows.length / 2);
  const limit = Math.min(selected.length, indexLimit);
  for (let i = 0; i < limit; i++) {
    const a = selected[i];
    if (!a.score) break;
    for (let j = i + 1; j < limit; j++) {
      const b = selected[j];
      if (b.lesson.scope !== a.lesson.scope) continue;
      // Both hit lists are sorted by word index. Compare them without
      // materializing arrays of keys or losing the first matching pair.
      let ai = 0,
        bi = 0;
      while (ai < a.hits.length && bi < b.hits.length) {
        const aw = Math.floor(a.hits[ai] / 2),
          bw = Math.floor(b.hits[bi] / 2);
        if (aw === bw) {
          if (counts[aw] <= common)
            return { lessons: index, compare: { kind: a.item.kind, name: a.item.name, other: b.item.name } };
          ai++;
          bi++;
        } else if (aw < bw) ai++;
        else bi++;
      }
    }
  }
  return { lessons: index };
}
