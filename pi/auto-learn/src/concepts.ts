// A small offline English/Dutch encoder. Each row is a latent dimension;
// synonyms share a coordinate. Unknown words retain their own identity.
// No downloaded weights, external service, or customer data in the vocabulary.
const concepts = `
answer answers reply replies antwoord antwoorden reactie reacties reageren
brief concise short succinct kort korte bondig beknopt beknopte
verbose detailed extensive uitgebreid gedetailleerd
dutch nederlands nederlandstalig
english engels engelstalig
language taal talen languages
design layout ontwerpen ontwerp vormgeving
theme themes thema kleuren colors colour
component components componenten onderdelen
interface scherm schermen screens frontend
memory memories geheugen herinneringen herinnering notities notes note notitie
graph knowledgegraph graaf kennisgraaf
background achtergrond achtergrondtaken achtergrondtaak
tasks task job jobs workloads taak taken
queue wachtrij queued
storage opslaan opslag bewaren persist persistence save saved
database databank gegevensbank
knowledge kennis
privacy privé private persoonlijk personal
preference voorkeur verkiest voorkeuren preferences
security beveiliging veilig veiligheid bescherming protection
approve approved goedkeuren goedgekeurd goedkeuring approval
billing facturatie facturering
invoice invoices facturen factuur
payment payments betalen betaling betalingen
customer customers klant klanten
bug bugs errors error failures failure fout fouten mislukking mislukt mislukte failed crash crashes
fix fixes repair solution solutions oplossen opgelost loste verholpen oplossing oplossingen fixed resolved solved
test tests testing testen getest
build builds bouwen compileren compilatie compile
release deployment deploy ship uitrollen publiceren publicatie uitrol
update updates versie version bijwerken bijgewerkt
file files bestand bestanden
directory folder map mappen
package packages pakket pakketten
dependency dependencies afhankelijkheid afhankelijkheden
plugin plugins extension extensions extensies extensie
server servers host hosts
user users gebruiker gebruikers
session sessions sessie sessies
project repository projecten repositories repo
decision decisions keuze keuzes beslissing beslissingen besloten besloten gekozen decided
reason reasons why waarom reden redenen
cause veroorzaakt oorzaken oorzaak veroorzaakt causes caused
architecture architectuur
document documents documentation docs documenten documentatie handleiding manual
speed performance prestaties snelheid latency traag langzaam slow
search retrieval searching zoeken zoek terugvinden
remove delete verwijderen wissen
backup backups reservekopie
network netwerk verbinding connection
migration migrations migratie migraties migreren
permission rights access toegang toestemming rechten
time tijd datum date
meeting vergaderingen vergadering meetings overleg
travel reizen reis vakantie
flight flights vlucht vluchten
hotel hotels accommodatie
morning ochtend vroeg early
evening avond laat late
`;
const vocabulary = new Map<string, string>();
for (const row of concepts.trim().split("\n")) {
  const group = row.split(" ");
  for (const word of group) vocabulary.set(word, group[0]);
}
export const concept = (word: string) => vocabulary.get(word) ?? word;
export function embed(words: Iterable<string>): Map<string, number> {
  const vector = new Map<string, number>();
  for (const word of words) {
    const key = concept(word);
    vector.set(key, (vector.get(key) ?? 0) + 1);
  }
  const norm = Math.hypot(...vector.values());
  for (const [k, v] of vector) vector.set(k, v / norm);
  return vector;
}
export function cosine(a: Map<string, number>, b: Map<string, number>) {
  let dot = 0;
  for (const [k, v] of a) dot += v * (b.get(k) ?? 0);
  return dot;
}

// Learned locally from fixed, non-personal examples. Low margin means abstain.
// The model tags content, never decides authorization or overrides safety gates.
const examples = {
  communication: "reply answer concise detailed language english dutch feedback tone explanation format schrijven stijl uitleg",
  design: "interface component design theme frontend elanor layout icons native stijl css buttons knoppen",
  engineering: "test build release repository code git branch merge commit dependency package typescript python",
  infrastructure: "server database network backup cloudflare hosting worker ssh docker linux storage",
  projects: "project plugin migration milestone roadmap doel planning planning status session",
  solutions: "fix error issue crash performance workaround opgelost probleem incident regression",
  lessons: "avoid mistake never lesson prevent learned voorkom vermijd fout nooit herhaal vergeten",
  architecture: "architecture decision cause dependency framework design pattern use uses gebruikt omdat because keuze",
  personal: "travel flight hotel meeting morning evening food hobbies personal family preference voorkeur",
};
export type Topic = keyof typeof examples;
export const topics = Object.keys(examples) as Topic[];
const training = topics.map(topic => {
  const tokens = examples[topic].toLowerCase().split(" ").map(concept);
  return { topic, tokens, n: tokens.length };
});
const size = new Set(training.flatMap(x => x.tokens)).size;
export function classify(words: Iterable<string>) {
  const input = [...new Set([...words].map(concept))];
  const scores = training.map(({ topic, tokens, n }) => {
    let score = 0, hits = 0;
    for (const token of input) {
      if (!training.some(t => t.tokens.includes(token))) continue;
      const count = tokens.filter(w => w === token).length;
      if (count) hits++;
      score += Math.log((count + 0.25) / (n + 0.25 * size));
    }
    return { topic, score, hits };
  }).sort((a, b) => b.score - a.score);
  return scores.filter(s => s.hits && s.score >= scores[0].score - 1.4).map(s => s.topic);
}
