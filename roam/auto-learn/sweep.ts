import { alreadyKnown } from "./deep.ts";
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

export function candidates(text: string, policy: Policy) {
  if (transient.test(text) || screen(text, policy, 2048).action !== "allow") return [];
  const explicit = marker.test(text);
  const body = explicit ? text.replace(marker, "") : text;
  if (explicit && /^(?:use|open|read|send|run|gebruik|lees|stuur|ga|voer|neem|volg)\b/i.test(body)) return [];
  return sentences(body).filter(s => (explicit || direct(s) || stable.test(s)) && screen(s, policy).action === "allow");
}

export function importDrafts(graph: Snapshot, atlas: Atlas, policy: Policy, scans: Harvest[], now: number) {
  let added = 0, duplicates = 0, omitted = 0;
  let next = graph;
  const known = [...graph.nodes, ...atlas.archived].map(n => n.text);
  for (const batch of scans) {
    omitted += batch.omitted;
    for (const text of batch.candidates) {
      if (screen(text, policy).action !== "allow" || !sentences(text).includes(text)) { omitted++; continue; }
      if (alreadyKnown(text, known) || known.some(previous => equivalent(previous, text))) { duplicates++; continue; }
      const updated = added < 100 && change(next, { action: "add", text, revision: next.revision }, now, "agent");
      if (!updated) { omitted++; continue; }
      next = updated;
      known.push(text);
      added++;
    }
  }
  return { graph: next, added, duplicates, omitted };
}
