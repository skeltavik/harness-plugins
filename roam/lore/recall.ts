import { uuidv7 } from "@earendil-works/pi-roam/v1";
import { concept } from "../../pi/auto-learn/src/concepts.ts";
import { terms } from "../auto-learn/words.ts";
import { indexLimit, type Lesson, type Library } from "./contract.ts";

type Similarity = { key: string; scores: ReadonlyMap<number, number> };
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

  prompt(
    book: Library,
    scope: string,
    project: boolean,
    focus: readonly string[],
    known?: string,
    semantic?: Similarity,
  ) {
    if (this.revision !== book.revision) {
      const live = new Set(book.active.map((l) => l.version));
      for (const v of this.words.keys()) if (!live.has(v)) this.words.delete(v);
      this.revision = book.revision;
      this.last = undefined;
    }
    const key = JSON.stringify([book.mode, scope, project, focus, semantic?.key]);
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
      semantic?.scores,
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
export function recall(
  lessons: readonly Lesson[],
  focus: readonly string[],
  vocabulary = tokenize,
  automatic = false,
  similarities?: ReadonlyMap<number, number>,
) {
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
  // Word search is the complete fallback. With Bekko, prefer semantic
  // agreement over an isolated shared word, but preserve strong identifiers.
  const slug = focus.join("-");
  const selected = rows.filter((row) => {
    if (!automatic) return true;
    const lexical = row.score >= minimumScore && (row.hits.length >= 2 || row.hits.some((hit) => hit % 2));
    if (!similarities) return lexical;
    const cosine = similarities.get(row.lesson.version);
    if (cosine === undefined) return false;
    const exact = row.lesson.name === slug || row.lesson.aliases?.includes(slug);
    // One word may break a tie, not displace a better semantic match.
    const strong = exact || (lexical && row.hits.length >= 2);
    row.score = Math.max(strong ? 0.41 : 0, cosine + (lexical ? Math.min(0.04, 0.01 * row.hits.length) : 0));
    return row.score >= (lexical ? 0.28 : 0.32);
  });
  selected.sort((a, b) => b.score - a.score);
  // More evidence is required for extra context than for the best match.
  if (automatic && similarities && selected.length > 1) {
    // A very close first match must not suppress a second strong topic.
    const threshold = Math.min(0.5, Math.max(0.4, selected[0].score * 0.7));
    while (selected.length > 1 && selected.at(-1)!.score < threshold) selected.pop();
  }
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
