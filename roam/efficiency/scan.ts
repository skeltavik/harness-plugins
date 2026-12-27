import type { NestedToolExecutionResult } from "@earendil-works/pi-roam/v1/worker";

export type Range = { path: string; offset?: number; limit?: number };
type ReadResult = Pick<NestedToolExecutionResult, "structuredOutput" | "diagnostics" | "isError">;
const MAX_LINES = 40;
const MAX_CHARS = 2400;
const WIDTH = 3;

export type Excerpt = {
  status: "ok" | "error" | "not-text";
  lines: string;
  // All counts refer only to the text read by Roam, never the rest of the file.
  scanned: number;
  matches?: number;
  omitted: number;
  clipped: number;
  notes: string[];
};

// Avoid splitting a surrogate pair at a preview boundary.
function boundary(line: string, n: number) {
  const ch = line.charCodeAt(n);
  return ch >= 0xdc00 && ch <= 0xdfff && n > 0 ? n - 1 : n;
}

function preview(line: string, find: string | undefined, width: number) {
  if (line.length <= width) return line;
  const hit = find ? line.indexOf(find) : -1;
  const start = boundary(line, Math.max(0, Math.min(line.length - width + 2, hit - 48)));
  const end = boundary(line, start + width - 2);
  return (start ? "…" : "") + line.slice(start, end) + (end < line.length ? "…" : "");
}

export function excerpt(result: ReadResult, offset: number, find?: string): Excerpt {
  const diagnostics = result.diagnostics.length > 4
    ? result.diagnostics.toSorted((a, b) => Number(b.severity === "error") - Number(a.severity === "error"))
    : result.diagnostics;
  const notes = diagnostics.slice(0, 4).map(n => preview(n.severity + ": " + n.message, undefined, 280));
  if (result.diagnostics.length > 4) notes.push("More diagnostics; use read.");
  const text = result.structuredOutput;
  if (result.isError || typeof text !== "string") {
    return { status: result.isError ? "error" : "not-text", lines: "", scanned: 0, omitted: 0, clipped: 0, notes };
  }
  const lines = text === "" ? [] : text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  let matches = 0;
  const selection: number[] = [];
  let order: number[];
  if (find) {
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i]!.includes(find)) continue;
      matches++;
      if (selection.length < MAX_LINES) selection.push(i);
    }
    // A hit always takes priority over surrounding context.
    const chosen = new Set(selection);
    for (const i of selection) {
      if (i > 0 && chosen.size < MAX_LINES) chosen.add(i - 1);
      if (i + 1 < lines.length && chosen.size < MAX_LINES) chosen.add(i + 1);
    }
    order = Array.from(chosen);
    selection.splice(0, selection.length, ...order.toSorted((a, b) => a - b));
  } else {
    const n = Math.min(MAX_LINES, lines.length);
    for (let i = 0; i < n; i++) selection.push(i < n / 2 ? i : lines.length - n + i);
    // Alternate head and tail so a long opening line cannot hide the end.
    order = selection.map((_, i) => selection[i % 2 ? n - 1 - (i >> 1) : i >> 1]!);
  }

  const output: string[] = [];
  let clipped = 0;
  let left = MAX_CHARS;
  const kept = new Map<number, string>();
  for (const i of order) {
    const label = (offset + i) + ": ";
    const width = Math.min(480, left - label.length - 1);
    if (width < Math.max(180, (find?.length ?? 0) + 52)) break;
    const line = lines[i]!;
    const part = preview(line, find, width);
    if (part !== line) clipped++;
    kept.set(i, label + part);
    left -= label.length + part.length + 1;
  }
  for (const i of selection) if (kept.has(i)) output.push(kept.get(i)!);
  return { status: "ok", lines: output.join("\n"), scanned: lines.length, omitted: lines.length - kept.size,
    clipped, notes, ...(find ? { matches } : {}) };
}

// One call, not a file cache. Each unique range uses the host's read tool,
// including its environment, permission checks, gates and native limits.
// Fixed waves also make dispatch order independent of completion order.
export async function scan(
  files: readonly Range[], find: string | undefined,
  read: (range: Range, key: string) => Promise<ReadResult>, check: () => void,
): Promise<Excerpt[]> {
  const unique = new Map<string, number>();
  const ranges: Range[] = [];
  const order = files.map(file => {
    const key = JSON.stringify([file.path, file.offset ?? 1, file.limit ?? 2000]);
    const prior = unique.get(key);
    if (prior !== undefined) return prior;
    unique.set(key, ranges.length);
    return ranges.push(file) - 1;
  });
  const result: Excerpt[] = [];
  for (let i = 0; i < ranges.length; i += WIDTH) {
    check();
    const wave = await Promise.all(ranges.slice(i, i + WIDTH).map(async (range, j) => {
      const row = await read(range, "file-" + (i + j));
      check();
      return excerpt(row, range.offset ?? 1, find);
    }));
    result.push(...wave);
  }
  return order.map(i => result[i]!);
}
