import { execFile } from "node:child_process";
import type { GitStatusState } from "../types.ts";

export function parseGitPorcelainV2(stdout: string): GitStatusState {
	let staged = 0;
	let unstaged = 0;
	let untracked = 0;
	let ahead = 0;
	let behind = 0;

	for (const line of stdout.split("\n")) {
		if (!line) continue;
		if (line.startsWith("# branch.ab ")) {
			const m = /^# branch\.ab \+(\d+) -(\d+)/.exec(line);
			if (m) {
				ahead = Number.parseInt(m[1], 10) || 0;
				behind = Number.parseInt(m[2], 10) || 0;
			}
		} else if (line.startsWith("? ")) {
			untracked++;
		} else if (line.startsWith("1 ") || line.startsWith("2 ") || line.startsWith("u ")) {
			const xy = line.slice(2, 4);
			if (xy.length === 2) {
				if (xy[0] !== ".") staged++;
				if (xy[1] !== ".") unstaged++;
			}
		}
	}

	return { staged, unstaged, untracked, ahead, behind };
}

function sameGitStatus(a: GitStatusState | null, b: GitStatusState | null): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return (
		a.staged === b.staged &&
		a.unstaged === b.unstaged &&
		a.untracked === b.untracked &&
		a.ahead === b.ahead &&
		a.behind === b.behind
	);
}

type StatusRunner = (cwd: string, done: (err: Error | null, stdout: string) => void) => void;

const runGitStatus: StatusRunner = (cwd, done) => {
	execFile(
		"git",
		["status", "--porcelain=v2", "--branch"],
		{ cwd, timeout: 1500, maxBuffer: 128 * 1024 },
		done,
	);
};

export class GitStatusProvider {
	private state: GitStatusState | null = null;
	private timer: ReturnType<typeof setInterval> | null = null;
	private cwd = process.cwd();
	private running: Promise<void> | null = null;
	private queued = false;
	private generation = 0;
	private readonly onChange: () => void;
	private readonly intervalMs: number;
	private readonly runStatus: StatusRunner;

	constructor(onChange: () => void, intervalMs = 5000, runStatus: StatusRunner = runGitStatus) {
		this.onChange = onChange;
		this.intervalMs = intervalMs;
		this.runStatus = runStatus;
	}

	getState(): GitStatusState | null {
		return this.state;
	}

	refresh(cwd = this.cwd): void {
		if (cwd !== this.cwd) {
			this.cwd = cwd;
			this.generation++;
		}
		// Tool completions, branch changes and the periodic refresh can overlap.
		// Keep one child and one trailing refresh rather than spawning a burst.
		if (this.running) {
			this.queued = true;
			return;
		}

		const child = Promise.withResolvers<void>();
		this.running = child.promise;
		const generation = this.generation;
		const done = (err: Error | null, stdout: string) => {
			try {
				// A stopped or replaced provider must not publish an old result.
				if (generation !== this.generation) return;
				const next = err ? null : parseGitPorcelainV2(stdout);
				if (!sameGitStatus(this.state, next)) {
					this.state = next;
					this.onChange();
				}
			} finally {
				this.running = null;
				child.resolve();
				if (this.queued) {
					this.queued = false;
					this.refresh();
				}
			}
		};
		try {
			this.runStatus(cwd, done);
		} catch (error) {
			// A synchronous launch failure has no child callback to unblock shutdown.
			if (this.running === child.promise) this.running = null;
			child.resolve();
			throw error;
		}
	}

	start(cwd: string): void {
		this.stop();
		this.cwd = cwd;
		this.refresh(cwd);
		this.timer = setInterval(() => this.refresh(this.cwd), this.intervalMs);
	}

	// Invalidate synchronously on restart, but let shutdown wait for Git to release its cwd.
	stop(): Promise<void> {
		this.generation++;
		this.queued = false;
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
		return this.running ?? Promise.resolve();
	}

	clear(): void {
		this.stop();
		this.state = null;
	}
}
