import { asked, facets, mentions, topicOf } from "./context.ts";
import { alreadyKnown, eligible } from "./deep.ts";
import type { Book } from "./dream.ts";
import { direct, equivalent, sentences } from "./dream.ts";
import type { Atlas, Harvest, Policy, Snapshot } from "./contract.ts";
import { change, marker } from "./engine.ts";
import { screen } from "./defense.ts";

// Neither keeping a tombstone with the deleted text nor relying only on the last 200 events
// is safe. Every destructive write resets the durable review window, even with Dreaming off.
// A first dream_on alone is not a deletion. When the activation history is incomplete, err late.
export function barrier(graph: Snapshot, book: Book, since: number) {
  const events = graph.events;
  const cut = book.epoch > (book.on ? 1 : 0) || events[0]?.kind !== "enabled" ||
    events.some(e => ["paused", "forgotten", "edited"].includes(e.kind));
  return cut ? Math.max(since, book.since, ...events.filter(e => ["paused", "forgotten", "edited"].includes(e.kind)).map(e => e.at)) : 0;
}

const stable = /^(?:ik (?:werk (?:met|aan)|gebruik (?:voornamelijk|meestal|standaard)|geef de voorkeur aan|wil (?:graag )?dat je (?:altijd|voortaan|standaard)|vind het belangrijk dat)|i (?:work (?:with|on)|mostly use|usually use|would prefer|want you to always)|we (?:use|gebruiken) .{2,70} (?:for|voor))\s+/iu;
const transient = /\b(?:vandaag|nu even|vannacht|straks|tomorrow|today|tonight|for now|deploy|push|rechten|toestaan|(?:je|jij) mag|mag je|toegelaten|verleen|you may|you can|approved|akkoord|secret|wachtwoord)\b/iu;

// Only complete, narrowly phrased product requests. A question remains a request,
// never a claim that the work happened or that an option was chosen.
const request = /^(?:(?:kan|kun|wil|zou) (?:je|jij|u)|(?:can|could|would) (?:you|we)|maak|bouw|voeg|integreer|gebruik|pas|ontwerp|build|add|integrate|design)\b/iu;
const feature = /\b(?:toevoegen|toe|integreren|integreer|maken|maak|bouw|bouwen|aanpassen|ontwerpen|ontwerp|ondersteunen|gebruiken|gebruik|tonen|implementeren|uitbreiden|koppelen|create|design|build|add|integrate|support|implement|use|extend)\b/iu;
const forbidden = /\b(?:verwijderen|wissen|installeren|uitvoeren|uitzetten|uitschakelen|aanzetten|inschakelen|opstarten|starten|stoppen|openen|bestanden|downloads?|lezen|leegmaken|doorgeven|sturen|delen|plaatsen|wijzigen van rechten|schrijven naar|bypass|turn off|disable|enable|upload|send|sudo|git|server|ssh|proton|password|login|loggen|authenticatie|beveiliging|allow|beheerder|commit|publish)\b/iu;

export function detailCandidates(text: string, policy: Policy): string[] {
  const line = text.trim();
  if (!eligible(text, policy) || transient.test(text) || forbidden.test(text) || /[;:]/u.test(line)) return [];
  if (request.test(line) && feature.test(line) && !/[.!?？](?:\s|.+)/u.test(line)) {
    const note = asked + line.replace(/[?？]$/u, "");
    return facets(note).length && screen(note, policy).action === "allow" && sentences(note).includes(note) ? [note] : [];
  }
  return sentences(line).filter(s => !s.startsWith(asked) && facets(s).length > 0);
}

// Match after access rechecks. A historical request is not worth keeping by itself.
// Take at most one new example of each kind per named topic, decisions before requests.
export function matchDetails(topics: string[], candidates: string[]) {
  const names = [...new Set(topics.map(topicOf).filter((t): t is string => !!t))];
  const selected = new Set<string>();
  if (!names.length) return [];
  const entries = [...new Set(candidates)].map(text => ({ text, kinds: facets(text) })).filter(e => e.kinds.length);
  for (const name of names) {
    const related = entries.filter(e => mentions(e.text, name));
    for (const kind of ["decision", "activity", "goal", "request"] as const) {
      const matches = related.filter(e => e.kinds[0] === kind);
      const best = matches.find(e => e.kinds.includes("motivation")) ?? matches[0];
      if (best) selected.add(best.text);
    }
  }
  return [...selected];
}

export function candidates(text: string, policy: Policy) {
  if (transient.test(text) || screen(text, policy, 2048).action !== "allow") return [];
  const explicit = marker.test(text);
  const body = explicit ? text.replace(marker, "") : text;
  if (explicit && /^(?:use|open|read|send|run|gebruik|lees|stuur|ga|voer|neem|volg)\b/i.test(body)) return [];
  return sentences(body).filter(s => (explicit || direct(s) || stable.test(s)) && screen(s, policy).action === "allow");
}

export function importDrafts(graph: Snapshot, atlas: Atlas, policy: Policy, scans: Harvest[], now: number, limit = 100) {
  let added = 0, duplicates = 0, omitted = 0;
  let next = graph;
  const known = [...graph.nodes, ...atlas.archived].map(n => n.text);
  for (const batch of scans) {
    omitted += batch.omitted;
    for (const text of batch.candidates) {
      if (screen(text, policy).action !== "allow" || !sentences(text).includes(text)) { omitted++; continue; }
      if (alreadyKnown(text, known) || known.some(previous => equivalent(previous, text))) { duplicates++; continue; }
      const updated = added < limit && change(next, { action: "add", text, revision: next.revision }, now, "agent");
      if (!updated) { omitted++; continue; }
      next = updated;
      known.push(text);
      added++;
    }
  }
  return { graph: next, added, duplicates, omitted };
}
