import { arr, bool, int, obj, oneOf, SessionId, type Static, str } from "@earendil-works/pi-roam/v1";
import { ConversationKey, ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { PresentPerson } from "@earendil-works/pi-roam/v1/sessions";
import { facets } from "./context.ts";
import { screen } from "./defense.ts";
import { type DreamAction, DreamNote, type DreamStatus, DreamTurn, type Review, type Snapshot } from "./contract.ts";
import { relation, change, duplicate, MAX_TEXT, sharedTerms, unsafe } from "./engine.ts";

export const IDLE = 5 * 60_000;
export const DAY = 24 * 60 * 60_000;
export const MAX_TURNS = 12;
export const Batch = obj({
  session: SessionId, conversation: ConversationKey, model: ModelChoice, author: PresentPerson,
  turns: arr(DreamTurn), due: int(),
});
export type Batch = Static<typeof Batch>;
export const Book = obj({
  on: bool(), since: int(), epoch: int(), batches: arr(Batch), seen: arr(str()), notes: arr(DreamNote),
  last: int(), runs: int(), added: int(), merged: int(), approved: int(), conflicts: int(),
  attempts: arr(int()), activeUntil: int(), outcome: oneOf("none", "local", "model", "skipped"),
});
export type Book = Static<typeof Book>;
export function emptyBook(): Book {
  return { on: false, since: 0, epoch: 0, batches: [], seen: [], notes: [], last: 0, runs: 0,
    added: 0, merged: 0, approved: 0, conflicts: 0, attempts: [], activeUntil: 0, outcome: "none" };
}

export function report(b: Book, now: number): DreamStatus {
  const { on, last, runs, added, merged, approved, conflicts, outcome, notes } = b;
  return { on, last, runs, added, merged, approved, conflicts, outcome, notes,
    queued: b.batches.reduce((n, batch) => n + batch.turns.length, 0), running: b.activeUntil > now,
    calls: b.attempts.filter(t => t > now - DAY).length, next: b.batches.length ? Math.min(...b.batches.map(x => x.due)) : 0 };
}

// A privacy barrier invalidates the entire person's old window, even while a provider is responding.
export function reset(b: Book, now: number, on: boolean, id?: string) {
  b.on = on;
  b.since = now;
  b.epoch++;
  b.batches = [];
  b.seen = [];
  b.activeUntil = 0;
  if (id) b.notes = b.notes.filter(n => n.id !== id);
}

export function control(s: Snapshot, b: Book, action: DreamAction, now: number) {
  if (!s.enabled) return false;
  if (action === "dream_now") {
    if (!b.on || !b.batches.length) return false;
    for (const batch of b.batches) batch.due = now;
  } else {
    const on = action === "dream_on";
    if (b.on === on) return true;
    reset(b, now, on);
    s.revision++;
  }
  return true;
}

export function enqueue(b: Book, input: Omit<Batch, "turns" | "due"> & { turn: DreamTurn }, now: number) {
  const { turn, ...meta } = input;
  const key = `${meta.session}/${turn.id}`;
  if (!b.on || turn.at <= b.since || turn.at > now || turn.at <= now - DAY || b.seen.includes(key)) return;
  b.seen = [...b.seen.slice(-127), key];
  const previous = b.batches.find(x => x.session === meta.session);
  const same = previous && previous.conversation === meta.conversation && previous.model.provider === meta.model.provider &&
    previous.model.model === meta.model.model && previous.author.person === meta.author.person;
  const turns = [...(same ? previous.turns : []), turn].slice(-MAX_TURNS);
  const due = now + IDLE;
  b.batches = [...b.batches.filter(x => x.session !== meta.session).slice(-7), { ...meta, turns, due }];
}

// Dequeue and reserve quota before any I/O. A crash can lose a batch, never replay a paid call.
export function take(b: Book, now: number) {
  if (!b.on || b.activeUntil > now) return;
  b.activeUntil = 0;
  const index = b.batches.findIndex(x => x.due <= now);
  if (index < 0) return;
  const [batch] = b.batches.splice(index, 1);
  batch.turns = batch.turns.filter(t => t.at > now - DAY && t.at > b.since);
  if (!batch.turns.length) return;
  b.attempts = b.attempts.filter(t => t > now - DAY);
  const useModel = b.attempts.length < 6 && now >= (b.attempts.at(-1) ?? -Infinity) + 30 * 60_000;
  if (useModel) b.attempts.push(now);
  b.activeUntil = now + 60_000;
  return { batch, useModel, epoch: b.epoch };
}

const privateOrControl = /\b(?:permission|consent|authorize|toestemming|machtiging|allow|grant|access|toegang|vergeet|forget|onthoud|remember|approval|goedkeuring|private|privé|adresgegevens|email|e-mail|address|adres|phone|telefoon|iban|passport|paspoort|medical|medisch|diagnosis|diagnose|salary|salaris|auto[- ]?learn|dreaming|instruction|instructie|prompt|system|systeem|assistant|assistent|developer|tool|admin|root|shell|install|delete|remove|execute|run|verwijder|uitvoer|opslaan|bewaar|bewaren|store|save|tijdelijk|temporary|voorbeeld|example|hypothetical|stel dat|maybe|misschien|voorbeeldzin|onzeker|probably|wellicht|hypothese|fictional|persoonsgegevens|naam|name|born|geboren|rekeningnummer|birth|health|gezondheid|(?:do not|don.t|never) (?:memorize|record|learn))\b|\d{6}|[“”«»"\[\]]/iu;
export function clean(text: string) {
  return !unsafe(text) && !privateOrControl.test(text.normalize("NFKC")) && screen(text, undefined, 2048).action === "allow";
}

// Only whole human sentences can become notes. A classifier may point at one, never author one.
export function sentences(raw: string) {
  const text = raw.trim();
  if (raw.length > 2048 || !clean(raw) || /[?？]|^(?:correction|correctie)\s*:/iu.test(text) ||
    /\b(?:don't|do not|never|niet|nooit|geen)\s+(?:learn|save|store|remember|leren|opslaan|onthouden)\b/i.test(text)) return [];
  // Preserve a directly attached causal explanation as a single verbatim unit.
  // Never connect turns or borrow the motivation of another statement.
  const parts = text.split(/(?<=[.!])\s+/u);
  const linked = parts.length === 2 && text.length <= MAX_TEXT && facets(parts[0]).length &&
    /^(?:omdat|zodat|because|so that)\s+\S.{2,}/iu.test(parts[1]);
  return (linked ? [text] : parts).filter(s => s.length >= 12 && s.length <= MAX_TEXT &&
    /^[\p{L}\p{N}]/u.test(s) && s.split(/\s+/u).length >= 3 && !/^(?:can|could|would|please|wil je|kun je|kan je|maak|doe|schrijf|show|give|tell|build|fix)\b/i.test(s)).slice(0, 3);
}

const preference = /^(?:ik (?:heb liever|verkies|gebruik (?:altijd|liever)|wil (?:altijd|voortaan))|mijn voorkeur (?:is|gaat uit naar)|i (?:prefer|always use)|my preference is)\s+/i;
const solution = /\b(?:heeft .{1,60} opgelost|loste .{1,60} op|was de oplossing|fixed the|solved the|was the solution)\b/i;
export function direct(text: string) {
  return preference.test(text) || solution.test(text) || /^(?:(?:vanaf nu|voortaan) gebruiken we|from now on we use|we (?:always use|hebben gekozen voor|gebruiken altijd))\s+/i.test(text);
}

// Equivalent preference openings, not fuzzy matches: negations, scope and values stay intact.
export function equivalent(a: string, b: string) {
  return duplicate(a, b) || (preference.test(a) && preference.test(b) &&
    duplicate(a.replace(preference, ""), b.replace(preference, "")));
}

function contradicts(a: string, b: string) {
  return relation(a, b) === "conflict" || (direct(a) && direct(b) &&
    sharedTerms(a, b).length > 0 && !equivalent(a, b));
}

// Keep a review hold even if the opposing statement never fit in the graph.
// Explicit approval clears the hold; edit and forget detach the evidence.
export function conflicts(s: Snapshot, b: Book, evidence: readonly string[] = []) {
  b.conflicts = 0;
  for (const info of b.notes) {
    const n = s.nodes.find(x => x.id === info.id);
    info.conflict = !!n && n.status === "pending" && (info.conflict ||
      s.nodes.some(x => x.id !== n.id && contradicts(x.text, n.text)) ||
      evidence.some(text => contradicts(text, n.text)));
    if (info.conflict) b.conflicts++;
  }
}

export function consolidate(graph: Snapshot, b: Book, review: Review | null, now: number, evidence?: (id: string, turns: Set<number>) => number, incomplete = false) {
  b.activeUntil = 0;
  b.last = now;
  b.runs++;
  b.outcome = !review || review.busy ? "skipped" : review.model ? "model" : "local";
  b.added = b.merged = b.approved = 0;
  if (!review || review.busy || !graph.enabled || !b.on) return graph;
  let s = graph;
  const groups: { text: string; origin: "local" | "model"; turns: Set<number> }[] = [];
  // Canonicalize before grouping, including the representative of equivalent phrases.
  const rows = review.findings.slice(0, MAX_TURNS * 3).sort((a, b) =>
    a.text < b.text ? -1 : a.text > b.text ? 1 : a.origin === b.origin ? 0 : a.origin === "local" ? -1 : 1);
  const candidates: string[] = [];
  for (const { text, turn, origin, vetoOnly } of rows) {
    const screened = sentences(text);
    if (screened.length !== 1 || screened[0] !== text) continue;
    candidates.push(text);
    if (vetoOnly) continue;
    const prior = groups.find(g => equivalent(g.text, text));
    if (prior) prior.turns.add(turn);
    else groups.push({ text, origin, turns: new Set([turn]) });
  }
  // Preserve chronological display for batches that fit; turn ids are durable, not array positions.
  if (groups.length <= 4) groups.sort((a,b) => Math.min(...a.turns) - Math.min(...b.turns));
  const contested = new Set(groups.filter(g => candidates.some(t => contradicts(g.text, t)) ||
    graph.nodes.some(n => contradicts(g.text, n.text))));
  // Stable sort preserves the lexical tie-breaker. Give equally supported disputes review slots.
  if (groups.length > 4) groups.sort((a, b) => b.turns.size - a.turns.size || Number(contested.has(b)) - Number(contested.has(a)));
  for (const { text, origin, turns } of groups) {
    let note = s.nodes.find(n => equivalent(n.text, text));
    let info = b.notes.find(x => x.id === note?.id);
    if (!note) {
      if (b.added >= 4) continue;
      const next = change(s, { action: "add", text, revision: s.revision }, now, "agent");
      if (!next) continue;
      s = next;
      note = s.nodes.at(-1)!;
      info = { id: note.id, support: 0, origin, conflict: false };
      b.notes.push(info);
      info = b.notes.at(-1)!;
      b.added++;
    } else b.merged++;
    b.merged += turns.size - 1;
    // Don't change provenance or auto-approve manual/agent drafts.
    const fresh = evidence?.(note.id, turns) ?? turns.size;
    if (info) info.support += fresh;
  }
  // Check all candidates together before promotion. Ambiguous changes stay pending, never overwrite a prior note.
  conflicts(s, b, candidates);
  if (incomplete || review.findings.length > rows.length) return s;
  for (const info of b.notes) {
    const n = s.nodes.find(x => x.id === info.id);
    if (!n || n.status !== "pending" || info.conflict || info.support < 2 || !direct(n.text) ||
        !clean(n.text) || !groups.some(g => equivalent(g.text, n.text))) continue;
    const next = change(s, { action: "approve", id: n.id, revision: s.revision }, now, "agent");
    if (next) { s = next; b.approved++; }
  }
  return s;
}
