import { createHmac } from "node:crypto";

const segmenter = new Intl.Segmenter("und", { granularity: "word" });

function tokenize(text) {
  const normalized = text.normalize("NFKC").toLowerCase();
  return Array.from(segmenter.segment(normalized)).filter(part => part.isWordLike).map(part => part.segment);
}

// Literal overlap can justify asking, never a label. Require the complete fact
// in order, allowing intervening words in the user's explanation.
export function feedbackMatch(text, candidates) {
  if (/[?？؟`"“”‘’«»「」『』]|[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)) return;
  const words = tokenize(text);
  const matches = candidates.filter(({content}) => {
    const terms = tokenize(content);
    if (new Set(terms).size < 3) return false;
    let i = 0;
    for (const word of words) {
      if (word === terms[i]) i++;
      if (i === terms.length) return true;
    }
    return false;
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function signature(query, key, scope) {
  if (typeof query !== "string" || query.length > 2000) return null;
  const words = tokenize(query);
  if (words.length > 64) return null;
  const vocabulary = [...new Set(words)];
  if (vocabulary.length < 3 || vocabulary.length > 32) return null;
  const hashes = new Map(vocabulary.map(word => [word,
    createHmac("sha256", key).update(scope).update("\0").update(word).digest("hex").slice(0, 32),
  ]));
  return { terms: [...hashes.values()].sort(), order: words.map(word => hashes.get(word)) };
}

// A label must win on the original query AND after independently dropping each term.
// Deduplication at ingestion prevents replaying the same example to manufacture votes.
function indexExamples(examples) {
  return examples.map(example => ({ ...example, stored: new Set(example.terms) }));
}

function neighborsFor(query, index) {
  const vocabulary = new Set(query.terms);
  return index.filter(e => {
    if (e === query || e.order.length !== query.order.length) return false;
    const shared = query.order.filter(term => e.stored.has(term));
    const other = e.order.filter(term => vocabulary.has(term));
    return shared.length === other.length && shared.every((term, i) => term === other[i]);
  }).map(e => {
    const hits = query.terms.filter(term => e.stored.has(term)).length;
    return { label: e.label, stored: e.stored, hits, union: query.terms.length + e.stored.size - hits };
  });
}

function vote(query, neighbors, threshold, minimum=2) {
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
    // A stricter positive evidence rule must never turn a learned veto
    // into permission to search for another answer.
    if (votes < (winner === "none" ? 2 : minimum)) return undefined;
  }
  return winner;
}

export function decideRecall(query, examples, threshold, minimum=2) {
  return query ? vote(query, neighborsFor(query,indexExamples(examples)),threshold,minimum) : undefined;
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
