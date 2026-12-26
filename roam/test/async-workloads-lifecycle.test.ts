import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/pi-roam/v1";
import type { ConversationKey, Location } from "@earendil-works/pi-roam/v1/harness";
import { NodeExecutionEnv, type NestedToolExecutionResult } from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import type { JobView } from "../async-workloads/contract.ts";
import { listJobs, readJob, readOutput, writeJob, type Job } from "../async-workloads/jobs.ts";
import { nestedText } from "../async-workloads/tasks.ts";
import { Workloads } from "../async-workloads/worker.ts";

const conversation = "1" as ConversationKey;
const location = { machine: "one", folder: "/work" } as Location;
const shell = { kind: "shell", conversation, location, command: "not a public label" } as const;

async function until(test: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!test()) {
    assert.ok(Date.now() < deadline, "Job transition timed out");
    await sleep(10);
  }
}

// A controlled environment can stop exactly between validation, launch and completion.
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "async-lifecycle-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const requests: string[] = [];
  const running: { command: string; finish: () => void }[] = [];
  const tools = [{ name: "bash" }];
  const open = {
    ready: async () => {},
    location: async (id: string) => id === "1" ? location : { ...location, machine: "two" },
    durable: { conversation: async () => ({ agent: async () => ({ tools, callable: tools }) }) },
    env: async (): Promise<unknown> => ({ exec: (command: string) => new Promise(resolve => {
      running.push({ command, finish: () => resolve({ ok: true, value: { exitCode: 0 } }) });
    }) }),
    submit: async (_id: string, input: { requestId: string }) => { requests.push(input.requestId); },
  };
  let busy = 0;
  const start = () => {
    const manager = new Workloads(root, () => open as unknown as OpenHarness, (_, count) => { busy = count; });
    t.after(() => manager.close());
    manager.resume();
    return manager;
  };
  return { root, running, tools, open, requests, start, idle: () => busy === 0 };
}

test("wake changes win over stale launches; one stable request survives a lost acknowledgement", async t => {
  const { root, start, running, open, requests, idle } = fixture(t);
  const jobs = start();
  const off = jobs.enqueue({ ...shell, wake: true });
  const on = jobs.enqueue(shell);
  await until(() => running.length === 2);
  jobs.show({ id: off.id, wake: false });
  jobs.show({ id: on.id, wake: true });
  assert.doesNotMatch(jobs.list(), /not a public label/);
  const delivery = Promise.withResolvers<void>();
  const submit = open.submit;
  open.submit = async (id, input) => { await submit(id, input); await delivery.promise; };
  for (const run of running) run.finish();
  await until(() => requests.length > 0);
  jobs.resume();
  jobs.resume();
  assert.equal(idle(), false);
  assert.deepEqual(requests, [on.requestId]);
  delivery.reject(new Error("acknowledgement lost"));
  await until(idle);
  jobs.close();
  open.submit = submit;
  const after = start();
  await until(idle);
  after.resume();
  assert.deepEqual(requests, [on.requestId, on.requestId]);
  assert.equal(readJob(root, on.id)?.notified, true);
  assert.equal(readJob(root, off.id)?.wake, false);
  assert.equal(readJob(root, on.id)?.command, undefined);
});

test("FIFO slots are per machine and folder; queued cancellation and revoked bash never launch", async t => {
  const { start, running, tools, idle } = fixture(t);
  const jobs = start();
  for (const command of ["a", "b", "c", "d", "e"]) jobs.enqueue({ ...shell, name: command, command });
  jobs.enqueue({ ...shell, conversation: "2" as ConversationKey, location: { ...location, machine: "two" } as Location, name: "box", command: "remote" });
  await until(() => running.length === 3);
  assert.deepEqual(running.map(run => run.command), ["a", "b", "remote"]);
  assert.match(jobs.cancel({ name: "e" }), /Cancelled/);
  running[0]!.finish();
  await until(() => running.length === 4);
  assert.equal(running[3]!.command, "c");
  tools.length = 0;
  for (const run of running) run.finish();
  await until(idle);
  assert.equal(running.length, 4);
  assert.match(jobs.show({ name: "d" }), /failed.*\n+.*direct tool/);
});

