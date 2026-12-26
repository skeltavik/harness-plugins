import { createHmac } from "node:crypto";

const segmenter = new Intl.Segmenter("und", { granularity: "word" });

function tokenize(text, limit = Infinity) {
  const normalized = text.normalize("NFKC").toLowerCase();
  const words = [];
  for (const part of segmenter.segment(normalized)) {
    if (!part.isWordLike) continue;
    words.push(part.segment);
    // The caller only needs to know whether the word cap was exceeded.
    if (words.length > limit) break;
  }
  return words;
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
  const words = tokenize(query, 64);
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
function indexed(example) {
  return { ...example, stored: new Set(example.terms) };
}

// Overlap and shared-word order are symmetric. Compare each pair once
// during calibration, retaining repetitions without allocating two arrays.
function overlap(a, b, threshold) {
  if (a.order.length !== b.order.length) return;
  let hits = 0;
  for (const term of a.terms) if (b.stored.has(term)) hits++;
  const union = a.terms.length + b.terms.length - hits;
  // Dropping one unmatched query word can decrease the union by at most one.
  if (hits < 2 || hits < threshold * (union - 1)) return;
  let j = 0;
  for (const term of a.order) {
    if (!b.stored.has(term)) continue;
    while (j < b.order.length && !a.stored.has(b.order[j])) j++;
    if (b.order[j++] !== term) return;
  }
  for (; j < b.order.length; j++) if (a.stored.has(b.order[j])) return;
  return { hits, union };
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
  if (!query) return;
  const input = indexed(query);
  const neighbors = [];
  for (const example of examples) {
    if (query.order.length !== example.order.length) continue;
    const other = indexed(example);
    const match = overlap(input, other, threshold);
    if (match) neighbors.push({ label: other.label, stored: other.stored, ...match });
  }
  return vote(query, neighbors, threshold, minimum);
}

export function calibrate(examples) {
  let best = { threshold: null, supported: 0, total: examples.length };
  const thresholds = [0.75, 2 / 3, 0.5];
  const minimum = Math.min(...thresholds);
  const index = examples.map(indexed);
  const trials = index.map(example => ({ example, neighbors: [] }));
  for (let i = 0; i < index.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = index[i], b = index[j];
      const match = overlap(a, b, minimum);
      if (!match) continue;
      trials[i].neighbors.push({ label: b.label, stored: b.stored, ...match });
      trials[j].neighbors.push({ label: a.label, stored: a.stored, ...match });
    }
  }
  for (const threshold of thresholds) {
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
