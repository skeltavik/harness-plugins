import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release, tmpdir, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { compareParity } from "./metrics.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const baselineRef = "6892ab2f8f453650007e7f2ac8c4de9c2981ebb5";
const pr55Merge = "c62e9f5cc4a225b5292a2c921591eb84ac7b940b";
const args = process.argv.slice(2);
const opts = { "--candidate": "HEAD", "--output": "benchmark-results.json" };
const seen = new Set();
while (args.length) {
  const name = args.shift(), value = args.shift();
  if (!Object.hasOwn(opts, name) || seen.has(name) || !value || value.startsWith("-")) {
    throw new Error("Usage: node pi/benchmarks/compare.mjs [--candidate <commit>] [--output <file>]");
  }
  seen.add(name);
  opts[name] = value;
}
const outfile = resolve(opts["--output"]);
const git = (args, options = {}) => execFileSync("git", ["--no-replace-objects", ...args], {
  cwd: root, env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" },
  ...options,
});
const commit = ref => git(["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"], { encoding: "utf8" }).trim();
const workloads = [
  { name: "calibration", unit: "labeledExamples", sizes: [32, 128, 256, 512], batch: 1, prSize: 256, reportedMs: [21.47, 2.28] },
  { name: "snapshot", unit: "userToolResultTriples", sizes: [50, 500, 2000], batch: 10, prSize: 500, reportedMs: [1.57, 0.094] },
  { name: "ranking", unit: "precedents", sizes: [30, 120, 480], batch: 10, prSize: 120, reportedMs: [1.41, 0.32] },
];
const report = {
  schemaVersion: 1, status: "running",
  revisions: { baseline: baselineRef, candidate: null, pr55Merge },
  environment: { node: process.version, v8: process.versions.v8, platform: platform(), arch: arch(),
    osRelease: release(), cpuModel: cpus()[0]?.model, logicalCpus: cpus().length, totalMemoryBytes: totalmem() },
  methodology: { warmupBatches: 2, measuredBatches: 13, latency: "milliseconds per operation within each batch",
    p95: "nearest rank", memory: "process-local bytes; sampled post-batch heap/RSS and lifetime peak RSS before parity probes",
    dataset: "synthetic versioned fixtures from benchmark checkout", timingGate: false },
  results: [],
};
function save() {
  mkdirSync(dirname(outfile), { recursive: true });
  writeFileSync(outfile, JSON.stringify(report, null, 2) + "\n");
}
const tmp = mkdtempSync(join(tmpdir(), "harness-bench-"));
let step = "resolve-revisions";
try {
  report.revisions.baseline = commit(baselineRef);
  report.revisions.candidate = commit(opts["--candidate"]);
  if (report.revisions.baseline === report.revisions.candidate) throw new Error("Candidate equals baseline");
  report.revisions.fixtureCheckout = commit("HEAD");
  // Record modified tracked or added benchmark files as a reproducibility warning,
  // but benchmarked implementations always come from immutable Git objects.
  report.revisions.fixtureCheckoutDirty = Boolean(git(["status", "--porcelain", "--untracked-files=normal", "--",
    "pi/benchmarks", "pi/auto-learn/eval/recall-fixture.mjs", "pi/pi-guardian/eval/cases.json"], { encoding: "utf8" }).trim());
  report.fixtureSha256 = Object.fromEntries([
    "pi/benchmarks/compare.mjs", "pi/benchmarks/worker.mjs", "pi/benchmarks/metrics.mjs",
    "pi/auto-learn/eval/recall-fixture.mjs", "pi/pi-guardian/eval/cases.json",
  ].map(path => [path, createHash("sha256").update(readFileSync(join(root, path))).digest("hex")]));
  step = "export-commits";
  const sources = {};
  for (const arm of ["baseline", "candidate"]) {
    const dir = sources[arm] = join(tmp, arm);
    mkdirSync(dir);
    const archive = git(["archive", "--format=tar", report.revisions[arm],
      "pi/auto-learn/src", "pi/auto-learn/package.json", "pi/pi-guardian/src", "pi/pi-guardian/package.json"],
      { maxBuffer: 32 * 1024 * 1024 });
    execFileSync("tar", ["-xf", "-", "-C", dir], { input: archive });
  }
  // Same real paths and synthetic canary for both arms; never use the caller's
  // HOME, Pi auth/config, session traces, provider tokens, or NODE_OPTIONS.
  const fixture = join(tmp, "fixture"), home = join(fixture, "home"), agent = join(home, "agent");
  for (const dir of [agent, join(home, "workspace", "nested"), join(home, "foreign")]) mkdirSync(dir, { recursive: true });
  symlinkSync(join(home, "workspace", "nested"), join(fixture, "inside-link"), "dir");
  symlinkSync(join(home, "foreign"), join(fixture, "outside-link"), "dir");
  const env = {
    HOME: home, USERPROFILE: home, TMPDIR: fixture,
    PI_CODING_AGENT_DIR: agent, PI_TELEMETRY: "0", PI_SKIP_VERSION_CHECK: "1",
    OMLX_API_KEY: "offline-fixture-canary-123456789",
  };
  function run(arm, w, size) {
    step = w.name + "/" + size + "/" + arm;
    const worker = fileURLToPath(new URL("./worker.mjs", import.meta.url));
    const child = spawnSync(process.execPath, [
      "--expose-gc", "--permission",
      "--allow-fs-read=" + join(root, "pi/benchmarks"),
      "--allow-fs-read=" + join(root, "pi/auto-learn/eval/recall-fixture.mjs"),
      "--allow-fs-read=" + join(root, "pi/pi-guardian/eval/cases.json"),
      "--allow-fs-read=" + join(root, "package.json"),
      "--allow-fs-read=" + join(root, "pi/auto-learn/package.json"),
      "--allow-fs-read=" + sources[arm], "--allow-fs-read=" + fixture,
      worker, sources[arm], fixture, w.name, String(size), String(w.batch),
    ], { cwd: fixture, env, encoding: "utf8", timeout: 120_000, maxBuffer: 8 * 1024 * 1024 });
    if (child.error || child.status !== 0) {
      // No raw worker payload or host environment in the machine-readable artifact.
      if (child.stderr) console.error(child.stderr);
      throw new Error("Benchmark worker failed: " + step);
    }
    const result = JSON.parse(child.stdout);
    if (!result.checks.length || !result.parity.length) throw new Error("Missing validation results");
    return result;
  }
  let index = 0;
  for (const w of workloads) for (const size of w.sizes) {
    const order = index++ % 2 ? ["candidate", "baseline"] : ["baseline", "candidate"];
    const arms = {};
    for (const arm of order) arms[arm] = run(arm, w, size);
    const { parity: left, ...baseline } = arms.baseline;
    const { parity: right, ...candidate } = arms.candidate;
    const parity = compareParity(left, right);
    const passed = parity.passed && [...baseline.checks, ...candidate.checks].every(check => check.passed === true);
    report.results.push({
      workload: w.name, size, sizeUnit: w.unit, operationsPerBatch: w.batch, executionOrder: order,
      ...(size === w.prSize ? { pr55ReportedMedianMs: { baseline: w.reportedMs[0], candidate: w.reportedMs[1] } } : {}),
      baseline, candidate, parity, passed,
      medianSpeedup: baseline.latency.medianMs / candidate.latency.medianMs,
      p95Speedup: baseline.latency.p95Ms / candidate.latency.p95Ms,
    });
    save();
    console.log(w.name + "/" + size + ": " + baseline.latency.medianMs.toFixed(3) + " -> " +
      candidate.latency.medianMs.toFixed(3) + " ms; parity " + parity.matched + "/" + parity.compared +
      "; correctness " + (passed ? "PASS" : "FAIL"));
  }
  report.status = report.results.every(row => row.passed) ? "passed" : "failed";
  if (report.status !== "passed") process.exitCode = 1;
} catch (error) {
  report.status = "error";
  report.failedStep = step;
  console.error(error.message);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
  save();
}
