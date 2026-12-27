import { concept, cosine, embed } from "../../pi/auto-learn/src/concepts.ts";
import { bonus, designTask, priority } from "./priority.ts";
import { terms, unmarked } from "./words.ts";

type Item = { id: string; text: string; updated: number; cost?: string; source?: string };
type Options = { now: number; automatic?: boolean; continuation?: string; priorities?: boolean; limit: number; budget: number; since?: number; until?: number };
export type Hit = { id: string; score: number; via: string[]; tokens: number };
export const tokens = (s: string) => Math.ceil(new TextEncoder().encode(s).length / 3) + 6;

function lex(text: string) {
  const clean = unmarked(text).normalize("NFKC").toLowerCase();
  const keys = terms(clean);
  const counts = new Map<string, number>();
  for (const word of clean.match(/c(?:\+\+|#)|[\p{L}\p{N}]+/gu) ?? []) {
    if (keys.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return { counts, vector: embed(keys), length: [...counts.values()].reduce((a, b) => a + b, 0) };
}
type Row = ReturnType<typeof lex> & ReturnType<typeof priority> & { id: string; updated: number; cost: number };
type Match = { row: Row; bm25: number; semantic: number; graph: number; temporal: number; overlap: number; score: number; via: string[] };
const day = 86_400_000;
const byId = new Intl.Collator("en", { numeric: true });
export function timeRange(query: string, now: number) {
  const today = Math.floor(now / day) * day;
  if (/\b(yesterday|gisteren)\b/i.test(query)) return { since: today - day, until: today - 1 };
  if (/\b(today|vandaag)\b/i.test(query)) return { since: today, until: now };
  if (/\b(last week|vorige week)\b/i.test(query)) {
    const monday = today - (new Date(today).getUTCDay() + 6) % 7 * day;
    return { since: monday - 7 * day, until: monday - 1 };
  }
  if (/\b(last month|vorige maand)\b/i.test(query)) {
    const d = new Date(today), m = d.getUTCMonth(), y = d.getUTCFullYear();
    return { since: Date.UTC(y, m - 1), until: Date.UTC(y, m) - 1 };
  }
  return {};
}

// Ephemeral index of allowed note IDs, not an additional durable copy of the user's notes.
export class Index {
  readonly rows = new Map<string, Row>();
  private conventions = new Set<string>();
  private literal = new Map<string, Set<string>>();
  private concepts = new Map<string, Set<string>>();
  private links = new Map<string, Map<string, number>>();
  private mean: number;
  constructor(items: readonly Item[], edges: readonly { a: string; b: string; weight: number }[] = []) {
    let len = 0;
    for (const { id, text, updated, cost, source } of items) {
      const row = { ...lex(text), ...priority(cost ?? text, source), id, updated, cost: tokens(cost ?? text) };
      this.rows.set(id, row);
      if (row.conventionForUI) this.conventions.add(id);
      len += row.length;
      for (const [dict, keys] of [[this.literal, row.counts], [this.concepts, row.vector]] as const) {
        for (const word of keys.keys()) {
          if (!dict.has(word)) dict.set(word, new Set());
          dict.get(word)!.add(id);
        }
      }
    }
    this.mean = len / this.rows.size || 1;
    for (const { a, b, weight } of edges) {
      if (!this.rows.has(a) || !this.rows.has(b)) continue;
      for (const [u, v] of [[a, b], [b, a]]) {
        if (!this.links.has(u)) this.links.set(u, new Map());
        this.links.get(u)!.set(v, weight);
      }
    }
  }

  rank(query: string, o: Options): Hit[] {
    const range = timeRange(query, o.now);
    const start = o.since ?? range.since ?? 0, end = o.until ?? range.until ?? Infinity;
    const q = lex(query);
    const all = new Map<string, Match>();
    const get = (id: string) => {
      const row = this.rows.get(id);
      if (!row || row.updated < start || row.updated > end) return;
      if (!all.has(id)) all.set(id, { row, bm25: 0, semantic: cosine(q.vector, row.vector), graph: 0, temporal: 0,
        overlap: [...q.vector.keys()].filter(w => row.vector.has(w)).length, score: 0, via: [] });
      return all.get(id)!;
    };
    for (const term of q.counts.keys()) {
      const posting = this.literal.get(term);
      if (posting) {
        const idf = Math.log(1 + (this.rows.size - posting.size + 0.5) / (posting.size + 0.5));
        for (const id of posting) {
          const m = get(id);
          if (!m) continue;
          const tf = m.row.counts.get(term)!;
          m.bm25 += idf * tf * 2.2 / (tf + 1.2 * (0.25 + 0.75 * m.row.length / this.mean));
        }
      }
      for (const id of this.concepts.get(concept(term)) ?? []) get(id);
    }
    // A project + UI intent is independent evidence for a cross-plugin design convention.
    // Never use it to expand graph seeds or promote a neighboring note.
    const personalize = o.automatic || o.priorities;
    const design = personalize && designTask(query);
    const relevant = (row: Row) => row.conventionForUI && (design || row.id === o.continuation);
    if (design) for (const id of this.conventions) get(id);
    else if (o.automatic && o.continuation) get(o.continuation);
    const dated = start > 0 || end < Infinity;
    const recent = /\b(recent|latest|last|laatste|recentste|nieuwste)\b/i.test(query);
    if (!o.automatic && dated && !all.size && !terms(query.replace(/last month|last week|yesterday|today|vorige maand|vorige week|gisteren|vandaag/gi, "")).size)
      for (const id of this.rows.keys()) get(id);
    // Expand only from strong matches. A graph neighbor alone is never auto-injected.
    const seeds = [...all.values()].filter(m => m.overlap >= 2).sort((a, b) => b.semantic - a.semantic).slice(0, 8);
    for (const seed of seeds) {
      for (const [id, weight] of this.links.get(seed.row.id) ?? []) {
        const m = get(id);
        if (m) m.graph = Math.max(m.graph, seed.semantic * weight / 10);
      }
    }
    const candidates = [...all.values()].filter(m => {
      if (dated || recent) m.temporal = 1 / (1 + Math.max(0, o.now - m.row.updated) / (day * 30));
      if (!o.automatic) return true;
      if (m.overlap >= 2 || relevant(m.row)) return true;
      return q.counts.size <= 4 && [...q.counts.keys()].some(w => w.length >= 4 &&
        m.row.counts.has(w) && this.literal.get(w)?.size === 1);
    });
    // Weighted reciprocal rank fusion with equal ranks on ties; rerank for coverage.
    for (const signal of ["bm25", "semantic", "graph", "temporal"] as const) {
      const sorted = candidates.filter(m => m[signal] > 0).sort((a,b) => b[signal] - a[signal]);
      let rank = 0;
      sorted.forEach((m, i) => {
        if (i && sorted[i - 1][signal] !== m[signal]) rank = i;
        m.score += (signal === "graph" ? 0.55 : signal === "temporal" ? 0.8 : 1) / (12 + rank);
        m.via.push(signal);
      });
    }
    for (const m of candidates) {
      m.score = Math.round(1000 * (m.score + 0.24 * m.overlap + m.semantic * 0.04));
      if (!personalize) continue;
      if (m.row.kind !== "general" && (m.overlap || relevant(m.row))) {
        m.score += bonus[m.row.kind];
        m.via.push(m.row.kind);
      }
      if (relevant(m.row)) {
        m.score += 720;
        m.via.push("design-context");
      }
    }
    candidates.sort((a, b) => b.score - a.score || byId.compare(a.row.id, b.row.id));
    // If a tied group straddles the cutoff, omit only that group and weaker rows.
    if (o.automatic && o.limit > 0 && candidates.length > o.limit) {
      const cutoff = candidates[o.limit].score;
      if (cutoff === candidates[o.limit - 1].score) candidates.length = candidates.findIndex(m => m.score === cutoff);
    }
    let left = o.budget;
    const result: Hit[] = [];
    for (const { row, score, via } of candidates) {
      if (!score || row.cost > left || result.length >= o.limit) continue;
      left -= row.cost;
      result.push({ id: row.id, score, via, tokens: row.cost });
    }
    return result;
  }
}
