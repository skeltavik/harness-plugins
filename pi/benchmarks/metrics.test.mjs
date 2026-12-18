import assert from "node:assert/strict";
import test from "node:test";
import { compareParity, fingerprint, latencyStats } from "./metrics.mjs";
import { recallStressFixture } from "../auto-learn/eval/recall-fixture.mjs";
import { signature } from "../auto-learn/src/recall.mjs";

test("latency stats use median and nearest-rank p95 without modifying inputs", () => {
  const values = Array.from({ length: 20 }, (_, i) => 20 - i);
  assert.deepEqual(latencyStats(values), { medianMs: 10.5, p95Ms: 19, samplesMs: values });
  assert.equal(latencyStats([2, 1, 3]).medianMs, 2);
  assert.equal(values[0], 20);
  for (const bad of [[], [NaN], [Infinity], [0], [-1]]) assert.throws(() => latencyStats(bad));
});

test("parity is exact, includes abstentions and fails closed on missing or duplicate cases", () => {
  const row = (name, value) => ({ name, digest: fingerprint(value) });
  const a = [row("allow", "yes"), row("abstain", undefined)];
  assert.deepEqual(compareParity(a, [...a].reverse()), { compared: 2, matched: 2, mismatches: [], passed: true });
  assert.deepEqual(compareParity(a, [a[0], row("abstain", null)]).mismatches, ["abstain"]);
  assert.deepEqual(compareParity(a, [a[0]]).mismatches, ["abstain"]);
  assert.deepEqual(compareParity(a, [...a, row("extra", "yes")]).mismatches, ["extra"]);
  assert.throws(() => compareParity([], []));
  assert.throws(() => compareParity(a, [a[0], a[0]]));
});

test("scaled recall fixture keeps distinct training examples and held-out labels", () => {
  const encode = text => signature(text, "fixture-key", "fixture-scope");
  const { examples, probes } = recallStressFixture(encode, 32, ["alpha","beta","gamma","delta","epsilon","zeta","eta","theta"]);
  assert.equal(examples.length, 256);
  assert.equal(new Set(examples.map(row => JSON.stringify(row.order))).size, 256);
  assert.equal(new Set(examples.map(row => row.label)).size, 32);
  assert.equal(probes.length, 512);
  assert.equal(probes.filter(([, expected]) => expected !== undefined).length, 128);
});
