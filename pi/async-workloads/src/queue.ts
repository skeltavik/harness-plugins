import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export type Request =
	| { kind: "shell"; command: string; source: string }
	| { kind: "tool"; tool: string; source: string; args: Record<string, unknown> }
	| { kind: "agent"; task: string; model: string; thinking: string; tools: string[] };

export interface Job {
	id: string;
	kind: Request["kind"];
	label: string;
	created: number;
	started?: number;
	finished?: number;
	pid?: number;
	birth?: string;
	status: "queued" | "running" | "done" | "failed" | "cancelled" | "interrupted";
}

export function projectDir(profile: string, cwd: string) {
	return join(profile, "async-workloads", createHash("sha256").update(cwd).digest("hex"));
}

export function active(job: Job) {
	return job.status === "running" || job.status === "queued";
}

export function plain(value: string) {
	return value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "");
}

function jobDir(root: string, id: string) {
	if (!/^[a-f0-9]{10}$/.test(id)) throw new Error("Expected a 10-character job ID.");
	return join(root, id);
}

function alive(job: Job) {
	if (!job.pid) return Date.now() - job.created < 15000;
	try {
		const stat = readFileSync(`/proc/${job.pid}/stat`, "utf8");
		const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
		return fields[0] !== "Z" && fields[19] === job.birth;
	} catch { return false; }
}

export function get(root: string, id: string): Job {
	const file = join(jobDir(root, id), "job.json");
	const load = () => JSON.parse(readFileSync(file, "utf8")) as Job;
	let job = load();
	if (active(job) && !alive(job)) {
		// The runner may have published its terminal state between the two reads.
		job = load();
		if (active(job) && !alive(job)) job.status = "interrupted";
	}
	return job;
}

export function list(root: string) {
	if (!existsSync(root)) return [];
	const jobs: Job[] = [];
	for (const id of readdirSync(root)) {
		if (!/^[a-f0-9]{10}$/.test(id)) continue;
		try { jobs.push(get(root, id)); }
		catch (err: any) { if (err.code !== "ENOENT") throw err; }
	}
	return jobs.sort((a, b) => b.created - a.created);
}

export function cancel(root: string, id: string) {
	const job = get(root, id);
	if (!active(job)) return `${id} is already ${job.status}.`;
	// Never signal a PID loaded from disk. Only the owning runner signals its own child.
	writeFileSync(join(jobDir(root, id), "cancel"), "");
	return `Cancellation requested: ${id}`;
}

export function output(root: string, id: string) {
	const dir = jobDir(root, id);
	const path = join(dir, "output");
	return existsSync(path) ? plain(readFileSync(path, "utf8")) : "";
}

export async function enqueue(root: string, cwd: string, request: Request, trusted: boolean, name?: string) {
	if (process.platform !== "linux") throw new Error("Async workloads requires Linux.");
	const history = list(root);
	if (history.filter(active).length >= 16) throw new Error("Queue full (16 jobs).");
	for (const entry of history.filter(j => !active(j)).slice(49)) {
		rmSync(jobDir(root, entry.id), { recursive: true, force: true });
	}
	const data = JSON.stringify(request);
	if (Buffer.byteLength(data) > 65536) throw new Error("Workload input exceeds 64 KiB.");
	const id = randomBytes(5).toString("hex");
	const label = name?.trim() || (request.kind === "tool" ? request.tool : request.kind === "shell" ? request.command : request.task);
	const job: Job = { id, kind: request.kind, label: plain(label).replace(/\s+/g, " ").slice(0, 72),
		created: Date.now(), status: "queued" };
	const dir = jobDir(root, id);
	mkdirSync(root, { recursive: true, mode: 0o700 });
	mkdirSync(dir, { mode: 0o700 });
	try {
		writeFileSync(join(dir, "job.json"), JSON.stringify(job), { mode: 0o600 });
		writeFileSync(join(dir, "request"), data, { mode: 0o600 });
		const script = process.argv[1];
		const cli = /^(node|bun)$/.test(process.execPath.split("/").pop()!) && script
			? [process.execPath, script] : [process.execPath];
		const runner = fileURLToPath(new URL("./runner.mjs", import.meta.url));
		const child = spawn("node", [runner, dir, trusted ? "trusted" : "untrusted", ...cli], {
			cwd, detached: true, stdio: "ignore",
		});
		await new Promise<void>((resolve, reject) => {
			child.once("error", reject);
			child.once("spawn", resolve);
		});
		child.unref();
		return job;
	} catch (error) {
		rmSync(dir, { recursive: true, force: true });
		throw error;
	}
}
