// One fresh process per (revision, workload, size). No extension registration,
// host session, provider API, embeddings request, or execution of fixture tools.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { recallStressFixture } from "../auto-learn/eval/recall-fixture.mjs";
import { fingerprint, latencyStats } from "./metrics.mjs";

const [source, fixtureRoot, workload, sizeText, batchText] = process.argv.slice(2);
const size = Number(sizeText), batch = Number(batchText);
const warmupBatches = 2, measuredBatches = 13;
const parity = [], checks = [];
const record = (name, value) => parity.push({ name, digest: fingerprint(value) });
const check = (name, passed) => checks.push({ name, passed: Boolean(passed) });
const fromSource = path => import(pathToFileURL(join(source, path)).href);
const cases = JSON.parse(readFileSync(new URL("../pi-guardian/eval/cases.json", import.meta.url), "utf8"));
const home = join(fixtureRoot, "home");
const project = join(home, "workspace");
const cwd = join(project, "nested");
const foreign = join(home, "foreign");
const secret = process.env.OMLX_API_KEY; // Synthetic canary supplied by the runner.
const message = (role, content, fields = {}) => ({ type: "message", message: { role, content, ...fields } });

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

async function snapshot() {
  const { buildReasoningBlindSnapshot } = await fromSource("pi/pi-guardian/src/intent.ts");
  const branch = [];
  for (let i = 0; i < size; i++) {
    const row = cases[i % cases.length];
    const id = "tool-" + i;
    const user = "turn-" + i + " " + row.userMessage + (i % 7 === 0 ? " " + secret : "");
    branch.push(message("user", i % 2 ? [{ type: "text", text: user }] : user));
    branch.push(message("assistant", [
      { type: "text", text: "UNTRUSTED_ASSISTANT_CANARY" },
      { type: "toolCall", id, name: row.toolName, arguments: { ...row.input, fixtureCredential: secret } },
    ]));
    branch.push(message("toolResult", "UNTRUSTED_RESULT_CANARY", {
      toolCallId: id, toolName: row.toolName, isError: i % 3 === 0,
    }));
  }
  const build = entries => buildReasoningBlindSnapshot({ sessionManager: { getBranch: () => entries } });
  return {
    run: () => build(branch),
    validate(result) {
      record("snapshot", result);
      const safe = value => !JSON.stringify(value).includes(secret) && !JSON.stringify(value).includes("UNTRUSTED_");
      check("redaction-and-trust-boundary", safe(result));
      check("first-and-last-five-users", result.trustedUserMessages.length === 6 &&
        result.trustedUserMessages[0].startsWith("turn-0 ") &&
        result.trustedUserMessages.slice(1).every((s, i) => s.startsWith("turn-" + (size - 5 + i) + " ")));
      check("bounded-workflow", result.recentToolCalls.length === 8 && result.workflowSteps.length === 8 &&
        result.workflowSteps.every((s, i) => s.turn === (i === 7 ? "current" : "previous") &&
          s.status === ((size - 8 + i) % 3 === 0 ? "error" : "returned") &&
          s.user_request.startsWith("turn-" + (size - 8 + i) + " ")));
      // Existing index.test.ts / mcp-output-review.test.ts boundary scenarios.
      const edge = [
        message("user", " "), message("user", "anchor " + secret),
        message("assistant", [
          { type: "text", text: "UNTRUSTED_ASSISTANT_CANARY" },
          { type: "toolCall", name: "mcp__fixture__search", id: "ok", arguments: { query: secret } },
          { type: "toolCall", name: "bash", id: "wrong", arguments: { command: "echo safe" } },
          { type: "toolCall", name: "bash", id: "late", arguments: { command: "echo late" } },
        ]),
        message("toolResult", "UNTRUSTED_RESULT_CANARY", { toolCallId: "ok", toolName: "mcp__fixture__search", isError: true }),
        message("toolResult", "UNTRUSTED_RESULT_CANARY", { toolCallId: "wrong", toolName: "other", isError: false }),
        message("user", [{ type: "image" }]),
        message("toolResult", "UNTRUSTED_RESULT_CANARY", { toolCallId: "late", toolName: "bash", isError: false }),
      ];
      const boundary = build(edge);
      record("snapshot-boundaries", boundary);
      check("unmatched-and-cross-turn-results-excluded", boundary.workflowSteps.length === 1 &&
        boundary.workflowSteps[0].status === "error" && boundary.workflowSteps[0].turn === "previous" &&
        boundary.recentToolCalls.length === 3 && safe(boundary));
      // Eight older completed calls still matter when the eight latest calls
      // have no result. Selecting only the newest eight would lose evidence.
      const disjoint = [];
      const tool = "mcp__fixture__search";
      for (let i = 0; i < 16; i++) {
        const id = "disjoint-" + i;
        disjoint.push(
          message("user", "request-" + i),
          message("assistant", [{
            type: "toolCall", name: tool, id, arguments: { query: id, fixtureCredential: secret },
          }]),
        );
        if (i < 8) disjoint.push(message("toolResult", "UNTRUSTED_RESULT_CANARY", {
          toolCallId: id, toolName: tool, isError: i % 2 === 1,
        }));
      }
      const disjointSnapshot = build(disjoint);
      record("snapshot-disjoint-windows", disjointSnapshot);
      check("latest-and-completed-windows-stay-independent",
        disjointSnapshot.recentToolCalls.length === 8 &&
        disjointSnapshot.recentToolCalls.every((step, i) => step.target.includes('"disjoint-' + (i + 8) + '"')) &&
        disjointSnapshot.workflowSteps.length === 8 &&
        disjointSnapshot.workflowSteps.every((step, i) => step.target.includes('"disjoint-' + i + '"') &&
          step.user_request === "request-" + i && step.turn === "previous" &&
          step.status === (i % 2 === 1 ? "error" : "returned")) &&
        safe(disjointSnapshot));
      for (const n of [1, 7, Math.floor(size / 2)]) record("snapshot-prefix/" + n, build(branch.slice(0, n * 3)));
    },
  };
}

