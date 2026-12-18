import { createHash } from "node:crypto";

// Nearest-rank p95; median interpolates the two middle observations for even N.
export function latencyStats(samples) {
  if (!samples.length || samples.some(n => !Number.isFinite(n) || n <= 0)) {
    throw new Error("Missing or invalid latency samples");
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return {
    medianMs: sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2,
    p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
    samplesMs: samples,
  };
}

// Undefined is an explicit abstention, not a missing comparison.
export function fingerprint(value) {
  return createHash("sha256").update(JSON.stringify([value === undefined ? "undefined" : "value", value])).digest("hex");
}

export function compareParity(baseline, candidate) {
  if (!baseline.length || new Set(baseline.map(row => row.name)).size !== baseline.length ||
      new Set(candidate.map(row => row.name)).size !== candidate.length) {
    throw new Error("Empty or duplicate parity cases");
  }
  const left = new Map(baseline.map(row => [row.name, row.digest]));
  const right = new Map(candidate.map(row => [row.name, row.digest]));
  const names = [...new Set([...left.keys(), ...right.keys()])];
  const mismatches = names.filter(name => !left.has(name) || !right.has(name) || left.get(name) !== right.get(name));
  return { compared: names.length, matched: names.length - mismatches.length, mismatches, passed: mismatches.length === 0 };
}
