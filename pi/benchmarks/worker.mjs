// One fresh process per (revision, workload, size). No extension registration,
// host session, provider API, embeddings request, or execution of fixture tools.
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { recallStressFixture } from "../auto-learn/eval/recall-fixture.mjs";
import { fingerprint, latencyStats } from "./metrics.mjs";

const [source, , workload, sizeText, batchText] = process.argv.slice(2);
const size = Number(sizeText), batch = Number(batchText);
const warmupBatches = 2, measuredBatches = 13;
const parity = [], checks = [];
const record = (name, value) => parity.push({ name, digest: fingerprint(value) });
const check = (name, passed) => checks.push({ name, passed: Boolean(passed) });
const fromSource = path => import(pathToFileURL(join(source, path)).href);
async function recall() {
  const { signature, calibrate, decideRecall } = await fromSource("pi/auto-learn/src/recall.mjs");
  const encode = text => signature(text, "fixture-key", "fixture-scope");
  const suffixes = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"];
  const { examples, probes } = recallStressFixture(encode, size / suffixes.length, suffixes);
  return {
    run: () => calibrate(examples),
    validate(model) {
      record("calibration", model);
      check("all-training-examples-supported", model.threshold === 0.5 && model.supported === size && model.total === size);
      let correct = 0, abstained = 0;
      for (const [i, [query, expected]] of probes.entries()) {
        const actual = model.threshold === null ? undefined : decideRecall(query, examples, model.threshold);
        record("held-out/" + i, actual);
        if (actual === expected) expected === undefined ? abstained++ : correct++;
      }
      check("held-out-correct", correct === probes.length / 4);
      check("held-out-abstentions", abstained === probes.length * 3 / 4);

      // From the shared-order/multiplicity/dissent regression in memory.test.mjs.
      const example = (letters, label = "yes") => ({ ...encode([...letters].join(" ")), label });
      const votes = [example("abcde"), example("abcdf")], query = example("abcdg");
      const edges = [
        ["agreement", query, votes, "yes"],
        ...["abcaa", "acbde", "abcda"].map(s => ["order-or-repeat/" + s, query, [...votes, example(s, "no")], "yes"]),
        ["dissent-after-drop", query, [...votes, example("abcxy", "no")], undefined],
        ["disputed", query, [...votes, example("abcdx", "disputed")], undefined],
        ["insufficient-support", query, votes.slice(0, 1), undefined],
        ["different-scope", signature("a b c d g", "fixture-key", "other-scope"), votes, undefined],
      ];
      for (const [name, q, rows, expected] of edges) {
        const actual = decideRecall(q, rows, 0.5);
        record("edge/" + name, actual);
        check("edge/" + name, actual === expected);
      }
      record("dissent-calibration", calibrate([...votes, example("abcdx", "disputed")]));
    },
  };
}

const setup = { calibration: recall }[workload];
if (!setup || !Number.isSafeInteger(size) || size < 1 || !Number.isSafeInteger(batch) || batch < 1) {
  throw new Error("Invalid benchmark worker arguments");
}
const { run, validate } = await setup();
const samples = [];
let last;
for (let i = 0; i < warmupBatches; i++) for (let j = 0; j < batch; j++) last = run();
global.gc();
const before = process.memoryUsage();
let maxSampledHeapUsedBytes = before.heapUsed, maxSampledRssBytes = before.rss;
const expectedDigest = fingerprint(last);
let stable = true;
for (let i = 0; i < measuredBatches; i++) {
  const start = performance.now();
  for (let j = 0; j < batch; j++) last = run();
  samples.push((performance.now() - start) / batch);
  const usage = process.memoryUsage();
  maxSampledHeapUsedBytes = Math.max(maxSampledHeapUsedBytes, usage.heapUsed);
  maxSampledRssBytes = Math.max(maxSampledRssBytes, usage.rss);
  stable &&= fingerprint(last) === expectedDigest;
}
const peakRssBytes = process.resourceUsage().maxRSS * 1024;
global.gc();
const after = process.memoryUsage();
check("stable-measured-output", stable);
validate(last); // Untimed: decision checks, hashing and extra probes.
console.log(JSON.stringify({
  latency: latencyStats(samples),
  memory: {
    beforeHeapUsedBytes: before.heapUsed, afterGcHeapUsedBytes: after.heapUsed,
    retainedHeapDeltaBytes: after.heapUsed - before.heapUsed, maxSampledHeapUsedBytes,
    beforeRssBytes: before.rss, maxSampledRssBytes, peakRssBytes,
  },
  parity, checks,
}));
