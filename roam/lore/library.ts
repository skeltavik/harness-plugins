import { screen } from "../auto-learn/defense.ts";
import type { Memory } from "../auto-learn/contract.ts";
import {
  maxAliases,
  type Choice,
  type Command,
  type Lesson,
  type Library,
  type Outcome,
  type Result,
} from "./contract.ts";
import { recall, type RecallIndex } from "./recall.ts";
import { markdown } from "./markdown.ts";

export const empty = (): Library => ({ mode: "off", revision: 0, active: [], drafts: [], history: [] });
export type Place = { scope: string; workspace: string; project?: boolean };
const maxLessons = 100;
const maxEntries = 300;
const maxDrafts = 50;
const privateNotes = { scope: "", workspace: "" };
const normalized = (s: string) => s.normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// Screen all model-authored fields together (including the reason). Allow Markdown
// line breaks and inline code, not pasted transcripts, HTML or credential dumps.
function clean(text: string) {
  return (
    !/```|\[REDACTED:|^---\s*$/im.test(text) &&
    screen(text.replace(/[\n\r\t`]/g, " "), undefined, 7000).action === "allow"
  );
}

const named = (row: Lesson, name?: string) => !!name && (row.name === name || row.aliases?.includes(name));
const pending = (book: Library, id: string) => book.drafts.some((d) => d.id === id || d.absorbed?.id === id);
const hasRoom = (book: Library, scope: string) =>
  book.active.length < maxEntries && book.active.filter((row) => row.scope === scope).length < maxLessons;

// Keep snapshots flat. A history row owns the second original for one undo.
// A source's earlier history predates this row, so one newest-first pass also
// drops unreachable branches after Forget or revision expiry.
function trimHistory(book: Library) {
  const live = new Set(book.active.map((l) => l.id));
  const counts = new Map<string, number>();
  book.history = book.history
    .filter((row) => {
      const count = counts.get(row.id) ?? 0;
      if (!live.has(row.id) || count >= 10) return false;
      counts.set(row.id, count + 1);
      if (row.absorbed) live.add(row.absorbed.id);
      return true;
    })
    .slice(0, 60);
}
function snapshot({ absorbed, ...lesson }: Lesson) {
  return { ...lesson, ...(lesson.aliases ? { aliases: [...lesson.aliases] } : {}) };
}
function publish(book: Library, lesson: Lesson, now: number) {
  const older = book.active.find((l) => l.id === lesson.id);
  const source = lesson.absorbed;
  const next = snapshot(lesson);
  if (older) {
    book.history.unshift({ ...snapshot(older), ...(source ? { absorbed: snapshot(source) } : {}) });
    if (source) next.aliases = [...(older.aliases ?? []), source.name, ...(source.aliases ?? [])];
    book.active = book.active.filter((l) => l.id !== lesson.id && l.id !== source?.id);
  }
  book.active.unshift({ ...next, at: now, version: ++book.revision });
  if (older) trimHistory(book);
}

function save(book: Library, place: Place, cmd: Command, now: number): Outcome {
  const { kind, name, version } = cmd;
  const merge = cmd.action === "merge";
  if (!merge && (cmd.other !== undefined || cmd.otherVersion !== undefined)) return "invalid";
  const description = cmd.description?.trim(),
    content = cmd.content?.trim(),
    reason = cmd.reason?.trim();
  if (
    !kind ||
    !name ||
    !slug.test(name) ||
    name.length > 64 ||
    !description ||
    !content ||
    !reason ||
    /[\r\n]/.test(description + reason) ||
    (kind === "memory" && content.length > 400)
  )
    return "invalid";
  if (!clean([name, description, content, reason].join("\n"))) return "blocked";
  const location = kind === "memory" ? privateNotes : place;
  const scoped = (row: Lesson) => row.scope === location.scope;
  const previous = book.active.find((row) => scoped(row) && named(row, name));
  if (version !== (previous?.version ?? 0) || (previous && (previous.name !== name || previous.kind !== kind)))
    return "conflict";
  const source = merge ? book.active.find((row) => scoped(row) && row.name === cmd.other) : undefined;
  if (merge) {
    if (
      !previous ||
      !source ||
      source.id === previous.id ||
      source.kind !== kind ||
      source.version !== cmd.otherVersion ||
      pending(book, source.id)
    )
      return "conflict";
    if ((previous.aliases?.length ?? 0) + (source.aliases?.length ?? 0) + 1 > maxAliases) return "limit";
  }
  const canonical = normalized(content);
  const duplicate = [...book.active, ...book.drafts].some(
    (l) =>
      scoped(l) &&
      l.kind === kind &&
      !(source && (l.id === source.id || l.id === previous?.id)) &&
      normalized(l.content) === canonical &&
      (l.name !== name || l.description === description),
  );
  if (duplicate) return "unchanged";
  if (book.drafts.some((l) => scoped(l) && l.name === name) || (previous && pending(book, previous.id)))
    return "conflict";
  if (!previous && !hasRoom(book, location.scope)) return "limit";
  const lesson: Lesson = {
    ...(previous?.aliases ? { aliases: [...previous.aliases] } : {}),
    ...(source ? { absorbed: snapshot(source) } : {}),
    scope: location.scope,
    workspace: location.workspace,
    original: !previous,
    id: previous?.id ?? String(book.revision + 1),
    kind,
    name,
    description,
    content,
    reason,
    at: now,
    version,
  };
  if (book.mode === "suggest") {
    if (book.drafts.length >= maxDrafts) return "limit";
    book.drafts.unshift(lesson);
    book.revision++;
    return "draft";
  }
  publish(book, lesson, now);
  return "saved";
}

