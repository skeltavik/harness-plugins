import type { Atlas, Memory, Predicate, RecordView, Snapshot } from "./contract.ts";
import { classify, concept, topics } from "../../pi/auto-learn/src/concepts.ts";
import { terms, unmarked } from "./words.ts";
import { Index } from "./retrieval.ts";

export function row(id: string, title: string, body: string, refs: string[], at: number, ...tags: string[]): RecordView {
  return { id, title, body, refs, at, tags };
}
export const key = (s: string) => s.normalize("NFKC").toLowerCase().replace(/^skeltavik\./, "").replace(/[^\p{L}\d]/gu, "");
const verbs: [Predicate, RegExp][] = [
  ["depends_on", / depends on | is afhankelijk van | vereist /i],
  ["uses", / uses | gebruikt /i], ["created_by", / (?:was |is )?(?:created|built) by | gemaakt door /i],
  ["caused_by", / (?:is |was )?caused by | veroorzaakt door | door toedoen van /i],
  ["resolved_by", / (?:is |was )?(?:resolved|fixed) by | opgelost door /i],
  ["contradicts", / contradicts | weerspreekt /i], ["replaces", / replaces | vervangt /i],
  ["supports", / supports | ondersteunt /i], ["prefers", / prefers | verkiest /i],
  ["contains", / contains | bevat /i],
];
const tidy = (s: string) => s.trim().replace(/[.!]$/, "").replace(/^(?:the|de|het|een) /i, "");
export function triples(note: Memory) {
  const text = unmarked(note.text);
  if (text !== note.text || /\b(not|no|never|niet|geen|nooit|maybe|misschien|would|could)\b/i.test(text)) return [];
  for (const [kind, pattern] of verbs) {
    const parts = text.split(pattern).map(tidy);
    if (parts.length !== 2 || parts.some(p => !key(p) || p.length > 64 || p.split(/\s+/).length > 6)) continue;
    return [{ a: parts[0], b: parts[1], kind, note }];
  }
  return [];
}

export function network(nodes: Memory[], a: Atlas) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const aliases = new Map(a.aliases.filter(x => byId.has(x.id)).map(x => [key(x.alias), x.name]));
  const canonical = (name: string) => aliases.get(key(name)) ?? name;
  const labels = new Map<string, Set<string>>(), sources = new Map<string, Set<string>>();
  function add(name: string, id: string) {
    const label = canonical(name), k = key(label);
    if (k.length < 2) return;
    if (!labels.has(k)) { labels.set(k, new Set()); sources.set(k, new Set()); }
    labels.get(k)!.add(label).add(name);
    sources.get(k)!.add(id);
  }
  const relations: RecordView[] = [];
  for (const n of nodes) {
    for (const { a: left, b: right, kind } of triples(n)) {
      add(left, n.id); add(right, n.id);
      relations.push({ ...row("r:" + n.id, canonical(left), canonical(right), [n.id], n.updated, kind, "extracted") });
    }
    for (const name of unmarked(n.text).match(/(?:skeltavik\.)?[\p{L}][\p{L}\d-]*/gu) ?? []) {
      if ((/^\p{Lu}/u.test(name) || name.startsWith("skeltavik.")) && terms(name).size &&
          !/^(?:from|actually|remember|correction|when|vanaf|voortaan|gebruik|voor|mijn|ik)$/i.test(name)) add(name, n.id);
    }
  }
  for (const item of a.aliases) if (byId.has(item.id)) add(item.alias, item.id);
  const links: Snapshot["edges"] = [];
  for (const link of a.links) {
    if (!byId.has(link.a) || !byId.has(link.b)) continue;
    relations.push(row(link.a + ":" + link.kind + ":" + link.b, link.a, link.b, [link.a, link.b], link.at, link.kind, "explicit"));
    if (link.kind !== "contradicts") links.push({ a: link.a, b: link.b, weight: 10 });
  }
  const entities = [...sources].map(([id, refs]) => {
    const names = [...labels.get(id)!], ids = [...refs];
    for (let i = 1; i < ids.length; i++) links.push({ a: ids[i - 1], b: ids[i], weight: 7 });
    return { ...row(id, names[0], names.slice(1).join(", "), ids, Math.max(...ids.map(i => byId.get(i)!.updated)), "entity"), count: ids.length };
  }).sort((l, r) => r.count - l.count);
  return { entities, relations, links };
}

