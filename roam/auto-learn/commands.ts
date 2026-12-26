import { features, type Command, type Feature, type Result, type Snapshot } from "./contract.ts";
import { contextFor } from "./context.ts";
import { change, MAX_TEXT, snapshotAt } from "./engine.ts";

const browse = ["status", "query", "event", "offset", "limit"];
const options: Record<Exclude<Command["action"], Feature | "sweep" | "deep_sweep" | "english_on" | "english_off">, string[]> = {
  status: [], thoughts: [], thoughts_on: [], thoughts_off: [], verdict: ["id", "verdict"], defense: [], defense_set: ["policy"], enable: [], pause: [], dream_on: [], dream_off: [], dream_now: [], history: ["offset", "limit"],
  list: browse, search: browse, graph: browse, inspect: ["id", "event"],
  add: ["text"], edit: ["text", "id"], approve: ["id"], forget: ["id"],
};

const success = {
  enable: "Auto-Learn enabled.", pause: "Auto-Learn paused.", add: "Draft added for review.",
  edit: "Edited. Approval required again.", approve: "Note approved.", forget: "Note forgotten.",
};

const fold = (text: string) => text.normalize("NFKC").toLowerCase();

// Permissions belong to the caller. Only explicit read actions can return note contents.
export function command(s: Snapshot, c: Command, now: number): { snapshot: Snapshot; result: Result } {
  const fail = (message: string) => ({ snapshot: s, result: { ok: false, message } });
  const { action, event, offset = 0, limit = 10 } = c;
  if (action === "english_on" || action === "english_off") return fail("Requires confirmed storage settings.");
  if (action === "sweep" || action === "deep_sweep") return fail("Requires a confirmed historical sweep.");
  if (features.some(f => f === action)) return fail("Requires the personal atlas.");
  if (!Object.hasOwn(options, action) || Object.entries(c).some(([field, value]) => value !== undefined &&
      field !== "action" && field !== "revision" && !options[action as keyof typeof options].includes(field))) {
    return fail("Unsupported action or option.");
  }
  if (s.revision < 0 || (c.revision !== undefined && c.revision !== s.revision)) return fail("Stale revision. Read again.");
  if (action === "status") {
    return { snapshot: s, result: { ok: true, message: s.enabled ? success.enable : success.pause,
      enabled: s.enabled, revision: s.revision, total: s.nodes.length, pending: s.nodes.filter(n => n.status === "pending").length } };
  }
  if (!s.enabled && action !== "enable" && action !== "pause") return fail("Auto-Learn is off. No agent access to notes.");
  if (action === "thoughts" || action === "thoughts_on" || action === "thoughts_off" || action === "verdict") {
    if (action === "verdict" && (!c.id || !c.verdict)) return fail("Provide the suggested note id and verdict.");
    return { snapshot: s, result: { ok: true, message: "Thoughts", revision: s.revision } };
  }
  if (action === "defense" || action === "defense_set") {
    if (action === "defense_set" && (!c.policy || c.revision === undefined)) return fail("Provide policy and current revision.");
    return { snapshot: s, result: { ok: true, message: "Memory Defense", revision: s.revision } };
  }
  if (action === "dream_on" || action === "dream_off" || action === "dream_now")
    return { snapshot: s, result: { ok: true, message: "Dreaming", revision: s.revision } };
  if (action === "enable" || action === "pause" || action === "add" || action === "edit" || action === "approve" || action === "forget") {
    if ((action === "edit" || action === "approve" || action === "forget") && (!c.id || c.revision === undefined)) {
      return fail("Provide the note id and current revision.");
    }
    const same = (action === "enable" && s.enabled) || (action === "pause" && !s.enabled);
    const snapshot = same ? s : change(s, { ...c, action, revision: s.revision }, now, "agent");
    if (!snapshot) {
      if (action === "approve") return fail("Approval failed. Check the pending note and conflicting approved notes.");
      if (action === "add" || action === "edit") return fail("Draft rejected. Check length, safety, duplicates and capacity.");
      return fail("No change. Check the note id and current state.");
    }
    const result: Result = { ok: true, message: success[action], enabled: snapshot.enabled, revision: snapshot.revision };
    if (action === "add") result.id = snapshot.nodes.at(-1)!.id;
    return { snapshot, result };
  }

  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 20) {
    return fail("Use a nonnegative offset and a limit of 1–20.");
  }
  if (event !== undefined && (!Number.isSafeInteger(event) || event < 0 || event >= s.events.length)) {
    return fail("Select a zero-based event index from retained history.");
  }
  // Historical reads are not a revision token for writes, even at the last event.
  const view = event === undefined ? s : snapshotAt(s, event);
  const read = (message: string, fields: Partial<Result>) => {
    const result: Result = { ok: true, message, enabled: view.enabled, ...fields };
    if (event === undefined) result.revision = s.revision;
    return { snapshot: s, result };
  };
  const end = offset + limit;
  const page = (total: number) => end < total ? { total, next: end } : { total };
  if (action === "history") {
    return read("Retained events, oldest first (zero-based).", { events: s.events.slice(offset, end), ...page(s.events.length) });
  }
  if (action === "inspect") {
    const note = view.nodes.find(n => n.id === c.id);
    if (!note) return fail("Note not found in this view.");
    const records = contextFor(note, view.nodes).slice(0, 20);
    return read("Note and direct links.", { notes: [note], ...(records.length ? { records } : {}), edges: view.edges.filter(e => e.a === note.id || e.b === note.id) });
  }
  if ((action === "search" || c.query !== undefined) && (!c.query?.trim() || c.query.length > MAX_TEXT)) {
    return fail("Provide a nonempty search query up to 240 characters.");
  }
  const terms = fold(c.query ?? "").trim().split(/\s+/u);
  const matches = view.nodes.filter(n => {
    if (c.status !== undefined && n.status !== c.status) return false;
    const text = fold(n.text);
    return terms.every(term => text.includes(term));
  });
  const notes = matches.slice(offset, end);
  if (action !== "graph") return read("Matching notes.", { notes, ...page(matches.length) });
  // Keep cross-page links, but never include IDs excluded by the user's filters.
  const included = new Set(matches.map(n => n.id)), visible = new Set(notes.map(n => n.id));
  const edges = view.edges.filter(({ a, b }) => included.has(a) && included.has(b) && (visible.has(a) || visible.has(b)));
  return read("Links may span matching pages.", { notes, edges, ...page(matches.length) });
}
