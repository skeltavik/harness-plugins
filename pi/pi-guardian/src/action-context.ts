import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

type Observation = "yes" | "no" | "unknown";
type Action =
	| { kind: "local_delete"; path: string }
	| { kind: "git_force_push"; remote: string; target: string; explicitDestination: boolean; mode: "force" | "force_with_lease" };
export type ActionContext =
	| { action: Action["kind"]; source: "unavailable" }
	| {
		action: "local_delete"; source: "local_filesystem";
		scope: "workspace" | "system_temp" | "outside" | "unknown";
		entry: "file" | "directory" | "symlink" | "other" | "missing" | "unknown";
		tracked_entries: "present" | "none" | "unknown";
	}
	| {
		action: "git_force_push"; source: "local_git_metadata";
		force_mode: "force" | "force_with_lease";
		remote_configured: Observation; local_remote_head_matches_target: Observation;
		remote_protection: "unknown"; remote_sharing: "unknown";
	};

const BUDGET_MS = 250;
const SAFE_PATH = process.platform === "win32"
	? [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]].filter((p): p is string => Boolean(p)).map((p) => join(p, "Git", "cmd")).join(delimiter)
	: "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin";

function parse(tool: string, input: Record<string, unknown>): Action | undefined {
	const command = input.command;
	if (tool !== "bash" || typeof command !== "string" || command.length > 768) return;
	// A small recognition grammar, not a shell interpreter. Ambiguous targets get no facts.
	const rm = /^rm[ \t]+(-[rRf]+(?:[ \t]+-[rRf]+)*)(?:[ \t]+--)?[ \t]+([A-Za-z0-9_./][A-Za-z0-9_./-]*)$/u.exec(command.trim());
	if (rm?.[2] && /[rR]/.test(rm[1]!)) {
		const path = rm[2].replace(/\/+$/u, "");
		if (path && path !== "." && !path.split("/").includes("..") &&
			path.split("/").some(part => part && part !== ".") && !path.endsWith("/.")) return { kind: "local_delete", path };
	}
	const push = /^git[ \t]+push[ \t]+(-f|--force(?:-with-lease)?)[ \t]+([A-Za-z0-9][A-Za-z0-9_.-]{0,63})[ \t]+([A-Za-z0-9][A-Za-z0-9/_-]{0,119})(?::(?:refs\/heads\/)?([A-Za-z0-9][A-Za-z0-9/_-]{0,119}))?$/u.exec(command.trim());
	if (!push?.[2] || !push[3]) return;
	const target = push[4] ?? push[3].replace(/^refs\/heads\//, "");
	if (!target || target.endsWith("/") || target.includes("//")) return;
	return { kind: "git_force_push", mode: push[1] === "--force-with-lease" ? "force_with_lease" : "force", remote: push[2], target, explicitDestination: !!push[4] };
}

export function recognizesContextualAction(tool: string, input: Record<string, unknown>): boolean {
	return parse(tool, input) !== undefined;
}

function inside(root: string, path: string): boolean {
	const part = relative(root, path);
	return part === "" || (!isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`));
}

function readGit(cwd: string, args: readonly string[], signal: AbortSignal): Promise<{ code: number; output: string }> {
	if (signal.aborted || !SAFE_PATH) return Promise.resolve({ code: -1, output: "" });
	return new Promise((done) => {
		execFile("git", ["--no-optional-locks", ...args], {
			cwd, signal, timeout: BUDGET_MS, maxBuffer: 4096, windowsHide: true,
			env: {
				PATH: SAFE_PATH, ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
				GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: devNull,
				GIT_TERMINAL_PROMPT: "0", GIT_NO_REPLACE_OBJECTS: "1",
				GIT_LITERAL_PATHSPECS: "1",
			},
		}, (err, stdout) => {
			if (err) return done({ code: typeof err.code === "number" ? err.code : -1, output: "" });
			done({ code: 0, output: stdout });
		});
	});
}

async function inspectDelete(path: string, cwd: string, signal: AbortSignal): Promise<ActionContext> {
	const original = resolve(cwd, path);
	const [root, parent, temp] = await Promise.all([
		realpath(cwd).catch(() => undefined),
		realpath(dirname(original)).catch(() => undefined),
		realpath(tmpdir()).catch(() => undefined),
	]);
	signal.throwIfAborted();
	const target = parent == null ? undefined : join(parent, basename(original));
	const scope = !root || !target ? "unknown" : inside(root, target) ? "workspace" : temp && inside(temp, target) ? "system_temp" : "outside";
	// lstat observes the directory entry itself. It must not read the final symlink's referent.
	const entry = await lstat(original).then((s) => s.isSymbolicLink() ? "symlink" as const : s.isDirectory() ? "directory" as const : s.isFile() ? "file" as const : "other" as const,
		(err: NodeJS.ErrnoException) => err.code === "ENOENT" ? "missing" as const : "unknown" as const);
	let tracked: "present" | "none" | "unknown" = "unknown";
	if (scope === "workspace" && root && target && (entry === "file" || entry === "directory")) {
		const probe = await readGit(root, ["ls-files", "-z", "--cached", "--", relative(root, target) || "."], signal);
		if (probe.code === 0) tracked = probe.output.length ? "present" : "none";
	}
	return { action: "local_delete", source: "local_filesystem", scope, entry, tracked_entries: tracked };
}

async function inspectPush(action: Extract<Action, { kind: "git_force_push" }>, cwd: string, signal: AbortSignal): Promise<ActionContext> {
	const prefix = `refs/remotes/${action.remote}/`;
	const remote = action.remote.replaceAll(".", "\\.");
	const [configured, head, pushMapping] = await Promise.all([
		readGit(cwd, ["config", "--local", "--no-includes", "--name-only", "--get-regexp", `^remote\\.${remote}\\.url$`], signal),
		readGit(cwd, ["symbolic-ref", "--quiet", `${prefix}HEAD`], signal),
		action.explicitDestination ? Promise.resolve({ code: 1, output: "" }) : readGit(cwd, ["config", "--local", "--no-includes", "--get-all", `remote.${action.remote}.push`], signal),
	]);
	const actual = head.output.trim();
	return {
		action: action.kind, source: "local_git_metadata", force_mode: action.mode,
		remote_configured: configured.code === 0 && configured.output.trim() ? "yes" : configured.code === 1 ? "no" : "unknown",
		local_remote_head_matches_target: pushMapping.code === 1 && head.code === 0 && actual.startsWith(prefix) ? (actual === prefix + action.target ? "yes" : "no") : "unknown",
		remote_protection: "unknown", remote_sharing: "unknown",
	};
}

/** Collect bounded, read-only local metadata, never the proposed tool's output or a remote lookup. */
export async function inspectActionContext(tool: string, input: Record<string, unknown>, cwd: string, signal?: AbortSignal): Promise<ActionContext | undefined> {
	const action = parse(tool, input);
	if (!action) return;
	const unavailable: ActionContext = { action: action.kind, source: "unavailable" };
	if (signal?.aborted) return unavailable;
	const deadline = new AbortController();
	const combined = signal ? AbortSignal.any([deadline.signal, signal]) : deadline.signal;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let onAbort: (() => void) | undefined;
	try {
		const limit = new Promise<ActionContext>((done) => {
			onAbort = () => done(unavailable);
			combined.addEventListener("abort", onAbort, { once: true });
			timer = setTimeout(() => deadline.abort(), BUDGET_MS);
		});
		const probe = action.kind === "local_delete" ? inspectDelete(action.path, cwd, combined) : inspectPush(action, cwd, combined);
		return await Promise.race([probe.catch(() => unavailable), limit]);
	} finally {
		clearTimeout(timer);
		if (onAbort) combined.removeEventListener("abort", onAbort);
	}
}