export function evidence(nodes: Memory[], a: Atlas) {
  const confirmations = new Map<string, Atlas["confirmations"]>();
  for (const item of a.confirmations) {
    if (!confirmations.has(item.id)) confirmations.set(item.id, []);
    confirmations.get(item.id)!.push(item);
  }
  const contrary = new Map<string, Set<string>>();
  for (const link of a.links) if (link.kind === "contradicts") {
    if (!contrary.has(link.a)) contrary.set(link.a, new Set());
    contrary.get(link.a)!.add(link.b);
  }
  const vectors = new Map<string, Set<string>>();
  const groups = new Map<string, Memory[]>();
  for (const n of nodes) {
    const seen = new Set([...terms(n.text)].map(concept));
    vectors.set(n.id, seen);
    for (const word of seen) {
      if (word.length < 4 || /^(?:project|always|usually|preference|personal|want|gebruik|prefer|voortaan)$/.test(word)) continue;
      if (!groups.has(word)) groups.set(word, []);
      groups.get(word)!.push(n);
    }
  }
  const emitted = new Set<string>(), observations: RecordView[] = [];
  for (const [word, notes] of groups) {
    if (notes.length < 2 || notes.length > 32) continue;
    const refs = notes.map(n => n.id);
    const signature = refs.join(",");
    if (emitted.has(signature)) continue;
    emitted.add(signature);
    const clashes = refs.some(id => contrary.has(id) && refs.some(other => contrary.get(id)!.has(other))) ||
      notes.some(n => /\b(no|not|never|geen|nooit|niet|avoid|vermijd)\b/i.test(n.text)) &&
      notes.some(n => !/\b(no|not|never|geen|nooit|niet|avoid|vermijd)\b/i.test(n.text));
    const stamps = new Map(refs.flatMap(id => confirmations.get(id) ?? []).map(c => [c.key, c.at]));
    const history = [...stamps.values()].sort((a, b) => a - b);
    const count = stamps.size;
    const at = Math.max(...notes.map(n => n.updated), history.at(-1) ?? 0);
    const recurring = [...vectors.get(refs[0])!].filter(w => refs.every(id => vectors.get(id)!.has(w)));
    const topics = [...new Set([word, ...recurring])].slice(0, 5);
    observations.push({ ...row("o:" + word, topics.join(" · "), notes.slice(0, 4).map(n => "[" + n.id + "] " + n.text).join("\n"),
      refs, at, "derived", clashes ? "conflict" : "pattern"), count,
      first: Math.min(...notes.map(n => n.updated), ...history.slice(0, 1)), history: history.slice(-16),
      ...(count ? { confirmed: history.at(-1)! } : {}),
      score: clashes ? 0 : Math.min(95, 25 + refs.length * 8 + count * 10) });
  }
  return observations.sort((l, r) => r.at - l.at).slice(0, 128);
}

function markdown(title: string, notes: Memory[]) {
  // Plain Markdown export, never rendered as HTML. No generated text feeds back into the evidence.
  const escape = (s: string) => s.replace(/([\\*_[\]#!<>|])/g, "\\$1");
  return "# " + escape(title) + "\n\n" + notes.map(n => "- " + escape(n.text) + " [" + n.id + "]").join("\n");
}

export function compile(nodes: Memory[], edges: Snapshot["edges"], a: Atlas) {
  const graph = network(nodes, a);
  const alias = new Map<string, string[]>();
  for (const entity of graph.entities) {
    if (!entity.body) continue;
    for (const id of entity.refs) {
      if (!alias.has(id)) alias.set(id, []);
      alias.get(id)!.push(entity.title, entity.body);
    }
  }
  const index = new Index(nodes.map(n => ({ ...n, text: [n.text, ...(alias.get(n.id) ?? []).slice(0, 16)].join(" "), cost: n.text })), [...edges, ...graph.links]);
  const byId = new Map(nodes.map(n => [n.id, n]));
  const observations = evidence(nodes, a);
  const bucket = new Map<string, Memory[]>();
  for (const n of nodes) {
    const labels = classify(terms(n.text));
    for (const label of labels.length ? labels : ["personal"]) {
      if (!bucket.has(label)) bucket.set(label, []);
      bucket.get(label)!.push(n);
    }
  }
  const models: RecordView[] = [], pages: RecordView[] = [];
  function build(kind: "model" | "page", id: string, title: string, notes: Memory[], tag: string) {
    const sorted = notes.toSorted((a, b) => b.updated - a.updated).slice(0, kind === "page" ? 32 : 8);
    const at = Math.max(0, ...sorted.map(n => n.updated));
    const body = kind === "page" ? markdown(title, sorted) : sorted.map(n => "[" + n.id + "] " + n.text).join("\n");
    (kind === "model" ? models : pages).push(row(id, title, body, sorted.map(n => n.id), at, kind, tag));
  }
  for (const topic of topics) {
    const notes = bucket.get(topic);
    if (!notes?.length) continue;
    build("model", "model:" + topic, topic, notes, "automatic");
    build("page", "page:" + topic, topic, notes, "automatic");
  }
  for (const view of a.views) {
    const hits = index.rank(view.query, { now: Date.now(), limit: 32, budget: 1800 });
    build(view.kind, view.id, view.title, hits.map(h => byId.get(h.id)!), "custom");
  }
  return { ...graph, index, byId, observations, models, pages };
}
export type Derived = ReturnType<typeof compile>;
