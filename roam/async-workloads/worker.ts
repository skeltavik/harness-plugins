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
  uuidv7,
  withCancel,
} from "@earendil-works/pi-roam/v1";
import {
  conversationKey,
  type ConversationKey,
  type InputAuthor,
  type Location,
  type LocationInput,
} from "@earendil-works/pi-roam/v1/harness";
import {
  defineExtension,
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

type Status = "queued" | "running" | "done" | "failed" | "cancelled" | "interrupted";

type Job = {
  id: string;
  kind: "shell";
  label: string;
  command: string;
  machine: string;
  cwd: string;
  conversation: ConversationKey;
  wake: boolean;
  created: number;
  started?: number;
  finished?: number;
  status: Status;
  exitCode?: number;
};

const OUTPUT_TAIL = 65536;
const SHOW_TAIL = 24000;
const MAX_JOBS = 16;
const MAX_PER_FOLDER = 2;
const KEEP_FINISHED = 50;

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
  readonly #running = new Map<string, { cancel: () => void; cwd: string }>();
  readonly #cancelling = new Set<string>();
  #closed = false;

  constructor(root: string, open: () => OpenHarness | undefined, busy: (count: number) => void) {
    this.#root = root;
    this.#open = open;
    this.#busy = busy;
    mkdirSync(root, { recursive: true, mode: 0o700 });
    for (const job of listJobs(root)) {
      if (!active(job)) continue;
      job.status = "interrupted";
      job.finished = Date.now();
      writeJob(root, job);
    }
  }

  list(name?: string): string {
    const needle = name?.trim().toLowerCase();
    const jobs = listJobs(this.#root).filter((job) => !needle || job.label.toLowerCase().includes(needle));
    if (!jobs.length) return "No matching background jobs.";
    return jobs.map((job) => describe(job) + (job.wake && active(job) ? " [following]" : "")).join("\n");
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
    command: string;
    name?: string;
    wake?: boolean;
    conversation: ConversationKey;
    location: Location;
  }): Job {
    if (this.#closed) throw new Error("Async workloads are closing.");
    const history = listJobs(this.#root);
    if (history.filter(active).length >= MAX_JOBS) throw new Error("Queue full (16 jobs).");
    const inactive = history.filter((job) => !active(job));
    for (const old of inactive.slice(KEEP_FINISHED - 1)) {
      rmSync(jobDir(this.#root, old.id), { recursive: true, force: true });
    }
    const id = randomBytes(5).toString("hex");
    const job: Job = {
      id,
      kind: "shell",
      label: cleanLabel(input.name?.trim() || input.command) || "shell",
      command: input.command,
      machine: input.location.machine,
      cwd: input.location.folder,
      conversation: input.conversation,
      wake: input.wake === true,
      created: Date.now(),
      status: "queued",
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
      job.status = "interrupted";
      job.finished = Date.now();
      writeJob(this.#root, job);
    }
    this.#queue.length = 0;
    for (const id of this.#running.keys()) {
      const job = readJob(this.#root, id);
      if (job !== undefined && active(job)) {
        job.status = "interrupted";
        job.finished = Date.now();
        writeJob(this.#root, job);
      }
      this.#running.get(id)?.cancel();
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

  #runningIn(cwd: string) {
    let count = 0;
    for (const run of this.#running.values()) if (run.cwd === cwd) count++;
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
      if (this.#runningIn(job.cwd) >= MAX_PER_FOLDER) {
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
    const control = withCancel(BACKGROUND_CONTEXT);
    this.#running.set(job.id, { cancel: control.cancel, cwd: job.cwd });
    this.#syncBusy();
    let env: ExecutionEnv | undefined;
    try {
      const open = this.#open();
      env = open === undefined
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
        job.command,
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
    job.finished = Date.now();
    writeJob(this.#root, job);
    this.#running.delete(job.id);
    this.#cancelling.delete(job.id);
    this.#syncBusy();
    if (!this.#closed) this.#schedule();
    if (!this.#closed && job.wake) await this.#notify(job);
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
    } catch {
      // The worker or conversation may be gone; the job's files remain readable by list/show.
    }
  }
}

const parameters = obj({
  action: oneOf("shell", "list", "show", "cancel"),
  command: opt(str({ min: 1, max: 65536 })),
  name: opt(str({ min: 1, max: 72 })),
  id: opt(str({ min: 1, max: 64 })),
  wake: opt(bool()),
});

function text(value: string) {
  return { output: [{ type: "text" as const, text: value }] };
}

export default defineFacet((host) => {
  contribute(host, asyncWorkloads.id("jobs"), (self) => {
    const runtime = self.registry(WorkerRuntime);
    const harness = self.registry(SessionHarness);
    const busy = self.writable(0);
    self.contribute(WorkerBusy, busy);
    const own = new Workloads(jobRoot(runtime.value.dir), () => harness.value, (count) => busy.set(count));
    const tool = defineTool({
      name: "async_workload",
      direct: true,
      scope: "main",
      executionMode: "sequential",
      description:
        "Manage background shell workloads in this session's worker. Start a shell command with a short descriptive name " +
        "and optional wake: true to report back when it finishes; list, show (latest output tail) or cancel by id or " +
        "unique name. Jobs stop when the session's worker ends. Only start background work when the user asks for it; " +
        "use wake: true when they ask to be told on completion, and do not poll.",
      parameters,
      async execute(args, api: { conversationId: ConversationId }, context: Context) {
        if (args.action === "list") return text(own.list(args.name));
        if (args.action === "show") return text(own.show(args));
        if (args.action === "cancel") return text(own.cancel(args));
        const command = args.command?.trim();
        if (!command) throw invalid("args", "shell needs a command.");
        const open = harness.value;
        if (open === undefined) throw invalid("args", "The session harness is not open.");
        const conversation = conversationKey(api.conversationId);
        const location = await open.location(conversation, context);
        if (location === undefined) throw invalid("args", "This conversation has no working folder.");
        const job = own.enqueue({
          command,
          name: args.name,
          wake: args.wake,
          conversation,
          location,
        });
        return text(describe(job));
      },
    });
    runtime.value.atEnd(async () => own.close());
    self.onLive(async (ctx) => {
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
        name: asyncWorkloads.id("tools"),
        tools: [tool],
      }),
    ]);
  });
});
