import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
  type LocationInput,
} from "@earendil-works/pi-roam/v1/harness";
import {
  admitBySessionAccess,
  NodeExecutionEnv,
  defineExtension,
  type Agent,
  type ConversationId,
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
import { Jobs } from "./contract.ts";

type Status = "queued" | "running" | "done" | "failed" | "cancelled" | "interrupted";
type JobKind = "shell" | "tool" | "agent";

type Job = {
  id: string;
  kind: JobKind;
  label: string;
  conversation: ConversationKey;
  wake: boolean;
  created: number;
  started?: number;
  finished?: number;
  status: Status;
  command?: string;
  machine?: string;
  cwd?: string;
  tool?: string;
  args?: Record<string, unknown>;
  task?: string;
  model?: { provider: string; modelId: string };
  thinking?: string;
  tools?: string[];
  exitCode?: number;
  detached?: boolean;
  runnerPid?: number;
  notified?: boolean;
};

const OUTPUT_TAIL = 65536;
const SHOW_TAIL = 24000;
const MAX_JOBS = 16;
const MAX_PER_FOLDER = 2;
const KEEP_FINISHED = 50;

// Detached shell supervisor: no daemon; one Node child per running shell job writes its own status and output, so
// it keeps running when the Pi Roam app exits. It reads and updates job.json atomically and watches the cancel file.
export const RUNNER_SOURCE = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const dir = process.argv[1];
const file = (name) => path.join(dir, name);
const plain = (value) => String(value).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "");
let job = JSON.parse(fs.readFileSync(file("job.json"), "utf8"));
function save(change) {
  job = { ...job, ...change };
  const next = file("job.json.next");
  fs.writeFileSync(next, JSON.stringify(job), { mode: 0o600 });
  fs.renameSync(next, file("job.json"));
}
save({ status: "running", started: Date.now(), runnerPid: process.pid });
let output = "";
function append(chunk) {
  const text = plain(chunk);
  if (!text) return;
  output = (output + text).slice(-65536);
  fs.writeFileSync(file("output"), output, { mode: 0o600 });
}
if (fs.existsSync(file("cancel"))) {
  save({ status: "cancelled", finished: Date.now() });
  fs.rmSync(file("cancel"), { force: true });
  process.exit(0);
}
const ownGroup = process.platform !== "win32";
const child = cp.spawn("/bin/sh", ["-c", String(job.command || "")], {
  cwd: job.cwd || process.cwd(),
  // The runner owns this new process group; cancellation must reach shell
  // descendants that still hold the output pipes, not just the shell.
  detached: ownGroup,
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.on("data", append);
child.stderr.on("data", append);
let cancelling = false;
let done = false;
let killTimer;
function signalChild(signal) {
  // Never signal a PID loaded from disk. Only this runner's own child/group.
  try {
    if (ownGroup && child.pid !== undefined) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {}
}
function cancel() {
  if (cancelling || done) return;
  cancelling = true;
  signalChild("SIGTERM");
  killTimer = setTimeout(() => signalChild("SIGKILL"), 5000);
  killTimer.unref?.();
}
const cancelTimer = setInterval(() => {
  if (fs.existsSync(file("cancel"))) cancel();
}, 200);
cancelTimer.unref?.();
child.on("error", (error) => {
  if (done) return;
  done = true;
  clearInterval(cancelTimer);
  append("\n" + (error && error.message ? error.message : String(error)));
  save({ status: "failed", finished: Date.now() });
  process.exit(0);
});
child.on("close", (code) => {
  if (done) return;
  done = true;
  clearInterval(cancelTimer);
  if (killTimer) clearTimeout(killTimer);
  fs.rmSync(file("cancel"), { force: true });
  save({
    status: cancelling ? "cancelled" : code === 0 ? "done" : "failed",
    finished: Date.now(),
    ...(typeof code === "number" ? { exitCode: code } : {}),
  });
  process.exit(0);
});
`;


function jobRoot(dir: string) {
  return join(dir, "async-workloads");
}
function jobDir(root: string, id: string) {
  if (!/^[a-f0-9]{10}$/.test(id)) throw new Error("Expected a 10-character job ID.");
  return join(root, id);
}
function active(job: Pick<Job, "status">) {
  return job.status === "queued" || job.status === "running";
}
function plain(value: string) {
  return value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "");
}
function cleanLabel(value: string) {
  return plain(value).replace(/\s+/g, " ").trim().slice(0, 72);
}
function readJob(root: string, id: string): Job | undefined {
  if (!/^[a-f0-9]{10}$/.test(id)) return undefined;
  try {
    return JSON.parse(readFileSync(join(jobDir(root, id), "job.json"), "utf8")) as Job;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}
function writeJob(root: string, job: Job) {
  const dir = jobDir(root, job.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const next = join(dir, "job.next");
  writeFileSync(next, JSON.stringify(job), { mode: 0o600 });
  renameSync(next, join(dir, "job.json"));
}
function listJobs(root: string): Job[] {
  if (!existsSync(root)) return [];
  const jobs: Job[] = [];
  for (const id of readdirSync(root)) {
    if (!/^[a-f0-9]{10}$/.test(id)) continue;
    try {
      const job = readJob(root, id);
      if (job !== undefined) jobs.push(job);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return jobs.sort((a, b) => b.created - a.created);
}
function outputPath(root: string, id: string) {
  return join(jobDir(root, id), "output");
}
function readOutput(root: string, id: string) {
  const path = outputPath(root, id);
  return existsSync(path) ? plain(readFileSync(path, "utf8")) : "";
}
function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
function describe(job: Job) {
  const start = job.started ?? job.created;
  const end = job.finished ?? Date.now();
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  return `${job.id}  ${job.status.padEnd(11)} ${job.kind}  ${seconds}s  ${job.label}`;
}

class Workloads {
  readonly #root: string;
  readonly #open: () => OpenHarness | undefined;
  readonly #busy: (count: number) => void;
  readonly #queue: string[] = [];
  readonly #running = new Map<string, { cancel: () => void; folder: string; detached?: boolean }>();
  readonly #cancelling = new Set<string>();
  #closed = false;

  constructor(root: string, open: () => OpenHarness | undefined, busy: (count: number) => void) {
    this.#root = root;
    this.#open = open;
    this.#busy = busy;
    mkdirSync(root, { recursive: true, mode: 0o700 });
    for (const job of listJobs(root)) {
      if (!active(job)) continue;
      if (job.kind === "shell" && job.detached) {
        if (job.status === "running" && job.runnerPid !== undefined && alive(job.runnerPid)) {
          this.#running.set(job.id, {
            cancel: () => this.#cancelDetached(job.id),
            folder: job.cwd ?? "",
            detached: true,
          });
          void this.#watchDetached(job.id);
          continue;
        }
        if (job.status === "queued") {
          this.#queue.push(job.id);
          continue;
        }
      }
      job.status = "interrupted";
      job.finished = Date.now();
      writeJob(root, job);
    }
    this.#syncBusy();
    if (this.#queue.length) queueMicrotask(() => this.#schedule());
  }

  resume() {
    this.#schedule();
    void this.#notifyFinished();
  }

  list(name?: string): string {
    const needle = name?.trim().toLowerCase();
    const jobs = listJobs(this.#root).filter((job) => !needle || job.label.toLowerCase().includes(needle));
    if (!jobs.length) return "No matching background jobs.";
    return jobs.map((job) => describe(job) + (job.wake && active(job) ? " [following]" : "")).join("\n");
  }

  views() {
    return listJobs(this.#root).map((job) => ({
      id: job.id,
      kind: job.kind,
      status: job.status,
      label: job.label,
      wake: job.wake,
      created: job.created,
      ...(job.started === undefined ? {} : { started: job.started }),
      ...(job.finished === undefined ? {} : { finished: job.finished }),
      ...(job.exitCode === undefined ? {} : { exitCode: job.exitCode }),
    }));
  }

  show(input: { id?: string; name?: string; wake?: boolean }): string {
    const job = this.#resolve("show", input);
    if (input.wake !== undefined && active(job)) {
      job.wake = input.wake === true;
      writeJob(this.#root, job);
    }
    const text = readOutput(this.#root, job.id);
    return (
      describe(job) +
      (job.wake ? " [following]" : "") +
      "\n" +
      (text.length > SHOW_TAIL ? "[tail]\n" + text.slice(-SHOW_TAIL) : text)
    );
  }

  enqueue(input: {
    name?: string;
    wake?: boolean;
    conversation: ConversationKey;
    location?: Location;
  } & (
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
    if (history.filter(active).length >= MAX_JOBS) throw new Error("Queue full (16 jobs).");
    const inactive = history.filter((job) => !active(job));
    for (const old of inactive.slice(KEEP_FINISHED - 1)) {
      rmSync(jobDir(this.#root, old.id), { recursive: true, force: true });
    }
    const id = randomBytes(5).toString("hex");
    const fallback =
      input.kind === "shell" ? input.command : input.kind === "tool" ? input.tool : input.task;
    const base = {
      id,
      kind: input.kind,
      label: cleanLabel(input.name?.trim() || fallback) || input.kind,
      conversation: input.conversation,
      wake: input.wake === true,
      created: Date.now(),
      status: "queued" as const,
      ...(input.kind === "shell" ? { detached: input.detached === true } : {}),
      ...(input.location === undefined
        ? {}
        : { machine: input.location.machine, cwd: input.location.folder }),
    };
    const job: Job =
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
    writeFileSync(outputPath(this.#root, id), "", { mode: 0o600 });
    writeJob(this.#root, job);
    this.#queue.push(id);
    this.#syncBusy();
    this.#schedule();
    return job;
  }

  cancel(input: { id?: string; name?: string }): string {
    const job = this.#resolve("cancel", input);
    if (job.status === "queued") {
      const at = this.#queue.indexOf(job.id);
      if (at >= 0) this.#queue.splice(at, 1);
      job.status = "cancelled";
      job.finished = Date.now();
      writeJob(this.#root, job);
      this.#syncBusy();
      return `Cancelled: ${job.id}`;
    }
    const running = this.#running.get(job.id);
    if (running !== undefined) {
      this.#cancelling.add(job.id);
      running.cancel();
      return `Cancellation requested: ${job.id}`;
    }
    return `${job.id} is already ${job.status}.`;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const id of this.#queue) {
      const job = readJob(this.#root, id);
      if (job === undefined || !active(job)) continue;
      if (job.kind === "shell" && job.detached) continue;
      job.status = "interrupted";
      job.finished = Date.now();
      writeJob(this.#root, job);
    }
    this.#queue.length = 0;
    for (const id of this.#running.keys()) {
      const job = readJob(this.#root, id);
      const detached = job?.kind === "shell" && job.detached === true;
      if (!detached && job !== undefined && active(job)) {
        job.status = "interrupted";
        job.finished = Date.now();
        writeJob(this.#root, job);
      }
      if (!detached) this.#running.get(id)?.cancel();
    }
    this.#running.clear();
    this.#cancelling.clear();
    this.#syncBusy();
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
    this.#busy(this.#queue.length + this.#running.size);
  }

  #runningIn(folder: string) {
    let count = 0;
    for (const run of this.#running.values()) if (run.folder === folder) count++;
    return count;
  }

  #schedule() {
    if (this.#closed) return;
    for (let i = 0; i < this.#queue.length; ) {
      const id = this.#queue[i]!;
      const job = readJob(this.#root, id);
      if (job === undefined || job.status !== "queued") {
        this.#queue.splice(i, 1);
        continue;
      }
      if (this.#runningIn(job.cwd ?? "") >= MAX_PER_FOLDER) {
        i++;
        continue;
      }
      if ((job.kind !== "shell" || !job.detached) && this.#open() === undefined) {
        i++;
        continue;
      }
      this.#queue.splice(i, 1);
      void this.#launch(job);
    }
    this.#syncBusy();
  }

  async #launch(job: Job) {
    job.status = "running";
    job.started = Date.now();
    writeJob(this.#root, job);
    if (job.kind === "tool") return this.#launchTool(job);
    if (job.kind === "agent") return this.#launchAgent(job);
    if (job.detached) return this.#launchDetached(job);
    const control = withCancel(BACKGROUND_CONTEXT);
    this.#running.set(job.id, { cancel: control.cancel, folder: job.cwd ?? "" });
    this.#syncBusy();
    let env: ExecutionEnv | undefined;
    try {
      const open = this.#open();
      env = open === undefined || job.machine === undefined || job.cwd === undefined
        ? undefined
        : await open.env({ machine: job.machine, folder: job.cwd } as LocationInput, control.context);
      if (env === undefined) {
        this.#appendOutput(job.id, "\nNo execution environment is available at this working folder.");
        await this.#finish(job, "failed");
        return;
      }
      if (control.context.abortSignal?.aborted) {
        await this.#finish(job, this.#cancelling.has(job.id) ? "cancelled" : "interrupted");
        return;
      }
      const result = await env.exec(
        job.command ?? "",
        {
          cwd: job.cwd,
          onOutput: (text) => this.#appendOutput(job.id, text),
        },
        control.context,
      );
      if (this.#closed) return;
      const cancelled = this.#cancelling.has(job.id) || control.context.abortSignal?.aborted === true;
      if (result.ok) {
        job.exitCode = result.value.exitCode;
        await this.#finish(
          job,
          cancelled ? "cancelled" : result.value.exitCode === 0 ? "done" : "failed",
        );
      } else {
        this.#appendOutput(job.id, "\n" + plain(String(result.error.message ?? result.error)));
        await this.#finish(job, cancelled ? "cancelled" : "failed");
      }
    } catch (error) {
      if (this.#closed) return;
      this.#appendOutput(job.id, "\n" + plain(String((error as Error)?.message ?? error)));
      await this.#finish(job, this.#cancelling.has(job.id) ? "cancelled" : "failed");
    }
  }

  #cancelDetached(id: string) {
    try {
      writeFileSync(join(jobDir(this.#root, id), "cancel"), "", { mode: 0o600 });
    } catch {
      // The runner ended and removed its directory between reads.
    }
  }

  async #launchDetached(job: Job) {
    const folder = job.cwd ?? "";
    const run = {
      cancel: () => this.#cancelDetached(job.id),
      folder,
      detached: true,
    };
    this.#running.set(job.id, run);
    this.#syncBusy();
    if (this.#cancelling.has(job.id)) run.cancel();
    const dir = jobDir(this.#root, job.id);
    try {
      const child = spawn(process.execPath, ["-e", RUNNER_SOURCE, dir], {
        detached: true,
        stdio: "ignore",
      });
      child.on("error", (error) => {
        if (this.#closed) return;
        job.status = "failed";
        job.finished = Date.now();
        writeJob(this.#root, job);
        this.#appendOutput(job.id, "\n" + plain(String(error.message ?? error)));
        void this.#finish(job, "failed");
      });
      child.unref();
    } catch (error) {
      if (this.#closed) return;
      this.#appendOutput(job.id, "\n" + plain(String((error as Error)?.message ?? error)));
      await this.#finish(job, "failed");
      return;
    }
    void this.#watchDetached(job.id);
  }

  async #watchDetached(id: string) {
    while (!this.#closed) {
      await new Promise((resolve) => setTimeout(resolve, 150));
      if (this.#closed) return;
      const latest = readJob(this.#root, id);
      if (latest === undefined) return;
      if (active(latest)) continue;
      this.#running.delete(id);
      await this.#finish(latest, latest.status);
      return;
    }
  }

  async #launchTool(job: Job) {
    const open = this.#open();
    const run = { cancel: () => {}, folder: job.cwd ?? "" };
    this.#running.set(job.id, run);
    this.#syncBusy();
    try {
      if (open === undefined) throw new Error("The session harness is not open.");
      const conversation = await open.durable.conversation(
        conversationId(job.conversation),
        BACKGROUND_CONTEXT,
      );
      if (conversation === undefined) throw new Error("The conversation is not available.");
      const taskId = await conversation.commit(
        (tx) =>
          tx.createTask(
            ToolJobTask,
            { tool: job.tool ?? "", args: job.args ?? {} },
            {
              ownership: { kind: "conversation" },
              background: true,
              abandonOnRestart: true,
            },
          ),
        BACKGROUND_CONTEXT,
      );
      run.cancel = () => {
        void open.durable.abortTask(taskId, BACKGROUND_CONTEXT).catch(() => {});
      };
      if (this.#cancelling.has(job.id)) run.cancel();
      const settled = await open.durable.waitForTask(taskId, BACKGROUND_CONTEXT);
      if (this.#closed) return;
      const outcome = settled.state.outcome;
      const cancelling = this.#cancelling.has(job.id);
      if (outcome.status === "completed" && outcome.result) {
        const result = outcome.result as ToolJobResult;
        if (result.text) this.#appendOutput(job.id, result.text + "\n");
        await this.#finish(job, cancelling ? "cancelled" : result.isError ? "failed" : "done");
      } else if (outcome.status === "failed") {
        this.#appendOutput(job.id, "\n" + plain(outcome.error.message));
        await this.#finish(job, cancelling ? "cancelled" : "failed");
      } else {
        await this.#finish(
          job,
          cancelling || outcome.status === "aborted" ? "cancelled" : "interrupted",
        );
      }
    } catch (error) {
      if (this.#closed) return;
      this.#appendOutput(job.id, "\n" + plain(String((error as Error)?.message ?? error)));
      await this.#finish(job, this.#cancelling.has(job.id) ? "cancelled" : "failed");
    }
  }

  async #launchAgent(job: Job) {
    const open = this.#open();
    const run = { cancel: () => {}, folder: job.cwd ?? "" };
    this.#running.set(job.id, run);
    this.#syncBusy();
    let child: Awaited<ReturnType<OpenHarness["durable"]["createConversation"]>> | undefined;
    try {
      if (open === undefined) throw new Error("The session harness is not open.");
      const main = await open.durable.conversation(
        conversationId(job.conversation),
        BACKGROUND_CONTEXT,
      );
      if (main === undefined) throw new Error("The conversation is not available.");
      const anchorId = await main.commit(
        (tx) =>
          tx.createTask(AgentAnchorTask, null, {
            ownership: { kind: "conversation" },
            background: true,
            abandonOnRestart: true,
          }),
        BACKGROUND_CONTEXT,
      );
      run.cancel = () => {
        void (async () => {
          try {
            await open.durable.abortTask(anchorId, BACKGROUND_CONTEXT);
          } catch {
            // Already terminal.
          }
          try {
            if (child !== undefined) await child.abort(BACKGROUND_CONTEXT);
          } catch {
            // Already idle.
          }
        })();
      };
      if (this.#cancelling.has(job.id)) run.cancel();
      const mainAgent = await main.agent(BACKGROUND_CONTEXT);
      const wanted = new Set(job.tools ?? []);
      const tools = mainAgent.tools.filter(
        (tool) => tool.name !== "async_workload" && wanted.has(tool.name),
      );
      child = await open.durable.createConversation(
        {
          ownership: { kind: "task", taskId: anchorId },
          agent: {
            ...(job.model === undefined ? {} : { model: job.model }),
            thinkingLevel: (job.thinking ?? "off") as Agent["thinkingLevel"],
            tools,
            ...(job.cwd === undefined ? {} : { cwd: job.cwd }),
          },
        },
        BACKGROUND_CONTEXT,
      );
      const author: InputAuthor = {
        kind: "plugin",
        plugin: asyncWorkloads.name,
        name: "Async workload",
      };
      const submission = await child.submit(
        {
          ...inputDraft(author, job.task ?? "", []),
          whenBusy: "followUp",
          requestId: uuidv7(),
        } as Parameters<typeof child.submit>[0],
        BACKGROUND_CONTEXT,
      );
      const settled = await submission.wait(BACKGROUND_CONTEXT);
      if (this.#closed) return;
      const cancelling = this.#cancelling.has(job.id);
      if (cancelling) {
        await this.#finish(job, "cancelled");
        return;
      }
      if (settled.status === "done") {
        let text = "";
        const page = await child.entries(
          { order: "descending" },
          30,
          undefined,
          BACKGROUND_CONTEXT,
        );
        scan: for (const entry of page.items) {
          for (const message of entry.model ?? []) {
            if (message.role !== "assistant" || !Array.isArray(message.content)) continue;
            const parts = message.content
              .filter((part) => part.type === "text")
              .map((part) => String((part as { text?: string }).text ?? ""));
            const joined = parts.join("");
            if (joined.trim()) {
              text = joined;
              break scan;
            }
          }
        }
        this.#appendOutput(job.id, (text || "The agent ended without a text answer.") + "\n");
        await this.#finish(job, "done");
      } else {
        const reason = (settled as { reason?: string }).reason;
        this.#appendOutput(
          job.id,
          `The agent workload did not finish${reason ? ` (${plain(reason)})` : ""}.\n`,
        );
        await this.#finish(job, "failed");
      }
    } catch (error) {
      if (this.#closed) return;
      this.#appendOutput(job.id, "\n" + plain(String((error as Error)?.message ?? error)));
      await this.#finish(job, this.#cancelling.has(job.id) ? "cancelled" : "failed");
    }
  }

  #appendOutput(id: string, text: string) {
    const clean = plain(text);
    if (!clean) return;
    const path = outputPath(this.#root, id);
    const previous = existsSync(path) ? readFileSync(path, "utf8") : "";
    const next = previous + clean;
    writeFileSync(path, next.length > OUTPUT_TAIL ? next.slice(-OUTPUT_TAIL) : next, { mode: 0o600 });
  }

  async #finish(job: Job, status: Status) {
    job.status = status;
    job.finished ??= Date.now();
    writeJob(this.#root, job);
    this.#running.delete(job.id);
    this.#cancelling.delete(job.id);
    this.#syncBusy();
    if (!this.#closed) this.#schedule();
    if (!this.#closed && job.wake && job.notified !== true) await this.#notify(job);
  }

  async #notifyFinished() {
    for (const job of listJobs(this.#root)) {
      if (this.#closed) return;
      if (active(job) || !job.wake || job.notified === true) continue;
      await this.#notify(job);
    }
  }

  async #notify(job: Job) {
    const open = this.#open();
    if (open === undefined) return;
    const author: InputAuthor = {
      kind: "plugin",
      plugin: asyncWorkloads.name,
      name: "Async Workloads",
    };
    const text =
      `Background job ${job.id} finished with status ${job.status}. ` +
      `Use async_workload with action "show" and id ${job.id} to read its latest output.`;
    try {
      await open.submit(
        job.conversation,
        { text, requestId: uuidv7(), author },
        BACKGROUND_CONTEXT,
      );
      const latest = readJob(this.#root, job.id) ?? job;
      latest.notified = true;
      writeJob(this.#root, latest);
    } catch {
      // The worker or conversation may be gone; the job's files remain readable by list/show.
    }
  }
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

export default defineFacet((host) => {
  let shared: Workloads | undefined;
  host.serve(
    Jobs,
    () => ({
      list: async () => shared?.views() ?? [],
    }),
    { admit: admitBySessionAccess(Jobs) },
  );
  contribute(host, asyncWorkloads.id("runner"), (self) => {
    const runtime = self.registry(WorkerRuntime);
    const harness = self.registry(SessionHarness);
    const busy = self.writable(0);
    self.contribute(WorkerBusy, busy);
    const own = new Workloads(jobRoot(runtime.value.dir), () => harness.value, (count) => busy.set(count));
    shared = own;
    self.on(harness, () => own.resume());
    const tool = defineTool({
      name: "async_workload",
      direct: true,
      scope: "main",
      executionMode: "sequential",
      description:
        "Manage background workloads in this session's worker: shell commands, one active direct tool with exact " +
        "arguments, or a separate agent task on the current model and tools. Give each a short descriptive name; " +
        "wake: true asks the conversation to continue and summarize on completion. list, show (output tail) and " +
        "cancel take an id or unique name. Tool and agent jobs live in the session's Durable harness; shell jobs keep " +
        "running in a detached runner if Pi Roam closes. Only start background work when the user asks for it; use " +
        "wake: true when they ask to be told on completion, and do not poll.",
      parameters,
      async execute(args, api, context: Context) {
        own.resume();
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
          const env = await open.env(location, context);
          return text(
            describe(
              own.enqueue({
                kind: "shell",
                command,
                detached: env instanceof NodeExecutionEnv,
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
          const toolArgs = args.args ?? {};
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
        const agent = await api.agent(context);
        if (agent.model === undefined) {
          throw invalid("args", "agent workloads need a selected model.");
        }
        const tools = agent.tools
          .filter((tool) => tool.name !== "async_workload")
          .map((tool) => tool.name);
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
        if (shared === own) shared = undefined;
      }
    });
    self.contribute(HarnessPlugins, [
      defineExtension({
        name: asyncWorkloads.id("tools"),
        tools: [tool],
        tasks: [ToolJobTask, AgentAnchorTask],
      }),
    ]);
  });
});