export function agent(
  book: Library,
  place: Place,
  cmd: Command,
  now: number,
  focus: readonly string[] = [],
  cache?: RecallIndex,
  known?: string,
): Result & { token?: string } {
  if (book.mode === "off") return { status: "off" };
  if (cmd.action === "check") return { status: "ok" };
  if (cmd.action === "list" && cache)
    return { status: "ok", ...cache.prompt(book, place.scope, place.project !== false, focus, known) };
  if (place.project === false && cmd.action !== "list" && cmd.kind !== "memory") return { status: "denied" };
  if (cmd.action === "save" || cmd.action === "merge") return { status: save(book, place, cmd, now) };
  const available = book.active.filter((l) => l.scope === "" || (place.project !== false && l.scope === place.scope));
  if (cmd.action === "read" || cmd.action === "compare") {
    const first = available.find((l) => named(l, cmd.name) && l.kind === cmd.kind);
    if (!first) return { status: "invalid" };
    const detail = (l: Lesson) => ({
      name: l.name,
      kind: l.kind,
      version: l.version,
      reason: l.reason,
      markdown: markdown(l),
    });
    if (cmd.action === "read") return { status: "ok", text: JSON.stringify(detail(first)) };
    const second = available.find((l) => l.scope === first.scope && named(l, cmd.other));
    if (!second || first.id === second.id) return { status: "invalid" };
    return {
      status: "ok",
      text: JSON.stringify({ lessons: [detail(first), detail(second)], sameKind: first.kind === second.kind }),
    };
  }
  return {
    status: "ok",
    text: JSON.stringify({
      mode: book.mode,
      ...(place.project === false ? { skills: false } : {}),
      ...recall(available, focus),
    }),
  };
}

export function eligible(notes: readonly Memory[], book: Library) {
  const known = new Set(
    [...book.active, ...book.drafts].filter((l) => l.kind === "memory").map((l) => normalized(l.content)),
  );
  return notes.filter((n) => {
    const key = normalized(n.text);
    if (n.status !== "approved" || known.has(key) || !clean(n.text)) return false;
    known.add(key);
    return true;
  });
}

// Never copy activation, prior user consent, pending notes, IDs of people or receipts.
export function change(book: Library, input: Choice, now: number, legacy: readonly Memory[] = []): Outcome {
  if (input.revision !== book.revision) return "conflict";
  const { action, mode, id } = input;
  if (action === "mode") {
    if (!mode) return "invalid";
    book.mode = mode;
  } else if (action === "import") {
    const pending = eligible(legacy, book);
    if (!pending.length) return "unchanged";
    const direct = book.mode === "auto";
    const capacity = direct
      ? Math.min(
          maxDrafts,
          maxEntries - book.active.length,
          maxLessons - book.active.filter((l) => l.kind === "memory").length,
        )
      : maxDrafts - book.drafts.length;
    if (capacity <= 0) return "limit";
    const taken = new Set([...book.active, ...book.drafts].flatMap((row) => [row.name, ...(row.aliases ?? [])]));
    let next = book.revision + 1;
    for (const n of pending.slice(0, capacity)) {
      while (taken.has(`import-${next}`)) next++;
      const name = `import-${next++}`;
      const lesson: Lesson = {
        ...privateNotes,
        original: true,
        name,
        kind: "memory",
        description: Array.from(n.text).slice(0, 120).join(""),
        reason: "Auto-Learn",
        content: n.text,
        at: now,
        id: String(book.revision + 1),
        version: 0,
      };
      if (direct) publish(book, lesson, now);
      else {
        book.drafts.push(lesson);
        book.revision++;
      }
    }
    return direct ? "saved" : "draft";
  } else {
    const draft = book.drafts.find((l) => l.id === id);
    const current = book.active.find((l) => l.id === id);
    if (action === "accept" || action === "dismiss") {
      if (!draft || (current?.version ?? 0) !== draft.version) return "conflict";
      if (action === "accept" && !current && !hasRoom(book, draft.scope)) return "limit";
      const source = draft.absorbed;
      if (
        action === "accept" &&
        source &&
        !book.active.some((row) => row.id === source.id && row.version === source.version)
      )
        return "conflict";
      const next = { ...snapshot(draft), ...(source ? { absorbed: snapshot(source) } : {}) };
      book.drafts = book.drafts.filter((l) => l.id !== id);
      if (action === "accept") {
        publish(book, next, now);
        return "saved";
      }
    } else {
      if (!current || (action === "undo" && pending(book, current.id))) return "conflict";
      const old = book.history.find((l) => l.id === id);
      if (action === "undo" && !old && !current.original) return "conflict";
      if (action === "undo" && old?.absorbed && !hasRoom(book, current.scope)) return "limit";
      book.active = book.active.filter((l) => l.id !== id);
      if (action === "forget") {
        book.drafts = book.drafts.filter((l) => l.id !== id && l.absorbed?.id !== id);
        trimHistory(book);
      } else if (old) {
        const restore = snapshot(old);
        const source = old.absorbed && snapshot(old.absorbed);
        book.history.splice(
          book.history.findIndex((l) => l.id === id),
          1,
        );
        // Both restored versions must invalidate every outstanding read receipt.
        if (source) book.active.unshift({ ...source, at: now, version: ++book.revision });
        book.active.unshift({ ...restore, at: now, version: book.revision + 1 });
      }
    }
  }
  book.revision++;
  return "saved";
}
