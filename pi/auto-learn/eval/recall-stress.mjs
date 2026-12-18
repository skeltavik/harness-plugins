import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { calibrate, decideRecall, signature } from "../src/recall.mjs";

import { recallStressFixture } from "./recall-fixture.mjs";

export function stressRecall() {
  const encode = text => signature(text, "fixture-key", "fixture-scope");
  const { examples, probes } = recallStressFixture(encode);
  const { threshold } = calibrate(examples);
  const scores = {
    nearest: {correctOverrides:0,wrongOverrides:0,abstentions:0},
    calibrated: {correctOverrides:0,wrongOverrides:0,abstentions:0},
  };
  for (const [query, expected] of probes) {
    // Both arms use the same Unicode word fingerprints. The control selects the
    // closest positive-overlap example even when support comes from a single cue.
    let nearest, best = 0;
    for (const example of examples) {
      const overlap = query.terms.filter(term => example.terms.includes(term)).length;
      const similarity = overlap / (query.terms.length + example.terms.length - overlap);
      if (similarity>best) { best=similarity; nearest=example.label; }
    }
    const predictions = {nearest,calibrated:threshold===null?undefined:decideRecall(query,examples,threshold)};
    for (const [arm,prediction] of Object.entries(predictions)) {
      const outcome = prediction===undefined ? "abstentions" : prediction===expected ? "correctOverrides" : "wrongOverrides";
      scores[arm][outcome]++;
    }
  }
  return {examples:examples.length,probes:probes.length,answerable:probes.filter(([,expected])=>expected!==undefined).length,...scores};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) console.log(stressRecall());