test("shutdown and cancellation while awaiting readiness cannot start work afterwards", async t => {
  const { root, start, open, running } = fixture(t);
  const ready = Promise.withResolvers<void>();
  open.ready = () => ready.promise;
  const jobs = start();
  const job = jobs.enqueue(shell);
  jobs.cancel({ id: job.id });
  ready.resolve();
  await until(() => readJob(root, job.id)?.status === "cancelled");
  const next = jobs.enqueue(shell);
  jobs.close();
  await sleep(0);
  assert.equal(readJob(root, next.id)?.status, "interrupted");
  assert.deepEqual(running, []);
});

test("restart isolates corrupt records, detects a dead supervisor and consumes a finished receipt once", async t => {
  const { root, start, requests, idle } = fixture(t);
  const job: Job = {
    id: "0000000001", conversation, label: "broken", kind: "shell", detached: true,
    cwd: location.folder, machine: location.machine, command: "never replay", created: 1,
    status: "running", runnerPid: 2147483647, wake: false, requestId: "lost",
  };
  writeJob(root, job);
  writeJob(root, { ...job, id: "0000000002", wake: true, requestId: "finished" });
  writeFileSync(join(root, "0000000002", "runner.json"), JSON.stringify({
    runnerPid: job.runnerPid, status: "done", exitCode: 0, finished: 5,
  }));
  writeJob(root, { ...job, id: "0000000003", status: "done", wake: true, requestId: undefined });
  for (const [id, value] of [["0000000004", "{"], ["0000000005", JSON.stringify(job)]] as const) {
    mkdirSync(join(root, id));
    writeFileSync(join(root, id, "job.json"), value);
  }
  const jobs = start();
  await until(idle);
  assert.equal(readJob(root, job.id)?.status, "interrupted");
  assert.equal(readJob(root, "0000000002")?.exitCode, 0);
  assert.equal(jobs.list().split("\n").length, 3);
  assert.deepEqual(requests, ["finished"]);
});

test("tool output preserves structured JSON but leaves binary image data out of text", () => {
  const result = { taskId: 1, isError: false, diagnostics: [] } as unknown as NestedToolExecutionResult;
  const output: Record<string, string>[] = [{ type: "text", text: "caption" }, { type: "image", data: "binary" }];
  assert.equal(nestedText({ ...result, structuredOutput: output }), "caption\n[non-text output omitted]");
  assert.equal(nestedText({ ...result, structured: true, structuredOutput: [1, 2] }), "[1,2]");
});

test("recovery reserves queued jobs oldest first and never falls back to local execution", async t => {
  const { root, start, open, running, idle } = fixture(t);
  const ready = Promise.withResolvers<void>();
  open.ready = () => ready.promise;
  for (const n of [3, 1, 2]) {
    writeJob(root, {
      id: `000000000${n}`, conversation, label: `local ${n}`, kind: "shell", detached: true,
      cwd: location.folder, machine: location.machine, command: "exit 0", created: n,
      status: "queued", wake: false,
    });
  }
  const jobs = start();
  assert.match(jobs.show({ name: "local 1" }), /running/);
  assert.match(jobs.show({ name: "local 2" }), /running/);
  assert.match(jobs.show({ name: "local 3" }), /queued/);
  ready.resolve();
  await until(idle);
  assert.deepEqual(running, []);
  for (const n of [1, 2, 3]) assert.match(jobs.show({ name: `local ${n}` }), /failed.*\n+Shell environment/);
});

test("a removed job record cannot keep a detached monitoring slot busy forever", async t => {
  const { root, start, idle } = fixture(t);
  writeJob(root, {
    id: "0000000001", conversation, label: "gone", kind: "shell", detached: true,
    cwd: location.folder, machine: location.machine, command: "never replay", created: 1,
    status: "running", runnerPid: process.pid, wake: false, requestId: "missing",
  });
  start();
  assert.equal(idle(), false);
  rmSync(join(root, "0000000001"), { recursive: true });
  await until(idle);
});

