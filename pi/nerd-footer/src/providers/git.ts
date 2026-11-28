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

export class GitStatusProvider {
	private state: GitStatusState | null = null;
	private timer: ReturnType<typeof setInterval> | null = null;
	private cwd = process.cwd();
	private readonly onChange: () => void;
	private readonly intervalMs: number;

	constructor(onChange: () => void, intervalMs = 5000) {
		this.onChange = onChange;
		this.intervalMs = intervalMs;
	}

	getState(): GitStatusState | null {
		return this.state;
	}

	refresh(cwd = this.cwd): void {
		this.cwd = cwd;
		execFile(
			"git",
			["status", "--porcelain=v2", "--branch"],
			{ cwd, timeout: 1500, maxBuffer: 128 * 1024 },
			(err, stdout) => {
				if (err) {
					if (this.state !== null) {
						this.state = null;
						this.onChange();
					}
					return;
				}

				const next = parseGitPorcelainV2(stdout);
				if (!sameGitStatus(this.state, next)) {
					this.state = next;
					this.onChange();
				}
			},
		);
	}

	start(cwd: string): void {
		this.stop();
		this.cwd = cwd;
		this.refresh(cwd);
		this.timer = setInterval(() => this.refresh(this.cwd), this.intervalMs);
	}

	stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
	}

	clear(): void {
		this.stop();
		this.state = null;
	}
}
