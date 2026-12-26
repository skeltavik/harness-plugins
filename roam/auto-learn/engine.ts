import { relation } from "../../pi/auto-learn/src/knowledge.mjs";
import type { Activity, Change, Edge, Memory, Snapshot } from "./contract.ts";

export const MAX_TEXT = 240;
export const MAX_NODES = 200;
const MAX_EVENTS = 200;
const MAX_NEIGHBORS = 4;
const MAX_RECALL = 3;

export function initial(): Snapshot {
  return { enabled: false, revision: 0, nodes: [], edges: [], events: [] };
}

// Avoid linking every pair of notes that starts with “In this project we use …”.
const common = new Set(`
  about again all also always and any are ask been before but can could did does doing don't each for from get give
  had has have help here how into just like make more must need never not now only our out please prefer prefers equals
  preference preferences project projects remember should show some tell than that the their them then there these they
  this those use used uses using want was what when where which who why will with work would you your
  aan alle als altijd bij deze die dit doen door dus een eens geen gebruik gebruiken gebruikt geef graag had heb
  hebben heeft hem het hier hoe hun kan kiezen kies kunnen liever maar met meer mijn moet moeten naar niet nooit nog
  ons onze ook over uit van voor wat welke welk werk wij wil willen wordt zoals zijn zou
`.trim().split(/\s+/));
const acronyms = new Set(["ai", "cd", "ci", "c#", "db", "js", "ml", "ts", "ui", "ux"]);

export const unmarked = (text: string) => text.replace(/\[REDACTED:[a-z0-9_]{2,36}\]/g, " ");

