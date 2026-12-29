import { screen } from "../auto-learn/defense.ts";
import type { Memory } from "../auto-learn/contract.ts";
import type { Choice, Command, Lesson, Library, Outcome, Result } from "./contract.ts";
import { markdown } from "./markdown.ts";

export const empty = (): Library => ({ mode: "off", revision: 0, active: [], drafts: [], history: [] });
export type Place = { scope: string; workspace: string };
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

function publish(book: Library, lesson: Lesson, now: number) {
  const older = book.active.find((l) => l.id === lesson.id);
  if (older) {
    let kept = 0;
    book.history = [{ ...older }, ...book.history].filter((l) => l.id !== lesson.id || ++kept <= 10).slice(0, 60);
    book.active = book.active.filter((l) => l.id !== lesson.id);
  }
  book.active.unshift({ ...lesson, at: now, version: ++book.revision });
}

function save(book: Library, place: Place, cmd: Command, now: number): Outcome {
  const { kind, name, version } = cmd;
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
  const key = (l: Lesson) => l.scope === location.scope && l.name === name;
  const previous = book.active.find(key);
  if (version !== (previous?.version ?? 0) || (previous && previous.kind !== kind)) return "conflict";
  const canonical = normalized(content);
  const duplicate = [...book.active, ...book.drafts].some(
    (l) =>
      l.scope === location.scope &&
      l.kind === kind &&
      normalized(l.content) === canonical &&
      (!key(l) || l.description === description),
  );
  if (duplicate) return "unchanged";
  if (book.drafts.some(key)) return "conflict";
  if (!previous && book.active.length >= maxEntries) return "limit";
  if (!previous && book.active.filter((l) => l.scope === location.scope).length >= maxLessons) return "limit";
  const lesson = {
    ...location,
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

export function agent(book: Library, place: Place, cmd: Command, now: number): Result {
  if (book.mode === "off") return { status: "off" };
  if (cmd.action === "save") return { status: save(book, place, cmd, now) };
  const available = book.active.filter((l) => l.scope === "" || l.scope === place.scope);
  if (cmd.action === "read") {
    const l = available.find((l) => l.name === cmd.name && l.kind === cmd.kind);
    return l
      ? { status: "ok", text: JSON.stringify({ version: l.version, markdown: markdown(l) }) }
      : { status: "invalid" };
  }
  // Compact index only. The agent chooses what is relevant and fetches bodies on demand.
  return {
    status: "ok",
    text: JSON.stringify({
      mode: book.mode,
      lessons: available.map(({ name, kind, description }) => ({ name, kind, description })),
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
    const taken = new Set([...book.active, ...book.drafts].map((row) => row.name));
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
      if (
        action === "accept" &&
        !current &&
        (book.active.length >= maxEntries || book.active.filter((l) => l.scope === draft.scope).length >= maxLessons)
      )
        return "limit";
      const next = { ...draft };
      book.drafts = book.drafts.filter((l) => l.id !== id);
      if (action === "accept") {
        publish(book, next, now);
        return "saved";
      }
    } else {
      if (!current || (action === "undo" && draft)) return "conflict";
      const old = book.history.find((l) => l.id === id);
      // A missing revision can mean retention expired, not that this was a creation.
      if (action === "undo" && !old && !current.original) return "conflict";
      const restore = old && { ...old, at: now, version: book.revision + 1 };
      book.active = book.active.filter((l) => l.id !== id);
      if (action === "forget") {
        book.history = book.history.filter((l) => l.id !== id);
        book.drafts = book.drafts.filter((l) => l.id !== id);
      } else if (restore) {
        book.history.splice(
          book.history.findIndex((l) => l.id === id),
          1,
        );
        book.active.unshift(restore);
      }
    }
  }
  book.revision++;
  return "saved";
}
