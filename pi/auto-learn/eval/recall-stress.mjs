import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { calibrate, decideRecall, signature } from "../src/recall.mjs";

// Generated labels describe independent fixture projects. All examples and probes live
// in one index so a wrong neighbor can actually win. Only suffixes vary in training.
export function stressRecall() {
  const encode = text => signature(text, "fixture-key", "fixture-scope");
  const topics = ["copper","cobalt","amber","indigo","violet","ochre","silver","jade"];
  const examples = [], probes = [];
  for (const [i, topic] of topics.entries()) {
    const root = topic+" pipeline"+i+" batch"+i+" schedule"+i;
    for (const suffix of ["alpha","beta","gamma"]) examples.push({ ...encode(root+" "+suffix), label:topic });
    for (const suffix of ["release","rollout","preview","restart"]) {
      probes.push([encode(root+" "+suffix),topic]);
      probes.push([encode("never "+root+" "+suffix),undefined]);
      probes.push([encode(topic+" pipeline"+i+" unrelated "+suffix),undefined]);
      probes.push([encode("unseen"+i+" remote unrelated "+suffix),undefined]);
    }
  }
  const { threshold } = calibrate(examples);
  const scores = {
    nearest: {correctOverrides:0,wrongOverrides:0,abstentions:0},
    calibrated: {correctOverrides:0,wrongOverrides:0,abstentions:0},
  };
  for (const [query, expected] of probes) {
    // Both arms use the same features and polarity guard. The control selects the
    // closest positive-overlap example even when support comes from a single cue.
    let nearest, best = 0;
    for (const example of examples) {
      if (query.negative!==example.negative || query.relations!==example.relations) continue;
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
