import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  BACKGROUND_CONTEXT,
  type Context,
  contribute,
  defineFacet,
  invalid,
  obj,
  oneOf,
  opt,
  str,
  bool,
  unknown,
  uuidv7,
  until,
  withCancel,
} from "@earendil-works/pi-roam/v1";
import {
  conversationId,
  conversationKey,
  inputDraft,
  type ConversationKey,
  type InputAuthor,
  type Location,
} from "@earendil-works/pi-roam/v1/harness";
import {
  admitBySessionAccess,
  NodeExecutionEnv,
  defineExtension,
  type Agent,
  configure,
  type Conversation,
  WorkerBusy,
  WorkerRuntime,
  type ExecutionEnv,
} from "@earendil-works/pi-roam/v1/worker";
import {
  defineTool,
  HarnessPlugins,
  type OpenHarness,
  SessionHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { asyncWorkloads } from "./plugin.ts";
import { AgentAnchorTask, ToolJobTask, type ToolJobResult } from "./tasks.ts";
import { Jobs, type JobView, PluginJobs, type PluginRunner } from "./contract.ts";
import {
  active, alive, cleanLabel, describe, jobDir, listJobs, plain, readJob, readJson, readOutput,
  writeJob, writeOutput, type Job, type Status,
} from "./jobs.ts";
import { RUNNER_SOURCE } from "./runner.ts";

const OUTPUT_TAIL = 65536;
const SHOW_TAIL = 24000;
const MAX_JOBS = 16;
import { canLaunch, pendingNotice } from "./schedule.ts";
const KEEP_FINISHED = 50;
const RECENT = 5;

function view(job: Job): JobView {
  const { id, kind, status, label, started, created, finished, exitCode } = job;
  return {
    id, kind, status, start: started ?? created,
    // Older versions used the full command or task as a default label.
    label: job.requestId ? label : `${kind} · ${id}`,
    ...(finished === undefined ? {} : { end: finished }),
    ...(Number.isSafeInteger(exitCode) ? { exitCode } : {}),
  };
}

function tail(text: string) {
  return text.length > SHOW_TAIL ? "[tail]\n" + text.slice(-SHOW_TAIL).replace(/^[\udc00-\udfff]/, "") : text;
}

type Terminal = Exclude<Status, "running" | "queued">;
type PrivateWork = {
  work: (signal: AbortSignal) => Promise<void>;
  finish: (ok: boolean) => void;
};
type Run = {
  job: Job;
  cancel: () => void;
  cancelled?: boolean;
  detached?: boolean;
  output?: string;
  flushAt?: number;
};

// LocalExecutionEnv inherits Node's exec, but DaemonCommandsExecutionEnv also
// extends it and overrides exec. Never bypass a daemon or a remote environment.
function localShell(env: ExecutionEnv) {
  return process.platform !== "win32" && env instanceof NodeExecutionEnv && env.exec === NodeExecutionEnv.prototype.exec;
}

const excluded = new Set([
  "async_workload", "codemode", "auto_learn", "ask_user_question", "handoff", "proton_pass", "goal", "codex_compact",
]);
function requireTool(agent: Agent, name: string) {
  if (excluded.has(name) || name.startsWith("skeltavik__memory__") || !agent.tools.some(tool => tool.name === name && tool.deferred !== true) ||
      !agent.callable.some(tool => tool.name === name)) {
    throw invalid("args", "Expected an active, non-interactive direct tool callable by other tools.");
  }
}


import {collector,sampleKey,type Sink} from "../shared/metrics.ts";
export class Workloads {
  readonly #root: string;
  readonly #open: () => OpenHarness | undefined;
  readonly #publish: (jobs: JobView[], busy: number) => void;
  readonly #queue: Job[] = [];
  readonly #recent: JobView[] = [];
  readonly #running = new Map<string, Run>();
  readonly #private = new Map<string, PrivateWork>();
  readonly #notifying = new Set<string>();
  #closed = false;
  private readonly metric?:Sink;

  constructor(root: string, open: () => OpenHarness | undefined, publish: (jobs: JobView[], busy: number) => void, metric?:Sink) {
    this.#root = root;
    this.#open = open;
    this.#publish = publish;
    this.metric=metric;
    mkdirSync(root, { recursive: true, mode: 0o700 });
    // History is newest first. Restore in the opposite order, reserving all
    // existing runners before scheduling anything from the queue.
    for (const job of listJobs(root).reverse()) {
      if (!active(job)) {
        this.#remember(job);
        continue;
      }
      if (job.kind === "shell" && job.detached) {
        if (job.status === "queued") {
          this.#queue.push(job);
        } else {
          this.#watchDetached(job);
        }
        continue;
      }
      this.#interrupt(job);
    }
    this.#syncBusy();
  }

  resume() {
    if (this.#closed || !this.#open()) return;
    this.#schedule();
    for (const job of listJobs(this.#root)) if (!active(job)) void this.#notify(job);
  }

  list(name?: string): string {
    const needle = name?.trim().toLowerCase();
    const jobs = listJobs(this.#root).filter((job) => !needle || job.label.toLowerCase().includes(needle));
    if (!jobs.length) return "No matching background jobs.";
    return jobs.map((job) => describe(job) + (job.wake && active(job) ? " [following]" : "")).join("\n");
  }

  show(input: { id?: string; name?: string; wake?: boolean }): string {
    const job = this.#resolve("show", input);
    if (input.wake !== undefined && active(job) && job.kind !== "plugin") {
      job.wake = input.wake === true;
      const live = this.#running.get(job.id)?.job ?? this.#queue.find(item => item.id === job.id);
      writeJob(this.#root, job);
      if (live) live.wake = job.wake;
    }
    const text = this.#running.get(job.id)?.output ?? readOutput(this.#root, job.id);
    return (
      describe(job) +
      (job.wake && active(job) ? " [following]" : "") +
      "\n" +
      tail(text)
    );
  }

  // Trusted worker callbacks use the real FIFO and cancellation path. Keep only the
  // public label and lifecycle on disk; neither callback nor result crosses the wire.
  readonly plugin: PluginRunner["run"] = async (conversation, label, work, ctx) => {
    ctx.abortSignal?.throwIfAborted();
    const done = Promise.withResolvers<boolean>();
    const job = this.enqueue({ kind: "plugin", conversation, name: label, work, finish: done.resolve });
    const abort = () => { if (!this.#closed && this.#private.has(job.id)) this.cancel({ id: job.id }); };
    ctx.abortSignal?.addEventListener("abort", abort, { once: true });
    try {
      if (!await done.promise) throw new Error("Background plugin job did not complete.");
    } finally { ctx.abortSignal?.removeEventListener("abort", abort); }
  };

  enqueue(input: {
    name?: string;
    wake?: boolean;
    conversation: ConversationKey;
    location?: Location;
  } & (
    | ({ kind: "plugin" } & PrivateWork)
    | { kind: "shell"; command: string; detached?: boolean }
    | { kind: "tool"; tool: string; args: Record<string, unknown> }
    | {
        kind: "agent";
        task: string;
        model: { provider: string; modelId: string };
        thinking: string;
        tools: string[];
      }
  )): Job {
    if (this.#closed) throw new Error("Async workloads are closing.");
    const history = listJobs(this.#root);
    if (this.#queue.length + this.#running.size >= MAX_JOBS) throw new Error("Queue full (16 jobs).");
    const inactive = history.filter(job => !active(job) && !this.#notifying.has(job.id) && !this.#running.has(job.id));
    inactive.sort((a, b) => (b.finished ?? b.created) - (a.finished ?? a.created));
    for (const old of inactive.slice(KEEP_FINISHED - 1)) {
      rmSync(jobDir(this.#root, old.id), { recursive: true, force: true });
    }
    const id = randomBytes(5).toString("hex");
    const fallback = input.kind === "tool" ? input.tool : input.kind;
    const base = {
      id,
      kind: input.kind,
      label: cleanLabel(input.name?.trim() || fallback) || input.kind,
      conversation: input.conversation,
      wake: input.kind !== "plugin" && input.wake === true,
      created: Math.max(Date.now(), (history[0]?.created ?? 0) + 1),
      requestId: uuidv7(),
      status: "queued" as const,
      ...(input.kind === "shell" ? { detached: input.detached === true } : {}),
      ...(input.location === undefined
        ? {}
        : { machine: input.location.machine, cwd: input.location.folder }),
    };
    const job: Job =
      input.kind === "plugin" ? base :
      input.kind === "shell"
        ? { ...base, command: input.command }
        : input.kind === "tool"
          ? { ...base, tool: input.tool, args: input.args }
          : {
              ...base,
              task: input.task,
              model: input.model,
              thinking: input.thinking,
              tools: input.tools,
            };
    mkdirSync(jobDir(this.#root, id), { recursive: true, mode: 0o700 });
    writeOutput(this.#root, id, "");
    writeJob(this.#root, job);
    if (input.kind === "plugin") this.#private.set(id, { work: input.work, finish: input.finish });
    this.#queue.push(job);
    this.#schedule();
    return job;
  }

  cancel(input: { id?: string; name?: string }): string {
    const job = this.#resolve("cancel", input);
    if (job.status === "queued") {
      const at = this.#queue.findIndex(item => item.id === job.id);
      if (at >= 0) this.#queue.splice(at, 1);
      job.status = "cancelled";
      job.requestId ??= uuidv7();
      job.finished = Date.now();
      this.#record(job);
      void this.#notify(job);
      this.#schedule();
      return `Cancelled: ${job.id}`;
    }
    const running = this.#running.get(job.id);
    if (running !== undefined) {
      if (!running.cancelled) {
        running.cancel();
        running.cancelled = true;
      }
      return `Cancellation requested: ${job.id}`;
    }
    return `${job.id} is already ${job.status}.`;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const job of this.#queue) {
      if (!job.detached) this.#interrupt(job);
    }
    this.#queue.length = 0;
    for (const run of this.#running.values()) {
      if (run.detached) continue;
      run.cancel();
      if (run.output !== undefined) writeOutput(this.#root, run.job.id, run.output);
      if (run.job.detached && !run.cancelled) {
        // Validation was still awaiting the harness. No supervisor was spawned yet.
        run.job.status = "queued";
        delete run.job.started;
        writeJob(this.#root, run.job);
      } else {
        this.#interrupt(run.job);
      }
    }
    this.#running.clear();
    this.#notifying.clear();
    this.#syncBusy();
  }

  #interrupt(job: Job) {
    job.status = "interrupted";
    job.requestId ??= uuidv7();
    job.finished = Date.now();
    this.#record(job);
  }

  #record(job: Job) {
    if(job.kind!=="plugin" && job.started && job.finished){
      try { this.metric?.({operation:"jobs.run",outcome:job.status==="done"?"ok":job.status==="cancelled"?"cancelled":"failed",
        ms:job.finished-job.started,count:1}); } catch { /* optional */ }
    }
    const callback = this.#private.get(job.id);
    this.#private.delete(job.id);
    callback?.finish(job.status === "done");
    writeJob(this.#root, job);
    this.#remember(job);
  }

  #remember(job: Job) {
    this.#recent.unshift(view(job));
    this.#recent.sort((a, b) => (b.end ?? b.start) - (a.end ?? a.start));
    this.#recent.splice(RECENT);
  }

  #resolve(action: "show" | "cancel", input: { id?: string; name?: string }): Job {
    const id = input.id?.trim();
    if (id) {
      if (!/^[a-f0-9]{10}$/.test(id)) throw new Error("Expected a 10-character job ID.");
      const job = readJob(this.#root, id);
      if (job === undefined) throw new Error("No job with that id.");
      return job;
    }
    const needle = input.name?.trim().toLowerCase();
    if (!needle) throw new Error("Use list to identify the requested job first.");
    let jobs = listJobs(this.#root).filter((job) => job.label.toLowerCase().includes(needle));
    if (action === "cancel") jobs = jobs.filter(active);
    if (!jobs.length) throw new Error("No matching job. Use list to check available jobs.");
    if (jobs.length > 1) {
      throw new Error(
        "Multiple matches; clarify which job the user means before acting:\n" +
          jobs.map(describe).join("\n"),
      );
    }
    return jobs[0]!;
  }

  #syncBusy() {
    const jobs = [...this.#queue, ...Array.from(this.#running.values(), run => run.job)];
    const live = jobs.sort((a, b) => a.created - b.created).map(view);
    this.#publish([...live, ...this.#recent], live.length + this.#notifying.size);
  }

  #schedule() {
    const open = this.#open();
    if (this.#closed) return;
    if (!open || open.closing) return this.#syncBusy();
    for (let i = 0; i < this.#queue.length;) {
      const job = this.#queue[i]!;
      if (!canLaunch(job, this.#running.values())) {
        i++;
        continue;
      }
      this.#queue.splice(i, 1);
      job.status = "running";
      job.started = Date.now();
      if(job.kind!=="plugin")try { this.metric?.({operation:"jobs.wait",outcome:"ok",ms:job.started-job.created,
        count:this.#queue.filter(j=>j.kind!=="plugin").length}); } catch { /* optional */ }
      writeJob(this.#root, job);
      const run = { job, cancel: () => {} };
      this.#running.set(job.id, run);
      void this.#launch(run, open);
    }
    this.#syncBusy();
  }

  async #launch(run: Run, open: OpenHarness) {
    const { job } = run;
    const control = withCancel(BACKGROUND_CONTEXT);
    run.cancel = control.cancel;
    const ctx = control.context;
    const check = () => {
      if (this.#closed || run.cancelled || open.closing || open !== this.#open()) throw new Error("Work stopped.");
    };
    try {
      await open.ready(ctx);
      check();
      const main = await open.durable.conversation(conversationId(job.conversation), ctx);
      if (!main) throw new Error("The conversation is not available.");
      if (job.kind === "plugin") {
        const callback = this.#private.get(job.id);
        if (!callback) throw new Error("Missing plugin callback.");
        check();
        await callback.work(ctx.abortSignal!);
        check();
        this.#finish(job, "done");
        return;
      }
      const location = await open.location(job.conversation, ctx);
      if (location?.machine !== job.machine || location?.folder !== job.cwd) {
        throw new Error("The conversation's working location changed while queued.");
      }
      const env = job.kind === "shell" && location ? await open.env(location, ctx) : undefined;
      const agent = await main.agent(ctx);
      check();
      let status: Terminal;
      if (job.kind === "tool") {
        requireTool(agent, job.tool!);
        status = await this.#launchTool(run, open, main, check);
      } else if (job.kind === "agent") {
        status = await this.#launchAgent(run, open, main, agent, check);
      } else {
        requireTool(agent, "bash");
        if (!env || localShell(env) !== (job.detached === true)) {
          throw new Error("Shell environment is unavailable or changed.");
        }
        if (job.detached) {
          this.#launchDetached(job);
          return;
        }
        const result = await env.exec(job.command!, {
          cwd: job.cwd,
          onOutput: text => this.#appendOutput(job.id, text),
        }, ctx);
        if (result.ok) job.exitCode = result.value.exitCode;
        else this.#appendOutput(job.id, "\n" + result.error.message);
        status = result.ok && job.exitCode === 0 ? "done" : "failed";
      }
      this.#finish(job, run.cancelled ? "cancelled" : status);
    } catch (error) {
      if (this.#closed) return;
      if (!run.cancelled && job.kind !== "plugin") this.#appendOutput(job.id, "\n" + String((error as Error)?.message ?? error));
      this.#finish(job, run.cancelled ? "cancelled" : "failed");
    } finally {
      control.cancel();
    }
  }

  #launchDetached(job: Job) {
    const dir = jobDir(this.#root, job.id);
    const child = spawn(process.execPath, ["-e", RUNNER_SOURCE, dir], { detached: true, stdio: "ignore" });
    child.once("error", error => {
      if (this.#closed || !this.#running.has(job.id)) return;
      this.#appendOutput(job.id, "\n" + error.message);
      this.#finish(job, "failed");
    });
    child.unref();
    job.runnerPid = child.pid;
    job.requestId ??= uuidv7();
    writeJob(this.#root, job);
    this.#watchDetached(job);
  }

  #watchDetached(job: Job) {
    const { id } = job;
    const dir = jobDir(this.#root, id);
    const run: Run = {
      job,
      detached: true,
      cancel: () => writeFileSync(join(dir, "cancel"), "", { mode: 0o600 }),
    };
    this.#running.set(id, run);
    const receipt = join(dir, "runner.json");
    // Count observed polls, not wall time: a sleeping laptop can suspend both
    // processes for hours and resume the worker before the runner.
    let unchanged = 0;
    let beat: number | undefined;
    const watch = () => {
      if (this.#closed || this.#running.get(id) !== run) return;
      // Probe before reading the receipt: a process that exited between the two
      // has already published its final result. Allow spawn to publish its PID.
      const dead = job.runnerPid !== undefined && !alive(job.runnerPid);
      const latest = readJob(this.#root, id);
      if (!latest) {
        this.#running.delete(id);
        this.#schedule();
        return;
      }
      // Runners started before the upgrade still write job.json themselves.
      if (latest.status !== "running" && latest.status !== "queued") {
        return this.#finish(job, latest.status, latest);
      }
      const state = readJson(receipt);
      if (state && Number.isSafeInteger(state.runnerPid) && state.runnerPid > 0 &&
          (job.runnerPid === undefined || state.runnerPid === job.runnerPid)) {
        job.runnerPid = state.runnerPid;
        if (["done", "failed", "cancelled"].includes(state.status) && Number.isSafeInteger(state.finished)) {
          return this.#finish(job, state.status, state);
        }
        if (Number.isSafeInteger(state.beat) && state.beat !== beat) {
          beat = state.beat;
          unchanged = 0;
        }
      }
      unchanged++;
      const stalled = job.requestId && unchanged > 120;
      if (dead || stalled || (!job.runnerPid && unchanged > 20)) {
        return this.#finish(job, "interrupted");
      }
      setTimeout(watch, 250);
    };
    setTimeout(watch, 100);
  }

  async #launchTool(run: Run, open: OpenHarness, main: Conversation, check: () => void): Promise<Terminal> {
    const { job } = run;
    const taskId = await main.commit(tx => {
      check();
      return tx.createTask(ToolJobTask, { tool: job.tool!, args: job.args! }, {
        ownership: { kind: "conversation" }, background: true, abandonOnRestart: true,
      });
    }, BACKGROUND_CONTEXT);
    run.cancel = () => { void open.durable.abortTask(taskId, BACKGROUND_CONTEXT).catch(() => {}); };
    if (this.#closed || run.cancelled) run.cancel();
    const settled = await open.durable.waitForTask(taskId, BACKGROUND_CONTEXT);
    check();
    const outcome = settled.state.outcome;
    if (outcome.status === "completed" && outcome.result) {
      const result = outcome.result as ToolJobResult;
      if (result.text) this.#appendOutput(job.id, result.text + "\n");
      return result.isError ? "failed" : "done";
    }
    if (outcome.status === "failed") throw new Error(outcome.error.message);
    return outcome.status === "aborted" ? "cancelled" : "interrupted";
  }

  async #launchAgent(run: Run, open: OpenHarness, main: Conversation, agent: Agent, check: () => void): Promise<Terminal> {
    const { job } = run;
    const wanted = new Set(job.tools);
    const tools = agentTools(agent).filter(tool => wanted.has(tool.name));
    const made = await main.commit(async tx => {
      check();
      const anchor = await tx.createTask(AgentAnchorTask, null, {
        ownership: { kind: "conversation" }, background: true, abandonOnRestart: true,
      });
      const child = await tx.createConversation({ ownership: { kind: "task", taskId: anchor } });
      await configure(tx, child.id, {
        model: job.model, thinkingLevel: job.thinking as Agent["thinkingLevel"], tools,
      });
      check();
      return { anchor, id: child.id };
    }, BACKGROUND_CONTEXT);
    let child: Conversation | undefined;
    run.cancel = () => {
      void open.durable.abortTask(made.anchor, BACKGROUND_CONTEXT).catch(() => {});
      void child?.abort(BACKGROUND_CONTEXT).catch(() => {});
    };
    try {
      check();
      child = await open.durable.conversation(made.id, BACKGROUND_CONTEXT);
      if (!child) throw new Error("Agent conversation unavailable.");
      check();
      const author: InputAuthor = { kind: "plugin", plugin: asyncWorkloads.name, name: "Async workload" };
      const submission = await child.submit({
        ...inputDraft(author, job.task!, []), whenBusy: "followUp", requestId: uuidv7(),
      }, BACKGROUND_CONTEXT);
      check(); // Cancellation may have reached an idle child just before admission.
      const settled = await submission.wait(BACKGROUND_CONTEXT);
      check();
      if (settled.type !== "input") throw new Error("Unexpected agent submission.");
      if (settled.status !== "done") throw new Error(`Agent did not finish (${settled.reason}).`);
      const answer = await child.commit(tx => tx.entry(settled.answer), BACKGROUND_CONTEXT);
      const message = answer?.model?.[0];
      const text = message?.role === "assistant"
        ? message.content.filter(part => part.type === "text").map(part => part.text).join("") : "";
      if (!text.trim()) throw new Error("The agent ended without a text answer.");
      this.#appendOutput(job.id, text + "\n");
      return "done";
    } catch (error) {
      run.cancel();
      throw error;
    }
  }

  #appendOutput(id: string, text: string) {
    if (this.#closed) return;
    const clean = plain(text);
    if (!clean) return;
    const run = this.#running.get(id);
    if (!run) return;
    run.output = ((run.output ?? "") + clean).slice(-OUTPUT_TAIL).replace(/^[\udc00-\udfff]/, "");
    const now = Date.now();
    if (now >= (run.flushAt ?? 0)) {
      writeOutput(this.#root, id, run.output);
      run.flushAt = now + 100;
    }
  }

  #finish(job: Job, status: Terminal, receipt?: Pick<Job, "exitCode" | "finished">) {
    const run = this.#running.get(job.id);
    if (this.#closed || !run) return;
    if (run.output !== undefined) writeOutput(this.#root, job.id, run.output);
    this.#running.delete(job.id);
    job.status = status;
    job.finished = receipt?.finished ?? Date.now();
    if (receipt && Number.isSafeInteger(receipt.exitCode)) job.exitCode = receipt.exitCode;
    job.requestId ??= uuidv7();
    this.#record(job);
    void this.#notify(job);
    this.#schedule();
  }

  async #notify(job: Job) {
    const open = this.#open();
    // Old history predates delivery receipts. Only recover explicit pending
    // notifications, not every job ever followed in the conversation.
    if (!open || open.closing || !pendingNotice(job, this.#notifying)) return;
    this.#notifying.add(job.id);
    this.#syncBusy();
    const author: InputAuthor = { kind: "plugin", plugin: asyncWorkloads.name, name: "Async Workloads" };
    const text = `Background job ${job.id} finished with status ${job.status}. ` +
      `Use async_workload with action "show" and id ${job.id} to read its latest output.`;
    try {
      await open.submit(job.conversation, { text, requestId: job.requestId, author }, BACKGROUND_CONTEXT);
      if (!this.#closed) writeJob(this.#root, { ...job, notified: true });
    } catch {
      // Retry with the same Durable request ID on resume, including after a lost acknowledgement.
    } finally {
      this.#notifying.delete(job.id);
      if (!this.#closed) this.#syncBusy();
    }
  }
}

function agentTools(agent: Agent) {
  // Keep nested tools available to code mode, but never offer main-only tools in a child.
  const all = new Set([...agent.tools, ...agent.callable]);
  return [...all].filter(tool => tool.name !== "async_workload" && (tool as { scope?: string }).scope !== "main");
}

const parameters = obj({
  action: oneOf("shell", "tool", "agent", "list", "show", "cancel"),
  command: opt(str({ min: 1, max: 65536 })),
  tool: opt(str({ min: 1, max: 200 })),
  args: opt(unknown()),
  task: opt(str({ min: 1, max: 65536 })),
  name: opt(str({ min: 1, max: 72 })),
  id: opt(str({ min: 1, max: 64 })),
  wake: opt(bool()),
});

function text(value: string) {
  return { output: [{ type: "text" as const, text: value }] };
}

const JobFeed = asyncWorkloads.registry<JobView[], JobView[]>("feed", { version: 1 });

export default defineFacet((host) => {
  host.serve(PluginJobs, { compose: table => table[0]?.value });
  host.serve(JobFeed, { compose: table => table[0]?.value ?? [] });
  host.serve(Jobs, (_params, _principal, _access, part) => {
    const feed = part.registry(JobFeed);
    const root = join(part.registry(WorkerRuntime).value.dir, "async-workloads");
    return {
      items: () => part.derive([feed], ([jobs]) => jobs),
      output: async (id) => {
        if (!feed.value.some(job => job.id === id)) throw invalid("args", "Job no longer available.");
        return tail(readOutput(root, id));
      },
    };
  }, { admit: admitBySessionAccess(Jobs) });
  contribute(host, asyncWorkloads.id("runner"), (self) => {
    const runtime = self.registry(WorkerRuntime);
    const harness = self.registry(SessionHarness);
    const busy = self.writable(0);
    self.contribute(WorkerBusy, busy);
    const jobs = self.writable<JobView[]>([]);
    self.contribute(JobFeed, jobs);
    const samples=collector();
    const own = new Workloads(join(runtime.value.dir, "async-workloads"), () => harness.value, (views, count) => {
      jobs.set(views);
      busy.set(count);
    },samples.sink);
    self.contribute(PluginJobs, { run: own.plugin });
    self.on(harness, () => own.resume());
    const tool = defineTool({
      name: "async_workload",
      direct: true,
      scope: "main",
      executionMode: "sequential",
      description:
        "Manage background workloads in this session: shell commands (requires bash), one non-interactive direct tool with exact " +
        "arguments, or a separate agent task on the current model and tools. Give each a short descriptive name; " +
        "wake: true asks the conversation to summarize on completion. show with wake changes following. list, show (output tail) and " +
        "cancel take an id or unique name. Plugin jobs expose status only. Tool and agent jobs live in the session's Durable harness; local Node shell jobs keep " +
        "running in a detached runner if Pi Roam closes. Only start background work when the user asks for it; use " +
        "wake: true when they ask to be told on completion, and do not poll.",
      parameters,
      async execute(args, api, context: Context) {
        if (args.action === "list") return text(own.list(args.name));
        if (args.action === "show") return text(own.show(args));
        if (args.action === "cancel") return text(own.cancel(args));
        const open = harness.value;
        if (open === undefined) throw invalid("args", "The session harness is not open.");
        const conversation = conversationKey(api.conversationId);
        const location = await open.location(conversation, context);
        if (args.action === "shell") {
          const command = args.command?.trim();
          if (!command) throw invalid("args", "shell needs a command.");
          if (location === undefined) throw invalid("args", "This conversation has no working folder.");
          if (Buffer.byteLength(command) > 65536) throw invalid("args", "Command exceeds 64 KiB.");
          const env = await open.env(location, context);
          requireTool(await api.agent(context), "bash");
          if (!env) throw invalid("args", "No execution environment is available at this location.");
          return text(
            describe(
              own.enqueue({
                kind: "shell",
                command,
                detached: localShell(env),
                name: args.name,
                wake: args.wake,
                conversation,
                location,
              }),
            ),
          );
        }
        if (args.action === "tool") {
          const tool = args.tool?.trim();
          if (!tool) throw invalid("args", "tool needs the name of an active direct tool.");
          requireTool(await api.agent(context), tool);
          const toolArgs = args.args === undefined ? {} : args.args;
          if (typeof toolArgs !== "object" || toolArgs === null || Array.isArray(toolArgs)) {
            throw invalid("args", "args must be a JSON object.");
          }
          if (Buffer.byteLength(JSON.stringify(toolArgs)) > 65536) {
            throw invalid("args", "Tool arguments exceed 64 KiB.");
          }
          return text(
            describe(
              own.enqueue({
                kind: "tool",
                tool,
                args: toolArgs as Record<string, unknown>,
                name: args.name,
                wake: args.wake,
                conversation,
                ...(location === undefined ? {} : { location }),
              }),
            ),
          );
        }
        const task = args.task?.trim();
        if (!task) throw invalid("args", "agent needs a task.");
        if (Buffer.byteLength(task) > 65536) throw invalid("args", "Task exceeds 64 KiB.");
        const agent = await api.agent(context);
        if (agent.model === undefined) {
          throw invalid("args", "agent workloads need a selected model.");
        }
        const tools = agentTools(agent).map(tool => tool.name);
        return text(
          describe(
            own.enqueue({
              kind: "agent",
              task,
              model: { provider: agent.model.provider, modelId: agent.model.modelId },
              thinking: agent.thinkingLevel,
              tools,
              name: args.name,
              wake: args.wake,
              conversation,
              ...(location === undefined ? {} : { location }),
            }),
          ),
        );
      },
    });
    runtime.value.atEnd(async () => own.close());
    self.onLive(async (ctx) => {
      void until(harness, (value) => value !== undefined, ctx).then(() => own.resume()).catch(() => {});
      try {
        await new Promise<void>((resolve) => {
          if (ctx.abortSignal?.aborted) return resolve();
          ctx.abortSignal?.addEventListener("abort", () => resolve(), { once: true });
        });
      } finally {
        own.close();
      }
    });
    self.contribute(HarnessPlugins, [
      defineExtension({
        ...{[sampleKey]:samples.read},name: asyncWorkloads.id("tools"),
        tools: [tool],
        tasks: [ToolJobTask, AgentAnchorTask],
      }),
    ]);
  });
});
