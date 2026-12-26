import type { Atlas, Command, Defense, Feature, Memory, Result, Snapshot } from "./contract.ts";
import { change, MAX_NODES } from "./engine.ts";
import { audit, screen } from "./defense.ts";
import { key } from "./semantic.ts";
import { relation } from "../../pi/auto-learn/src/knowledge.mjs";

export const emptyAtlas = (): Atlas => ({
  archived: [], periods: [], aliases: [], links: [], views: [], documents: [], confirmations: [],
  checks: 0, selected: 0, recalls: 0, matched: 0, reviewed: 0, units: 0, last: 0, inputTokens: 0, outputTokens: 0, costMicros: 0, metered: 0,
});
export const mutations = {
  retire: ["id"], restore: ["id"], supersede: ["id", "target"], purge: ["id"],
  link: ["id", "target", "relation"], unlink: ["id", "target", "relation"],
  alias: ["id", "title", "text"], unalias: ["id", "text"],
  model_save: ["title", "query"], page_save: ["title", "query"], view_remove: ["id"],
  document_add: ["title", "bank", "passage"], document_remove: ["id"],
} satisfies Partial<Record<Feature, string[]>>;

export function detach(a: Atlas, id: string, erase = true) {
  a.links = a.links.filter(l => l.a !== id && l.b !== id);
  a.aliases = a.aliases.filter(x => x.id !== id);
  a.confirmations = a.confirmations.filter(x => x.id !== id);
  if (!erase) return;
  a.periods = a.periods.filter(x => x.id !== id).map(p => p.by === id ? { id: p.id, from: p.from, until: p.until } : p);
  a.archived = a.archived.filter(n => n.id !== id);
}

export function asOf(s: Snapshot, a: Atlas, at: number): Memory[] {
  const valid = new Map(a.periods.filter(p => p.from <= at && p.until > at).map(p => [p.id, p.from]));
  return [...s.nodes, ...a.archived].flatMap(n => {
    if (n.status !== "approved") return [];
    const from = valid.get(n.id);
    return from !== undefined ? [{ ...n, updated: from }] : [];
  }).concat(s.nodes.filter(n => n.status === "approved" && n.updated <= at && !valid.has(n.id)));
}

