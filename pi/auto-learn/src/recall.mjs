import { createHmac } from "node:crypto";

// Keep polarity separate: a single-token deletion must never turn a negative into a positive example.
const negation = new Set("no not never without avoid geen niet nooit zonder vermijd".split(" "));
const filler = new Set("a an the is are of to for how what do i we it de het een is wat hoe ik we voor van".split(" "));

const directional = new Set("from to into before after van naar voor na".split(" "));

export function signature(query, key, scope) {
  if (typeof query !== "string" || query.length > 2000) return null;
  const words = query.normalize("NFKC").toLowerCase().replace(/n['’]t\b/g, " not").match(/[\p{L}\p{N}]+/gu) ?? [];
  const terms = [...new Set(words.filter(word => !filler.has(word) && !negation.has(word)))];
  if (terms.length < 3 || terms.length > 32) return null;
  const hashTerm = word => createHmac("sha256", key).update(scope).update("\0").update(word).digest("hex").slice(0, 32);
  const relations = words.flatMap((word,i) => directional.has(word)
    ? [word+" "+(words.slice(i+1).find(next => !filler.has(next) && !directional.has(next)) ?? "")]
    : []);
  return { negative: words.some(word => negation.has(word)), relations: hashTerm(relations.join("\0")), terms: terms.map(hashTerm).sort() };
}

// A label must win on the original query AND after independently dropping each term.
// Deduplication at ingestion prevents replaying the same example to manufacture votes.
function indexExamples(examples) {
  return examples.map(example => ({ ...example, stored: new Set(example.terms) }));
}

function neighborsFor(query, index) {
  return index.filter(e => e !== query && e.negative === query.negative && e.relations === query.relations).map(e => {
    const hits = query.terms.filter(term => e.stored.has(term)).length;
    return { label: e.label, stored: e.stored, hits, union: query.terms.length + e.stored.size - hits };
  });
}

function vote(query, neighbors, threshold) {
  let winner;
  for (const omitted of [undefined, ...query.terms]) {
    let votes = 0;
    for (const neighbor of neighbors) {
      const overlapRemoved = omitted !== undefined && neighbor.stored.has(omitted);
      const hits = neighbor.hits - Number(overlapRemoved);
      const union = neighbor.union - Number(omitted !== undefined && !overlapRemoved);
      if (hits < 2 || hits < threshold * union) continue;
      if (neighbor.label === "disputed") return undefined;
      if (winner !== undefined && winner !== neighbor.label) return undefined;
      winner = neighbor.label;
      votes++;
    }
    if (votes < 2) return undefined;
  }
  return winner;
}

export function decideRecall(query, examples, threshold) {
  return query ? vote(query, neighborsFor(query,indexExamples(examples)),threshold) : undefined;
}

export function calibrate(examples) {
  let best = { threshold: null, supported: 0, total: examples.length };
  const index = indexExamples(examples);
  const trials = index.map(example => ({ example, neighbors: neighborsFor(example,index) }));
  for (const threshold of [0.75, 2 / 3, 0.5]) {
    let supported = 0, errors = 0;
    for (const { example: heldOut, neighbors } of trials) {
      const prediction = vote(heldOut, neighbors, threshold);
      if (prediction === undefined) continue;
      if (prediction !== heldOut.label) { errors++; break; }
      supported++;
    }
    if (errors === 0 && supported > best.supported) {
      best = { threshold, supported, total: examples.length };
      if (supported === examples.length) break;
    }
  }
  return best;
}
