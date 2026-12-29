import { terms } from "../auto-learn/words.ts";
import { indexLimit, type Lesson } from "./contract.ts";

// Only active, permitted lessons enter this ranking. Words route attention; even
// a perfect match is never evidence that two conclusions are interchangeable.
export function recall(lessons: readonly Lesson[], focus: readonly string[]) {
  const rows = lessons.map((lesson) => {
    const { name, kind, description, aliases } = lesson;
    const hits = new Map<string, number>();
    if (focus.length) {
      const heading = terms([name, ...(aliases ?? []), description].join(" "));
      const body = terms(`${lesson.reason} ${lesson.content}`);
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