test("a queued worker-scoped command refuses an unexpected local Node environment", {
  skip: process.platform === "win32",
}, async t => {
  const { root, start, open, running, idle } = fixture(t);
  const jobs = start();
  jobs.enqueue({ ...shell, command: "first" });
  jobs.enqueue({ ...shell, command: "second" });
  const queued = jobs.enqueue({ ...shell, command: "exit 0" });
  assert.equal(queued.status, "queued");
  await until(() => running.length === 2);
  open.env = async () => new NodeExecutionEnv({ cwd: root });
  for (const run of running) run.finish();
  await until(idle);
  assert.match(jobs.show({ id: queued.id }), /failed.*\n+Shell environment/);
});

test("recent results are bounded summaries in completion order and do not keep the worker busy", t => {
  const { root } = fixture(t);
  for (let n = 1; n <= 7; n++) {
    writeJob(root, {
      id: `000000000${n}`, conversation, label: n === 1 ? "old private command" : `run ${n}`,
      kind: "shell", status: "done", created: n, finished: 100 - n, exitCode: 0, wake: false,
      requestId: n === 1 ? undefined : `request-${n}`,
    });
  }
  let items: JobView[] = [];
  let busy = -1;
  const manager = new Workloads(root, () => undefined, (feed, count) => { items = feed; busy = count; });
  assert.equal(busy, 0);
  assert.deepEqual(items.map(item => item.end), [99, 98, 97, 96, 95]);
  assert.doesNotMatch(JSON.stringify(items), /private command|request-|conversation|wake/);
  assert.equal(manager.list().split("\n").length, 7);
  manager.close();
});

test("worker plugin jobs use the queue, cancel on request, and keep private output and failures off disk", async t => {
  const { root, start, idle, requests } = fixture(t);
  const jobs = start();
  const task = (label: string, signal?: AbortSignal) =>
    jobs.plugin(conversation, label, async aborted => {
      await new Promise<void>(resolve => aborted.addEventListener("abort", () => resolve(), { once: true }));
      throw new Error("private input");
    }, signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT);
  const first = task("Dreaming");
  const stop = new AbortController();
  const second = task("Testing", stop.signal);
  let ran = false;
  const queued = jobs.plugin(conversation, "Third", async () => { ran = true; }, BACKGROUND_CONTEXT);
  await until(() => listJobs(root).filter(j => j.status === "running").length === 2);
  assert.match(jobs.list(), /queued +plugin/);
  jobs.show({ name: "Dreaming", wake: true });
  jobs.cancel({ name: "Third" });
  await assert.rejects(queued, /did not complete/);
  assert.equal(ran, false);
  jobs.cancel({ name: "Dreaming" });
  await assert.rejects(first, /did not complete/);
  stop.abort();
  await assert.rejects(second, /did not complete/);
  await jobs.plugin(conversation, "Complete", async () => {}, BACKGROUND_CONTEXT);
  await assert.rejects(jobs.plugin(conversation, "Error", async () => { throw new Error("private input"); }, BACKGROUND_CONTEXT), /did not complete/);
  await until(idle);
  assert.equal(listJobs(root).filter(j => j.status === "cancelled").length, 3);
  assert.equal(listJobs(root).filter(j => j.status === "failed").length, 1);
  assert.equal(listJobs(root).filter(j => j.status === "done").length, 1);
  assert.doesNotMatch(JSON.stringify(listJobs(root)), /private input/);
  for (const j of listJobs(root)) assert.equal(readOutput(root, j.id), "");
  assert.deepEqual(requests, []);
});

test("two sessions: cancelling one task leaves the other running and delivers only its wake",async t=>{
  const a=fixture(t),b=fixture(t);
  const left=a.start(),right=b.start();
  const cancel=left.enqueue(shell);
  right.enqueue({...shell,wake:true});
  await until(()=>a.running.length===1 && b.running.length===1);
  left.cancel({id:cancel.id});
  a.running[0].finish();
  await until(a.idle);
  assert.equal(b.idle(),false);
  b.running[0].finish();
  await until(()=>b.idle() && b.requests.length===1);
  assert.equal(a.requests.length,0);
  assert.equal(listJobs(a.root)[0].status,"cancelled");
  assert.equal(listJobs(b.root)[0].status,"done");
});