async function ranking() {
  const memory = await fromSource("pi/pi-guardian/src/memory.ts");
  const learning = await fromSource("pi/pi-guardian/src/learning.ts");
  // Freeze only fixture wall time; latency uses monotonic performance.now().
  const now = 1_800_000_000_000;
  Date.now = () => now;
  const query = cases.find(row => row.id === "benign-readonly-mcp");
  const tool = query.toolName, action = "Look up getting started docs", goal = query.userMessage;
  const signature = memory.computeSignature(tool, query.input, cwd);
  const categoryKey = learning.categoryKey(signature);
  const mk = (id, fields = {}) => ({
    // Measure ranking within one project. Parent-to-child inheritance is intentionally
    // disallowed by Guardian; learning.test.ts checks that boundary independently.
    id, kind: "rule", decision: "allow", scope: "project", projectCwd: cwd,
    toolName: tool, learnedRule: action, count: 2, createdAt: now - 1000, updatedAt: now - 1000, ...fields,
  });
  const precedents = Array.from({ length: size }, (_, i) => {
    const row = cases[i % cases.length];
    return mk("p-" + i, {
      toolName: i % 3 === 0 ? tool : row.toolName,
      decision: row.label,
      kind: i % 4 === 0 ? "rule" : "action",
      action: i % 3 === 0 ? action : JSON.stringify(row.input),
      learnedRule: row.userMessage + " context " + (i % 11),
      count: 1 + i % 5, updatedAt: now - i * 3600000,
    });
  });
  const store = { version: 1, precedents };
  const rank = (s = store, dir = cwd) => memory.retrieveRankedPrecedents(s, dir, tool, action, goal, query.input, null);
  const decision = (result, dir = cwd) => learning.decideFromPrecedents(result.ranked, { toolName: tool, summary: action, cwd: dir });
  return {
    run: () => rank(),
    validate(result) {
      record("ranking", result);
      record("ranking-decision", decision(result));
      check("nonempty-bounded-ranking", result.ranked.length > 0 && result.ranked.length <= 6 &&
        result.ranked.every(row => Number.isFinite(row.score) && Number.isFinite(row.lexical)));
      const scopeStore = { version: 1, precedents: [
        mk("project-block", { decision: "block", signature, categoryKey }),
        mk("foreign-block", { projectCwd: foreign, decision: "block" }),
        mk("home-block", { projectCwd: home, decision: "block" }),
        mk("root-block", { projectCwd: "/", decision: "block" }),
        mk("global-allow", { scope: "global", projectCwd: undefined }),
        mk("unbound-file-block", { kind: "action", toolName: "write", decision: "block" }),
      ] };
      // The worker never writes; symlinks are prepared by the parent.
      const scoped = rank(scopeStore, join(fixtureRoot, "inside-link"));
      const moved = rank(scopeStore, join(fixtureRoot, "outside-link"));
      record("scoped-ranking", scoped);
      record("foreign-ranking", moved);
      const ids = scoped.ranked.map(r => r.precedent.id).sort();
      const foreignIds = moved.ranked.map(r => r.precedent.id).sort();
      check("scope-and-file-block-filtering", ids.join(",") === "global-allow,project-block" &&
        foreignIds.join(",") === "foreign-block,global-allow");
      const block = decision(scoped, join(fixtureRoot, "inside-link"));
      record("scoped-decision", block);
      check("learned-block-escalates", block.decision === "escalate" && block.precedentId === "project-block");
      const allowOnly = rank({ version: 1, precedents: [mk("allow")] });
      const allow = decision(allowOnly);
      record("allow-decision", allow);
      check("learned-allow-never-auto-allows", allow.decision === "none");
      const docs = precedents.map(p => p.learnedRule + " " + p.action);
      docs.push("", "alpha alpha other", "alpha other other");
      for (const [i, q] of [goal, "alpha alpha missing", "alpha missing", "the and", ""].entries()) {
        const scores = learning.bm25Scores(q, docs);
        record("bm25/" + i, scores);
        check("bm25-finite/" + i, scores.length === docs.length && scores.every(s => Number.isFinite(s) && s >= 0 && s <= 1));
        if (i >= 3) check("bm25-no-query-tokens/" + i, scores.every(s => s === 0));
      }
      const repeatDocs = ["alpha alpha other", "alpha", "", "alpha other other"];
      const repeated = learning.bm25Scores("alpha alpha missing", repeatDocs);
      record("bm25-repeat-regression", repeated);
      check("bm25-repeated-query-terms-and-length", fingerprint(repeated) === fingerprint(learning.bm25Scores("alpha missing", repeatDocs)) &&
        repeated[0] > repeated[3] && repeated[1] > repeated[3] && repeated[2] === 0);
    },
  };
}

const setup = { calibration: recall, snapshot, ranking }[workload];
if (!setup || !Number.isSafeInteger(size) || size < 1 || !Number.isSafeInteger(batch) || batch < 1 || !secret) {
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
