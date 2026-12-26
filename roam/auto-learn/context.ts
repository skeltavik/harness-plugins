import type { Memory, RecordView } from "./contract.ts";

// Derived at read time. No second store of forgotten text, no topic IDs in provider requests.
export const labels = { project: "Recurring project", tech: "Recurring technology", preference: "Possible preference" };
const heading = /^(Terugkerend project|Terugkerende techniek|Mogelijke voorkeur|Recurring project|Recurring technology|Possible preference): (.{2,72})$/iu;
export const topicOf = (text: string) => heading.exec(text)?.[2];
export const asked = "Previously requested · ";
export function englishLabel(text: string) {
  return text.replace(/^Terugkerend project: /iu, labels.project + ": ")
    .replace(/^Terugkerende techniek: /iu, labels.tech + ": ")
    .replace(/^Mogelijke voorkeur: /iu, labels.preference + ": ")
    .replace(/^Eerder gevraagd · /iu, asked);
}
const normalize = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, " ").trim();

export function mentions(text: string, topic: string) {
  const name = normalize(topic);
  if (!name) return false;
  const line = " " + normalize(text) + " ";
  return line.includes(" " + name + " ") || (name.includes(" ") && line.includes(" " + name.replaceAll(" ", "") + " "));
}

const uncertain = /[?？]|\b(?:als|indien|stel dat|misschien|zou|zouden|overweeg|lijkt|mogelijk|tijdelijk|vandaag|straks|zojuist|momenteel|even|nu even|should|would|might|maybe|considering|perhaps|if|unless|hypothetical|today|temporarily|for now)\b/iu;
const decision = /^(?:(?:ik heb|we hebben|wij hebben) (?:besloten|beslist|gekozen|de keuze gemaakt)|ik (?:besloot|besliste|kies voor|koos voor|ga verder met)|(?:wij|we) (?:kiezen voor|kozen voor|gaan verder met|besloten)|(?:vanaf nu|voortaan) (?:gebruik ik|gebruiken we|werken we met)|(?:i|we) (?:decided|chose|have chosen|have decided|settled on|opted for)|from now on (?:i|we) use)\b/iu;
const activity = /^(?:(?:ik|wij|we) (?:gebruik|gebruiken|werk|werken|bouw|bouwen|maak|maken|beheer|beheren|onderhoud|onderhouden|ontwikkel|ontwikkelen|test|testen|draai|draaien|ontwerp|ontwerpen|integreer|integreren|schrijf|schrijven|pas|passen|hou|houden|host|hosten)|(?:ik heb|we hebben|wij hebben) .{2,130} (?:gebouwd|gemaakt|ontwikkeld|geïntegreerd|getest|ingesteld|toegevoegd)|(?:i|we) (?:use|work on|work with|build|built|maintain|develop|designed|manage|test|host|integrate|am building|are building|am using|are using))\b/iu;
const goal = /^(?:ik wil|ik ben van plan|mijn doel is|het doel (?:is|van)|we willen|wij willen|i want|we want|i plan to|we plan to|my goal is|our goal is)\b/iu;
const inverted = /^(?:voor|met|in|bij|binnen|for) .{2,64} (?:gebruik ik|gebruiken we|werk ik|werken we|bouw ik|bouwen we|test ik|testen we|i use|we use|i build|we build)\b/iu;
const invertedDecision = /^(?:voor|met|in|bij|binnen|for) .{2,64} (?:heb ik gekozen|hebben we gekozen|kies ik voor|kiezen we voor|heb ik besloten|hebben we besloten|i chose|we chose|i decided|we decided)\b/iu;
const motivation = /\b(?:omdat|zodat|aangezien|daarom|vanwege|wegens|met als doel|because|so that|in order to|due to)\s+\S.{2,}|,\s+want\s+\S.{2,}/iu;
const purpose = /\bom\s+.{1,90}\bte\s+\p{L}{3,}/iu;
const noChoice = /\b(?:niet|geen|nooit|nog niet|not|never|whether|of ik|of we|tussen|between|deciding)\b/iu;
export type Facet = "activity" | "motivation" | "decision" | "goal" | "request";

export function facets(text: string): Facet[] {
  const request = englishLabel(text).startsWith(asked);
  if (uncertain.test(text.replace(/^(?:Eerder gevraagd|Previously requested) · (?:zou je|would you) /iu, "")) || topicOf(text)) return [];
  const assertion = text.split(motivation, 1)[0];
  const chosen = (decision.test(assertion) || invertedDecision.test(assertion)) && !noChoice.test(assertion);
  const kind = request ? "request" : chosen ? "decision" : activity.test(text) || inverted.test(text) ? "activity" :
    goal.test(text) ? "goal" : undefined;
  if (!kind) return [];
  // A purpose must be stated in the very same evidence, never inferred from proximity.
  // "Ik heb besloten om X te gebruiken" states *what* was decided, not why.
  const reason = motivation.test(text) || (kind === "activity" && purpose.test(text));
  return reason ? [kind, "motivation"] : [kind];
}

export function contextFor(topic: Memory, nodes: Memory[]): RecordView[] {
  const name = topicOf(topic.text);
  if (!name) return [];
  const records: RecordView[] = [];
  for (const n of nodes) {
    if (n.id === topic.id || !mentions(n.text, name)) continue;
    const kinds = facets(n.text);
    if (!kinds.length) continue;
    records.push({ id: n.id, title: name, body: n.text, refs: [topic.id, n.id], at: n.updated, tags: [...kinds, n.status] });
  }
  return records.sort((a, b) => b.at - a.at);
}
