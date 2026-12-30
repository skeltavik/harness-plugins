import { uuidv7 } from "@earendil-works/pi-roam/v1";
import { terms } from "../auto-learn/words.ts";
import { indexLimit, type Lesson, type Library } from "./contract.ts";

type Vocabulary = { heading: Set<string>; body: Set<string> };
function tokenize({ name, description, aliases, reason, content }: Lesson): Vocabulary {
  return { heading: terms([name, ...(aliases ?? []), description].join(" ")), body: terms(`${reason} ${content}`) };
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
    const ranked = recall(allowed, focus, (lesson) => {
      let value = this.words.get(lesson.version);
      if (!value) this.words.set(lesson.version, (value = this.build(lesson)));
      return value;
    });
    const text = JSON.stringify({
      mode: book.mode,
      ...(!project ? { skills: false } : {}),
      ...ranked,
      lessons: ranked.lessons.slice(0, indexLimit),
      ...(allowed.length > indexLimit ? { more: "Use lore list for the complete index." } : {}),
    });
    const token = uuidv7();
    this.last = { key, text, token };
    return { text, token };
  }
}

// Only active, permitted lessons enter this ranking. Words route attention; even
// a perfect match is never evidence that two conclusions are interchangeable.
export function recall(lessons: readonly Lesson[], focus: readonly string[], vocabulary = tokenize) {
  const rows = lessons.map((lesson) => {
    const { name, kind, description } = lesson;
    const hits = new Map<string, number>();
    if (focus.length) {
      const { heading, body } = vocabulary(lesson);
      for (const word of focus) {
        if (heading.has(word)) hits.set(word, 3);
        else if (body.has(word)) hits.set(word, 1);
      }
    }
    return { lesson, item: { name, kind, description }, hits, score: 0 };
  });
  // Downweight vocabulary common to the entire library. Stable ties and
  // unmatched entries retain recency order, including an empty query.
  const counts = new Map<string, number>();
  for (const row of rows) for (const word of row.hits.keys()) counts.set(word, (counts.get(word) ?? 0) + 1);
  for (const row of rows)
    for (const [word, weight] of row.hits) row.score += weight * Math.log1p(rows.length / counts.get(word)!);
  rows.sort((a, b) => b.score - a.score);
  const head = rows.slice(0, indexLimit);
  const index = rows.map((r) => r.item);
  const common = Math.max(3, rows.length / 2);
  for (const [i, a] of head.entries()) {
    if (!a.score) break;
    const b = head
      .slice(i + 1)
      .find(
        (b) =>
          b.lesson.scope === a.lesson.scope &&
          [...a.hits.keys()].some((word) => b.hits.has(word) && counts.get(word)! <= common),
      );
    if (b) return { lessons: index, compare: { kind: a.item.kind, name: a.item.name, other: b.item.name } };
  }
  return { lessons: index };
}
