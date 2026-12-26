import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";

export type Status = "queued" | "running" | "done" | "failed" | "cancelled" | "interrupted";
type JobKind = "shell" | "tool" | "agent" | "plugin";

export type Job = {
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
  requestId?: string;
};

export function jobDir(root: string, id: string) {
  if (!/^[a-f0-9]{10}$/.test(id)) throw new Error("Expected a 10-character job ID.");
  return join(root, id);
}
export function active(job: Job) {
  return job.status === "queued" || job.status === "running";
}
export function plain(value: string) {
  return value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "");
}
export function cleanLabel(value: string) {
  return plain(value).replace(/\s+/g, " ").trim().slice(0, 72);
}

export function readJson(path: string) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

// A torn or foreign record must neither poison history nor be mistaken for executable work.
export function readJob(root: string, id: string): Job | undefined {
  if (!/^[a-f0-9]{10}$/.test(id)) return undefined;
  const job = readJson(join(jobDir(root, id), "job.json")) as Job | undefined;
  if (!job || job.id !== id || !["shell", "tool", "agent", "plugin"].includes(job.kind) ||
      !["queued", "running", "done", "failed", "cancelled", "interrupted"].includes(job.status) ||
      typeof job.conversation !== "string" || !/^[1-9]\d{0,19}$/.test(job.conversation) ||
      typeof job.label !== "string" || typeof job.wake !== "boolean" ||
      !Number.isSafeInteger(job.created) || (job.requestId !== undefined && typeof job.requestId !== "string") ||
      (job.finished !== undefined && !Number.isSafeInteger(job.finished)) ||
      (job.started !== undefined && !Number.isSafeInteger(job.started)) ||
      (job.runnerPid !== undefined && (!Number.isSafeInteger(job.runnerPid) || job.runnerPid <= 0 || job.runnerPid > 2147483647))) return;
  if (active(job) && job.kind === "shell" && (typeof job.command !== "string" || !job.command.trim() ||
      typeof job.cwd !== "string" || !job.cwd || typeof job.machine !== "string" || !job.machine ||
      (job.detached !== undefined && typeof job.detached !== "boolean"))) return;
  return job;
}

function atomic(path: string, value: string) {
  writeFileSync(path + ".next", value, { mode: 0o600 });
  renameSync(path + ".next", path);
}

export function writeJob(root: string, job: Job) {
  const dir = jobDir(root, job.id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // The job history needs no executable payload once it is terminal.
  const { command, task, args, tools, model, thinking, ...summary } = job;
  atomic(join(dir, "job.json"), JSON.stringify(active(job) ? job : summary));
}

export function listJobs(root: string): Job[] {
  return readdirSync(root).flatMap(id => readJob(root, id) ?? []).sort((a, b) => b.created - a.created);
}

export function writeOutput(root: string, id: string, text: string) {
  atomic(outputPath(root, id), text);
}

function outputPath(root: string, id: string) {
  return join(jobDir(root, id), "output");
}
export function readOutput(root: string, id: string) {
  const path = outputPath(root, id);
  return existsSync(path) ? plain(readFileSync(path, "utf8")) : "";
}
export function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
export function describe(job: Job) {
  const start = job.started ?? job.created;
  const end = job.finished ?? Date.now();
  const seconds = Math.max(0, Math.floor((end - start) / 1000));
  return `${job.id}  ${job.status.padEnd(11)} ${job.kind}  ${seconds}s  ${job.label}`;
}