// Called only in the same Chord transaction as the library mutation. Validate
// everything first: returning a refusal must not commit a partial replacement.
export function curate(s: Snapshot, a: Atlas, d: Defense, c: Command, now: number, app = false): Result {
  const fail = (message: string): Result => ({ ok: false, message });
  const clean = (text: string, max = 240) => {
    const decision = screen(text, d.policy, max);
    if (decision.action === "allow") return true;
    audit(d, app ? "app" : "agent", { ...decision, action: "block" }, now);
    return false;
  };
  if (!s.enabled && !app) return fail("Learning paused.");
  if (!Object.hasOwn(mutations, c.action) || c.revision !== s.revision) return fail("Check action and revision.");
  const fields: string[] = mutations[c.action as keyof typeof mutations];
  if (Object.entries(c).some(([k, v]) => v !== undefined && !["action", "revision", ...fields].includes(k)) ||
      fields.some(k => !String(c[k as keyof Command] ?? "").trim())) return fail("Invalid or missing fields.");
  const bad = () => fail("Check safety, capacity, current status and references.");
  const { action, id, target } = c;
  const title = c.title?.trim() ?? "", text = c.text?.trim() ?? "";
  const live = (id?: string) => s.nodes.find(n => n.id === id && n.status === "approved");
  const old = live(id);
  let resultId = id;
  if (action === "retire" || action === "supersede") {
    if (!old || a.archived.length >= MAX_NODES || a.periods.length >= 8192) return bad();
    let next = change(s, { revision: s.revision, action: "forget", id }, now);
    if (!next) return bad();
    if (action === "supersede") {
      const replacement = next.nodes.find(n => n.id === target && n.status === "pending");
      if (!replacement || !clean(replacement.text)) return bad();
      next = change(next, { revision: next.revision, action: "approve", id: target }, now);
      if (!next) return bad();
      resultId = target;
    }
    a.archived.push({ ...old });
    a.periods.push({ id: old.id, from: old.updated, until: now, ...(target ? { by: target } : {}) });
    detach(a, old.id, false);
    Object.assign(s, next);
  } else if (action === "restore" || action === "purge") {
    const note = a.archived.find(n => n.id === id);
    if (!note) return bad();
    if (action === "purge") detach(a, note.id);
    else {
      if (s.nodes.length >= MAX_NODES || !clean(note.text) || s.nodes.some(n => relation(n.text, note.text) !== "unrelated")) return bad();
      const next = change({ ...s, nodes: [...s.nodes, { ...note, status: "pending" }] }, { action: "approve", id, revision: s.revision }, now);
      if (!next) return bad();
      a.archived = a.archived.filter(n => n.id !== id);
      Object.assign(s, next);
    }
  } else if (action === "alias" || action === "unalias") {
    if (!old) return bad();
    const matches = (x: Atlas["aliases"][number]) => key(x.alias) === key(text);
    if (action === "alias") {
      if (key(title).length < 2 || key(text).length < 2 || key(title) === key(text) || !clean(title, 64) || !clean(text, 64) || !clean(old.text) || !old.text.toLowerCase().includes(title.toLowerCase()) ||
          !/^[\p{L}\d_. -]{2,64}$/u.test(text) || a.aliases.some(matches) || a.aliases.length >= 512) return bad();
      a.aliases.push({ id: old.id, name: title, alias: text });
    } else {
      const next = a.aliases.filter(x => x.id !== id || !matches(x));
      if (next.length === a.aliases.length) return bad();
      a.aliases = next;
    }
  } else if (action === "link" || action === "unlink") {
    const other = live(target);
    if (!old || !other || old === other || id === target || !c.relation) return bad();
    const keep = a.links.filter(l => !(l.a === id && l.b === target && l.kind === c.relation));
    if (action === "link") {
      if (keep.length !== a.links.length || keep.length >= 4096 || !clean(old.text) || !clean(other.text)) return bad();
      a.links.push({ a: old.id, b: other.id, kind: c.relation, at: now });
    } else {
      if (keep.length === a.links.length) return bad();
      a.links = keep;
    }
  } else if (action === "view_remove") {
    if (!a.views.some(v => v.id === id)) return bad();
    a.views = a.views.filter(v => v.id !== id);
  } else if (action === "model_save" || action === "page_save") {
    const query = c.query!.trim();
    if (!clean(title, 100) || !clean(query) || a.views.length >= 40) return bad();
    resultId = "v" + (s.revision + 1);
    a.views.push({ id: resultId, title, query, kind: action === "page_save" ? "page" : "model", at: now });
  } else if (action === "document_remove") {
    if (!a.documents.some(doc => doc.id === id)) return bad();
    a.documents = a.documents.filter(doc => doc.id !== id);
  } else if (action === "document_add") {
    const bank = c.bank!.trim();
    const lines = c.passage!.split(/\r?\n/);
    if (!clean(bank, 64) || !clean(title, 100) || a.documents.length >= 64 ||
        lines.length > 256 || c.passage!.length > 16000 || lines.some(l => !clean(l, 2048)) ||
        a.documents.reduce((n, item) => n + item.lines.join("\n").length, 0) + c.passage!.length > 256000) return bad();
    // Reject split instructions/secrets as well. Never silently rewrite a reference.
    const flattened = lines.join(" ");
    for (let i = 0; i < flattened.length; i += 1024) if (!clean(flattened.slice(i, i + 2048), 2048)) return bad();
    resultId = "d" + (s.revision + 1);
    a.documents.push({ id: resultId, title, bank, at: now, lines });
  } else return bad();
  if (s.revision === c.revision) s.revision++;
  return { ok: true, message: "Personal atlas updated.", revision: s.revision, ...(resultId ? { id: resultId } : {}) };
}