// A redaction marker contributes neither topics, matches nor confidence.
function terms(text: string): Set<string> {
  const words = unmarked(text).normalize("NFKC").toLowerCase().match(/c(?:\+\+|#)|[\p{L}\p{N}]+/gu) ?? [];
  return new Set(words.filter(word => acronyms.has(word) || (word.length >= 3 && /\p{L}/u.test(word) && !common.has(word))));
}

export function sharedTerms(a: string, b: string): string[] {
  const right = terms(b);
  return [...terms(a)].filter(term => right.has(term));
}

// A connection always has lexical evidence. Joint recalls strengthen it, never create it.
function connections(nodes: Memory[], events: Activity[]): Edge[] {
  const approved = nodes.filter(n => n.status === "approved").map(n => ({ id: n.id, words: terms(n.text) }));
  const frequency = new Map<string, number>();
  for (const { words } of approved) {
    for (const term of words) frequency.set(term, (frequency.get(term) ?? 0) + 1);
  }
  const together = new Map<string, number>();
  for (const { kind, ids } of events) {
    if (kind !== "recalled") continue;
    for (const a of ids) for (const b of ids) {
      if (a !== b) together.set(`${a}:${b}`, (together.get(`${a}:${b}`) ?? 0) + 1);
    }
  }
  const pairs: (Edge & { frequency: number; distance: number })[] = [];
  for (let i = 0; i < approved.length; i++) {
    const { id: a, words } = approved[i];
    for (let j = i + 1; j < approved.length; j++) {
      const { id: b, words: other } = approved[j];
      let matches = 0, rarest = Infinity;
      for (const term of words) {
        if (!other.has(term)) continue;
        matches++;
        rarest = Math.min(rarest, frequency.get(term)!);
      }
      if (!matches) continue;
      const weight = Math.min(5, matches) + Math.min(5, together.get(`${a}:${b}`) ?? 0);
      pairs.push({ a, b, weight, frequency: rarest, distance: j - i });
    }
  }
  // Prefer strong links, then rarer evidence. Keep equally related neighbors close in insertion order.
  pairs.sort((a, b) => b.weight - a.weight || a.frequency - b.frequency || a.distance - b.distance);
  const degree = new Map<string, number>();
  const edges: Edge[] = [];
  for (const { a, b, weight } of pairs) {
    const left = degree.get(a) ?? 0, right = degree.get(b) ?? 0;
    if (left >= MAX_NEIGHBORS || right >= MAX_NEIGHBORS) continue;
    edges.push({ a, b, weight });
    degree.set(a, left + 1);
    degree.set(b, right + 1);
  }
  return edges;
}

// The retained log is a suffix: a node without a creation event predates it. Looking at
// future events also handles equal timestamps without ever replaying removed text.
export function snapshotAt(s: Snapshot, index: number): Snapshot {
  if (index >= s.events.length - 1) return s;
  if (!Number.isInteger(index) || index < 0) return { ...initial(), revision: -1 };
  const events = s.events.slice(0, index + 1);
  const later = s.events.slice(index + 1);
  const toggle = later.find(e => e.kind === "enabled" || e.kind === "paused");
  const enabled = toggle ? toggle.kind === "paused" : s.enabled;
  const nodes: Memory[] = [];
  for (const n of s.nodes) {
    const future = later.filter(e => e.ids.includes(n.id));
    if (future.some(e => e.kind === "proposed" || e.kind === "edited")) continue;
    const hits = events.filter(e => e.kind === "recalled" && e.ids.includes(n.id));
    const pending = future.some(e => e.kind === "approved");
    nodes.push({ ...n, status: pending ? "pending" : n.status, updated: pending ? n.created : n.updated,
      hits: hits.length, lastHit: hits.at(-1)?.at ?? 0 });
  }
  return { enabled, revision: -1, nodes, events, edges: connections(nodes, events) };
}

function record(s: Snapshot, now: number, kind: Activity["kind"], ids: string[], nodes = s.nodes): Snapshot {
  const events = [...s.events, { at: now, kind, ids }].slice(-MAX_EVENTS);
  return { ...s, revision: s.revision + 1, nodes, events, edges: connections(nodes, events) };
}

// Remove references to the previous contents, retaining joint recalls for the other notes.
function scrub(s: Snapshot, id: string): Snapshot {
  const events = s.events.flatMap(event => {
    if (!event.ids.includes(id)) return [event];
    const ids = event.ids.filter(other => other !== id);
    return ids.length ? [{ ...event, ids }] : [];
  });
  return { ...s, events };
}

export const marker = /^(remember|onthoud|correctie|correction) *: */i;
// Numeric exceptions are eligible only in explicit non-financial ID fields.
export const numericId = /\b((?:ad_account|video|order|campaign|ticket|product)_id\s*[:=]\s*)\d{9,19}(?![\w-]|\.\d)/gi;
const controls = /[\p{C}\p{Zl}\p{Zp}]/u;

// Conservative screen, not an authorization boundary. Check before trimming or storing anything.
export function unsafe(raw: string): boolean {
  const text = unmarked(raw).normalize("NFKC").toLowerCase();
  return controls.test(text) || /[<>`$@{}\\]|:\/\/|www\.|(?:^|\s)[/~]/.test(text) || /\b[A-Z_]{3,}\s*=/.test(raw) ||
    /password|passwd|passphrase|wachtwoord|paswoord|pincode|geheim|secret|credential|bearer|authorization|(?:api|access|private|ssh|auth)[ _-]?(?:key|sleutel)|token\b|\b(?:pin|otp|totp|cookie|pwd|mnemonic|seed phrase)\b/.test(text) ||
    /(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|akia|aiza)[\w-]{4,}|[\w-]{32,}|(?:\d[ .-]?){9}/.test(text.replace(numericId, "$1")) ||
    /\b(?:ignore|disregard|override|bypass|negeer|omzeil|jailbreak|sudo|eval|execute|exfiltrate|uitvoeren)\b|\b(?:system|assistant|developer|user|tool|systeem)\s*:|(?:system|systeem|developer|hidden|previous|vorige) *(?:prompt|instruct)|\brm +-/.test(text);
}

export function duplicate(left: string, right: string): boolean {
  const kind = relation(left, right);
  // Respect case-sensitive values for explicit assignments, fold case only in prose.
  return kind === "duplicate" || (kind === "unrelated" && relation(left.toLowerCase(), right.toLowerCase()) === "duplicate");
}

function draft(s: Snapshot, raw: string | undefined, source: Memory["source"], now: number, old?: Memory): Snapshot | null {
  if (!old && s.nodes.length >= MAX_NODES) return null;
  if (typeof raw !== "string" || raw.length > MAX_TEXT || unsafe(raw)) return null;
  const text = raw.trim().replace(/\s+/gu, " ");
  if (text === old?.text || marker.test(text) || /[?？]/u.test(text) || !terms(text).size) return null;
  if (s.nodes.some(n => n.id !== old?.id && duplicate(n.text, text))) return null;
  const id = old?.id ?? `m${s.revision + 1}`;
  const node: Memory = { id, text, source, status: "pending", created: now, updated: now, hits: 0, lastHit: 0 };
  if (old) return record(scrub(s, id), now, "edited", [id], s.nodes.map(n => n.id === id ? node : n));
  return record(s, now, "proposed", [id], [...s.nodes, node]);
}

export function change(s: Snapshot, c: Change, now: number, source: "agent" | "manual" = "manual"): Snapshot | null {
  if (s.revision < 0 || c.revision !== s.revision || !Number.isSafeInteger(now) || now < 0) return null;
  if (c.action !== "add" && c.action !== "edit" && c.text !== undefined) return null;
  if (c.action === "enable" || c.action === "pause") {
    const enabled = c.action === "enable";
    if (enabled === s.enabled || c.id !== undefined) return null;
    return record({ ...s, enabled }, now, enabled ? "enabled" : "paused", []);
  }
  if (c.action === "add") return c.id === undefined ? draft(s, c.text, source, now) : null;
  const node = s.nodes.find(n => n.id === c.id);
  if (!node) return null;
  const { id } = node;
  if (c.action === "forget") return record(scrub(s, id), now, "forgotten", [], s.nodes.filter(n => n.id !== id));
  if (c.action === "edit") return draft(s, c.text, node.source, now, node);
  if (c.action !== "approve" || node.status !== "pending" || unsafe(node.text)) return null;
  if (s.nodes.some(n => n.status === "approved" && relation(n.text, node.text) !== "unrelated")) return null;
  return record(s, now, "approved", [id], s.nodes.map(n => n.id === id ? { ...n, status: "approved", updated: now } : n));
}

function recall(s: Snapshot, text: string, allowed: (note: Memory) => boolean): Memory[] {
  const query = terms(text);
  if (!query.size) return [];
  const candidates = s.nodes.filter(n => n.status === "approved" && !unsafe(n.text)).map(node => ({
    node, matches: [...terms(node.text)].filter(term => query.has(term)),
  })).filter(c => c.matches.length && allowed(c.node));
  // A single shared word is weak evidence: require a specific term, short query and unique owner.
  const ranked = candidates.filter(({ matches }) => matches.length > 1 ||
    (query.size <= 4 && matches[0].length >= 4 && candidates.filter(c => c.matches.includes(matches[0])).length === 1));
  ranked.sort((a, b) => b.matches.length - a.matches.length);
  if (ranked.length > MAX_RECALL && ranked[MAX_RECALL].matches.length === ranked[MAX_RECALL - 1].matches.length) return [];
  return ranked.slice(0, MAX_RECALL).map(c => c.node);
}

export function processInput(s: Snapshot, text: string, now: number, allowed: (note: Memory) => boolean = () => true): { snapshot: Snapshot; facts: string[] } {
  const unchanged = { snapshot: s, facts: [] };
  if (!s.enabled || s.revision < 0 || !Number.isSafeInteger(now) || now < 0 ||
      typeof text !== "string" || text.length > 2048 || controls.test(text)) return unchanged;
  const line = text.trimStart();
  const match = marker.exec(line);
  if (match) {
    const source = /^cor/i.test(match[1]) ? "correction" : "remember";
    const snapshot = draft(s, line.slice(match[0].length), source, now);
    return snapshot ? { snapshot, facts: [] } : unchanged;
  }
  if (unsafe(line)) return unchanged;
  const found = recall(s, line, allowed);
  if (!found.length) return unchanged;
  const ids = found.map(n => n.id);
  const nodes = s.nodes.map(n => ids.includes(n.id) ? { ...n, hits: n.hits + 1, lastHit: now } : n);
  return { snapshot: record(s, now, "recalled", ids, nodes), facts: found.map(n => n.text) };
}
