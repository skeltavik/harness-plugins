import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, rmdir, stat } from "node:fs/promises";
import { resolve } from "node:path";

export type Action = {
	operation: "sudo" | "extract" | "test" | "preset";
	args: string[];
};

export type Plan = {
	file: string;
	args: string[];
	cwd: string;
	archive?: string;
	destination?: string;
	marker?: string;
};

// Presets are fixed local argv lists. The model can only select a name.
export type Presets = ReadonlyMap<string, string[]>;

export function plan({ operation, args }: Action, cwd: string, presets?: Presets): Plan | undefined {
	if (!args.every(arg => typeof arg === "string" && !arg.includes("\0"))) return;
	if (operation === "preset") {
		const command = presets?.get(args[0]);
		if (args.length !== 1 || !command) return;
		return { file: command[0], args: command.slice(1), cwd };
	}
	if (operation === "sudo") {
		// No sudo options, environment assignments, shell parsing or PATH lookup.
		if (!/^\/usr\/bin\/[A-Za-z0-9_][A-Za-z0-9_.+-]*$/.test(args[0] ?? "")) return;
		const marker = `pi-${randomUUID()}:`;
		return { file: "/usr/bin/sudo", args: ["-k", "-S", "-p", marker, "--", ...args], cwd, marker };
	}
	if (operation !== "extract" && operation !== "test") return;
	if (args.length !== (operation === "extract" ? 2 : 1) || args.some(arg => !arg)) return;
	const archive = resolve(cwd, args[0]);
	const destination = operation === "extract" ? resolve(cwd, args[1]) : undefined;
	if (destination?.includes("*")) return; // 7-Zip expands * in -o paths.
	const flags = destination ? ["x", "-aos", `-o${destination}`] : ["t"];
	return { file: "/usr/bin/7z", args: [...flags, "-spd", "--", archive], cwd, archive, destination };
}

type Ask = (signal: AbortSignal, line?: Buffer) => Promise<boolean>;

export async function run(plan: Plan, ask: Ask, signal: AbortSignal): Promise<string> {
	const { file, args, cwd, destination, marker } = plan;
	const line = Buffer.alloc(1025);
	let created = false;
	let success = false;
	try {
		if (plan.archive && !(await stat(plan.archive)).isFile()) return "Expected an archive file.";
		// sudo can run even without a password. Require explicit permission before spawning it.
		if (!await ask(signal, marker ? undefined : line) || signal.aborted) return "Cancelled.";
		if (!marker && line.indexOf(10) < 1) return "Cancelled.";
		if (destination) {
			await mkdir(destination, { mode: 0o700 });
			created = true;
		}
		if (signal.aborted) return "Cancelled.";
		const ended = new AbortController();
		const active = AbortSignal.any([signal, ended.signal]);
		const child = spawn(file, args, {
			cwd, shell: false, detached: true, signal, timeout: 600_000,
			env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8" },
			stdio: ["pipe", "ignore", "pipe"],
		});
		const exit = new Promise<number | null>(resolve => {
			function finish(code: number | null) {
				ended.abort();
				resolve(code);
			}
			child.once("error", () => finish(null));
			child.once("close", finish);
		});
		// Never forward process output, even on failure. In particular, do not
		// send a sudo password to the target's stdin when sudo uses NOPASSWD.
		child.stdin.on("error", () => {}); // early exit / EPIPE
		child.stderr.on("error", () => {});
		function send() {
			const end = line.indexOf(10);
			if (active.aborted || end < 1) return;
			child.stdin.end(line.subarray(0, end + 1), () => { line.fill(0); });
		}
		let cancelled = false;
		if (marker) {
			let tail = "";
			let requested = false;
			child.stderr.on("data", async chunk => {
				if (requested || active.aborted) return;
				tail += chunk.toString("latin1");
				if (!tail.includes(marker)) {
					tail = tail.slice(1 - marker.length);
					return;
				}
				requested = true;
				tail = "";
				try {
					if (await ask(active, line)) return send();
				} catch { /* fail closed */ }
				cancelled = true;
				child.stdin.destroy();
				child.kill();
			});
		} else {
			child.stderr.resume();
			send();
		}
		const code = await exit;
		if (signal.aborted || cancelled) return "Cancelled.";
		success = code === 0;
		return success ? "Completed." : code === null ? "Process unavailable, interrupted or timed out." : `Failed (exit ${code}).`;
	} finally {
		line.fill(0);
		// Never recursively clean up a destination: failed extraction may leave files.
		if (created && !success) await rmdir(destination!).catch(() => {});
	}
}
