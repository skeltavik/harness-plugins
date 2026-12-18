# Offline PR #55 performance comparison

This suite measures the production functions changed in [PR #55](https://github.com/skeltavik/harness-plugins/pull/55):
`calibrate`, `buildReasoningBlindSnapshot` and `retrieveRankedPrecedents`.
It compares the **actual source** of baseline
`6892ab2f8f453650007e7f2ac8c4de9c2981ebb5` with the candidate commit
(default: HEAD). The exact PR merge is `c62e9f5cc4a225b5292a2c921591eb84ac7b940b`.

## Run locally

Prerequisites: Node 24.24.0 (the CI runtime; native TypeScript stripping and
`node:sqlite`), Git, tar, and a complete local Git history containing the
baseline and candidate. No package install, API key, Pi host, model request,
or network is needed for the suite. Fetch missing Git objects separately
before going offline. Both revisions are exported by Git to disposable
directories; dirty production source is deliberately not measured.

From the repository root:

```sh
node --test pi/benchmarks/metrics.test.mjs
node pi/benchmarks/compare.mjs --output /tmp/benchmark-results.json
# To compare the exact original merge instead of current HEAD:
node pi/benchmarks/compare.mjs --candidate c62e9f5 --output /tmp/pr55-results.json
# Optional hard network isolation on Linux (same as CI):
sudo unshare --net --setuid "$(id -u)" --setgid "$(id -g)" -- \
  env "PATH=$PATH" "$(command -v node)" pi/benchmarks/compare.mjs --output /tmp/benchmark-results.json
```

| Workload | Dataset sizes | PR #55 reference (median) |
| --- | --- | --- |
| Auto-Learn calibration | 32, 128, **256**, 512 labeled examples (groups of eight) | 21.47 → 2.28 ms |
| Reasoning-blind snapshot | 50, **500**, 2,000 user/tool/result triples | 1.57 → 0.094 ms |
| Guardian lexical ranking | 30, **120**, 480 precedents sharing a project (historical run: parent workspace) | 1.41 → 0.32 ms |

The original PR does not include its exact microbenchmark input generator or
batch implementation, so these are **comparable workloads, not a byte-for-byte
reproduction or a promise of the same absolute timings**. Recall uses the
existing stress evaluator's extracted fixture generator; Guardian uses its
existing synthetic `eval/cases.json` and the patterns in the snapshot and
ranking regression tests. All tools in the fixtures are inert data.
The 480-precedent case deliberately exceeds the normal 120-record retention
limit to characterize scaling; it does not change the production limit. The
reported size is the number of input precedents before normal eligibility filters.

## Measurement protocol

- One fresh sequential Node process per workload, size, and revision;
  alternate baseline-first/candidate-first between pairs. Identical fixtures,
  real temporary paths, runtime, batch lengths and environment for both arms.
- Generate inputs, import modules and warm up twice outside measurement.
  Collect 13 measured batches. Calibration batches contain one call; the
  faster snapshot and ranking batches contain ten calls, giving one
  **per-operation batch mean** per sample. Report median and nearest-rank
  p95 of those samples (with 13 samples, this is the maximum; not an end-to-end/provider latency or a percentile of
  individual operations). Timing includes the production call, not extra
  parity probes, hash computation, memory sampling or fixture creation.
- Ranking uses a fixed synthetic clock so recency scores are exactly comparable;
  the monotonic timer is unchanged. No live embedding backend is loaded.
- Memory is in **bytes**: heap and RSS before measurement after explicit GC;
  maximum sampled heap/RSS after measured batches; heap after GC and signed
  retained heap delta; process lifetime peak RSS through measurement
  (`process.resourceUsage().maxRSS`, KiB converted to bytes). The lifetime
  peak includes startup/fixtures/warmup; samples can miss transient heap
  peaks. These are not per-operation allocation counts. GC is not forced
  within timed batches.

## Correctness & isolation

The comparison uses exact SHA-256 fingerprints of complete synthetic
outputs, including undefined abstentions, calibration thresholds and
support, held-out decisions, snapshot text/order/status, ranked entries,
scores, order and learned-block escalation. Extra untimed probes exercise
dissent after term removal, repeats, scope isolation, redaction of a fake
credential, assistant/result-body exclusion, unmatched/late results,
project/HOME/root filtering and BM25 repeats/empty queries. Explicit
expected outcomes prevent two identically broken versions from passing
merely because their digests match. Existing full tests and deterministic
evaluations remain independent and unchanged.

Each worker has an allowlisted environment with an isolated home/Pi
directory and fake canary; it uses Node's permission model with read access
limited to the chosen revision, synthetic fixture directory and benchmark
inputs, no write/child-process permissions. CI additionally enters a
network namespace. Local Node permissions alone are **not** a general
network sandbox; the optional Linux invocation enforces network isolation.
No production security, privacy, voting, policy, or review implementation
is modified. No traces from real accounts or provider requests are used.

## CI artifact

`Offline performance comparison` is separate from the existing Pi plugin CI.
It fails for parity differences, failed expected checks, missing/invalid
measurements, or execution failures — **never for being slower than a timing
threshold**. The report is uploaded even on a failed comparison if available.
It contains workload sizes, commits, fixture file SHA-256s, dirty-fixture flag,
runtime/CPU metadata, raw batch latencies, median/p95, memory, speedup ratios,
comparison counts and failing check identifiers. It contains neither raw
decision evidence nor credentials. Compare timings on the same runner;
shared CI runners can vary and the historical PR values are reference only.
