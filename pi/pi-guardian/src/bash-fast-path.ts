import { execFileSync } from "node:child_process";
import { accessSync, constants, lstatSync, opendirSync, realpathSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

type PathChecks = {
	sensitive(path: string, cwd: string): boolean;
	inside(path: string, cwd: string): boolean;
	temp(path: string, cwd: string): boolean;
};
type OperandKind = "file" | "directory" | "either";
const READ_ONLY_COMMANDS = new Set(["pwd", "ls", "stat", "wc", "head", "tail", "cat", "rg", "find", "git"]);
const SCAN_LIMIT = 1024;
const META = new Set("|;&<>$`(){}!\\*?[]#~");
const number = /^[0-9]{1,9}$/;
const literal = /^[A-Za-z0-9_.\/-]+$/;

function tokenize(command: string): string[] | null {
	if (!command.length || command.length > 512) return null;
	const words: string[] = [];
	let value = "";
	let quote: "'" | '"' | null = null;
	let started = false;
	for (const c of command) {
		const n = c.codePointAt(0)!;
		if (n < 32 || (n >= 127 && n < 160) || META.has(c)) return null;
		if (quote) {
			if (c === quote) quote = null;
			else value += c;
		} else if (c === "'" || c === '"') {
			quote = c;
			started = true;
		} else if (c === " ") {
			if (started) words.push(value);
			value = "";
			started = false;
		} else {
			value += c;
			started = true;
		}
	}
	if (quote) return null;
	if (started) words.push(value);
	return words.length ? words : null;
}

// A streaming hint only. It must not touch disk or authorize execution.
export function mayUseReadOnlyBash(command: unknown): boolean {
	if (typeof command !== "string") return false;
	const words = tokenize(command);
	return !!words && READ_ONLY_COMMANDS.has(words[0]!);
}

function beneath(path: string, root: string): boolean {
	const rel = relative(root, path);
	return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}

function readSensitive(path: string, cwd: string, checks: PathChecks): boolean {
	// Some directory patterns are intentionally anchored at the next slash.
	return checks.sensitive(path, cwd) || checks.sensitive(path + sep, cwd);
}

function safeRoot(path: string, checks: PathChecks): boolean {
	return path !== realpathSync(homedir()) && path !== "/" && !["/etc", "/private/etc", "/dev", "/proc", "/sys"]
		.some((root) => beneath(path, root)) && !readSensitive(path, path, checks);
}

function operand(arg: string, cwd: string, checks: PathChecks, kind: OperandKind): string | null {
	if (!arg || arg === "-" || arg.split("/").some((part) => part === ".." || part === ".git") || /[\x00-\x1f]/.test(arg)) return null;
	const physical = realpathSync(resolve(cwd, arg));
	const loc = resolve(cwd, arg);
	if (physical.split(sep).includes(".git") || !safeRoot(physical, checks) || readSensitive(arg, cwd, checks)) return null;
	// Never let an escaping workspace symlink become eligible via the temp exception.
	const inWorkspace = checks.inside(arg, cwd);
	const temp = isAbsolute(arg) && !beneath(loc, cwd) && checks.temp(arg, cwd);
	if (!inWorkspace && !temp) return null;
	const st = statSync(physical);
	if (st.isFile() && st.nlink !== 1) return null;
	if (kind === "file" ? !st.isFile() : kind === "directory" ? !st.isDirectory() : !st.isFile() && !st.isDirectory()) return null;
	return physical;
}

function shortFlags(arg: string, allowed: string): boolean {
	return arg.length >= 2 && arg[0] === "-" && [...arg.slice(1)].every((c) => allowed.includes(c));
}

// Inspect a conservative superset of ripgrep's candidates, not its default
// hidden/ignore selection. Search filters do not narrow the safety check.
function safeScan(path: string, checks: PathChecks, budget: { remaining: number }, depth: number, includeHidden = true, skipGit = false): boolean {
	if (depth === 0 || statSync(path).isFile()) return true;
	const dir = opendirSync(path);
	try {
		for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
			if (--budget.remaining < 0) return false;
			if ((!includeHidden && entry.name.startsWith(".")) || (skipGit && entry.name === ".git")) continue;
			const child = join(path, entry.name);
			if (entry.name === ".git" || readSensitive(child, path, checks)) return false;
			if (entry.isDirectory()) {
				if (!safeScan(child, checks, budget, depth - 1, includeHidden, skipGit)) return false;
			} else if (!entry.isFile() || lstatSync(child).nlink !== 1) {
				// Unknown types and links inside a recursive search stay gated.
				return false;
			}
		}
		return true;
	} finally {
		dir.closeSync();
	}
}

function displayArgs(cmd: string, args: string[], cwd: string, checks: PathChecks): boolean {
	const flags: Record<string, string> = { ls: "laAh1trSdF", stat: "t", wc: "clmwL", head: "", tail: "", cat: "nbseEtTvA" };
	const paths: string[] = [];
	let ended = false;
	let recursive = false;
	let includeHidden = false;
	let directoryOnly = false;
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (!ended && arg === "--") { ended = true; continue; }
		if (!ended && arg.startsWith("-")) {
			if (cmd === "ls" && shortFlags(arg, flags.ls! + "R")) {
				recursive ||= arg.includes("R");
				includeHidden ||= arg.includes("a") || arg.includes("A");
				directoryOnly ||= arg.includes("d");
				continue;
			}
			if (shortFlags(arg, flags[cmd]!)) continue;
			if (cmd === "ls" && ["--color=auto", "--color=never", "--color=always"].includes(arg)) continue;
			if (cmd === "head" || cmd === "tail") {
				if (/^-[0-9]{1,9}$/.test(arg)) continue;
				if (["-n", "-c", "--lines", "--bytes"].includes(arg) && number.test(args[i + 1] ?? "")) { i++; continue; }
				if (/^--(?:lines|bytes)=[0-9]{1,9}$/.test(arg)) continue;
			}
			return false;
		}
		paths.push(arg);
	}
	const budget = { remaining: SCAN_LIMIT };
	if (!paths.length) return cmd === "ls" && !recursive && safeRoot(cwd, checks) && safeScan(cwd, checks, budget, directoryOnly ? 0 : 1, includeHidden);
	const kind = cmd === "ls" || cmd === "stat" ? "either" : "file";
	return paths.every((path) => {
		const physical = operand(path, cwd, checks, recursive ? "directory" : kind);
		return physical !== null && (!recursive || physical !== cwd && checks.inside(path, cwd)) &&
			(cmd !== "ls" || safeScan(physical, checks, budget, directoryOnly ? 0 : recursive ? Infinity : 1, includeHidden));
	});
}

const RG_FLAGS = new Set(["--files", "--no-heading", "--line-number", "--fixed-strings", "--ignore-case", "--smart-case",
	"--word-regexp", "--files-with-matches", "--count", "--invert-match", "--no-line-number", "--with-filename", "--no-filename"]);
const RG_NUMBER = new Set(["-A", "-B", "-C", "-m", "--after-context", "--before-context", "--context", "--max-count"]);
const RG_FILTER = new Set(["-g", "-t", "--glob", "--type"]);

function search(args: string[], cwd: string, checks: PathChecks): boolean {
	// User-supplied ripgrep config can override the supposedly safe command-line defaults.
	if (process.env.RIPGREP_CONFIG_PATH) return false;
	// Exact, status-only literal check in a single eligible file, including binaries.
	// Do not permit --text on its own or mix this form with other output/search flags.
	if (args.length === 6 && args[3] === "--" && ["--quiet", "--text", "--fixed-strings"]
		.every((flag) => args.slice(0, 3).includes(flag))) {
		return /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(args[4]!) && operand(args[5]!, cwd, checks, "file") !== null;
	}
	let files = false;
	let ended = false;
	const positional: string[] = [];
	for (let i = 0; i < args.length; i++) {
		const arg = args[i]!;
		if (!ended && arg === "--") { ended = true; continue; }
		if (!ended && arg.startsWith("-")) {
			const equal = arg.indexOf("=");
			const flag = equal < 0 ? arg : arg.slice(0, equal);
			if (RG_NUMBER.has(flag) || RG_FILTER.has(flag)) {
				const val = equal < 0 ? args[++i] ?? "" : arg.slice(equal + 1);
				if (!(RG_NUMBER.has(flag) ? number : literal).test(val) || val.startsWith("-")) return false;
				continue;
			}
			if (RG_FLAGS.has(arg) || shortFlags(arg, "niSFwlcvHh")) { files ||= arg === "--files"; continue; }
			return false;
		}
		positional.push(arg);
	}
	if (!files && (!positional.length || !positional.shift())) return false;
	const roots = positional.length ? positional : ["."];
	const budget = { remaining: SCAN_LIMIT };
	return roots.every((path) => {
		const physical = operand(path, cwd, checks, "either");
		return physical !== null && safeScan(physical, checks, budget, Infinity, true, true);
	});
}

function find(args: string[], cwd: string, checks: PathChecks): boolean {
	let i = 0;
	const roots: string[] = [];
	while (i < args.length && !args[i]!.startsWith("-")) {
		const path = operand(args[i++]!, cwd, checks, "either");
		if (!path) return false;
		roots.push(path);
	}
	if (!roots.length) {
		if (!safeRoot(cwd, checks)) return false;
		roots.push(cwd);
	}
	let negate = false;
	let maxDepth = Infinity;
	for (; i < args.length; i++) {
		const op = args[i]!;
		if (op === "-not") { if (negate) return false; negate = true; continue; }
		if (op === "-print" || op === "-empty") { negate = false; continue; }
		const arg = args[++i] ?? "";
		if (op === "-maxdepth" || op === "-mindepth") {
			if (negate || !number.test(arg)) return false;
			if (op === "-maxdepth") {
				if (maxDepth !== Infinity) return false;
				maxDepth = Number(arg);
			}
		}
		else if (op === "-type") { if (!["f", "d", "l"].includes(arg)) return false; }
		else if (op === "-size") { if (!/^[+-]?[0-9]{1,9}[bcwkMG]?$/.test(arg)) return false; }
		else if (op === "-name" || op === "-iname" || op === "-path") { if (!arg || arg.startsWith("-")) return false; }
		else return false;
		negate = false;
	}
	const budget = { remaining: SCAN_LIMIT };
	return !negate && roots.every((path) => safeScan(path, checks, budget, maxDepth));
}

const GIT_FLAGS: Record<string, ReadonlySet<string>> = Object.fromEntries(Object.entries({
	status: ["--short", "-s", "--porcelain", "--porcelain=v1", "--porcelain=v2", "--branch", "-b", "--untracked-files=no", "-uno", "--ignore-submodules=all"],
	diff: ["--stat", "--shortstat", "--name-only", "--name-status", "--cached", "--staged", "--no-ext-diff", "--no-textconv"],
	log: ["--oneline", "--no-decorate", "--decorate", "--no-color", "--no-ext-diff", "--no-textconv"],
	show: ["--stat", "--shortstat", "--name-only", "--name-status", "--oneline", "--no-patch", "-s", "--no-ext-diff", "--no-textconv"],
	"rev-parse": ["--show-toplevel", "--is-inside-work-tree", "--show-prefix", "--short", "--verify"],
	describe: ["--tags", "--always", "--abbrev=0", "--exact-match"],
	"ls-files": ["--cached", "-c", "--modified", "-m", "--others", "-o", "--exclude-standard"],
	branch: ["-a", "-r", "-v", "-vv", "--list", "--show-current"],
}).map(([name, flags]) => [name, new Set(flags)]));

// Unmodified Git can use helpers from config. Recognize only known inert keys;
// a config include, shell helper, remote lookup or unknown extension stays gated.
const GIT_CONFIG = /^(?:user\.(?:name|email|signingkey)|core\.(?:repositoryformatversion|filemode|bare|logallrefupdates|ignorecase|precomposeunicode|autocrlf|symlinks)|init\.defaultbranch|safe\.directory|remote\.[a-z0-9_.-]+\.(?:url|fetch)|branch\.[a-z0-9_.\/-]+\.(?:remote|merge)|gc\.auto)$/i;

// These settings are inert for the bounded local metadata subcommands, but
// widening the repo-local allowlist would make trusted user settings writable
// by the workspace. Check each record by its Git-reported scope.
const GLOBAL_GIT_CONFIG = /^(?:core\.(?:hookspath|editor|longpaths|quotepath)|(?:commit|tag)\.gpgsign|gpg\.format|credential\.(?:(?:.+\.)?helper|usehttppath)|url\..+\.(?:insteadof|pushinsteadof)|(?:pull|push|color|advice)\.[a-z][a-z0-9.-]*|fetch\.(?:prune|prunetags)|rebase\.autostash|merge\.ff|rerere\.enabled)$/i;

const INERT_GIT_ENV = new Set(["GIT_OPTIONAL_LOCKS", "GIT_PAGER", "GIT_TERMINAL_PROMPT", "GIT_ASKPASS"]);
function safeGitConfig(binary: string, cwd: string): boolean {
	if (Object.keys(process.env).some((key) => key.startsWith("GIT_") && !INERT_GIT_ENV.has(key) &&
		!(key === "GIT_CONFIG_NOSYSTEM" && process.env[key] === "1") &&
		!(key === "GIT_CONFIG_GLOBAL" && process.env[key] === "/dev/null"))) return false;
	// Avoid .git pointers, chained worktrees, alternates and lazy object fetch
	// when their execution context cannot be proven from this workspace.
	const dotGit = join(cwd, ".git");
	if (!lstatSync(dotGit).isDirectory()) return false;
	if (!lstatSync(join(dotGit, "config")).isFile() || !lstatSync(join(dotGit, "objects")).isDirectory()) return false;
	const info = join(dotGit, "objects", "info");
	try { if (!lstatSync(info).isDirectory()) return false; }
	catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false; }
	try { lstatSync(join(info, "alternates")); return false; }
	catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") return false; }
	const output = execFileSync(binary, ["--no-optional-locks", "config", "--show-scope", "--list", "--name-only", "--null", "--no-includes"], {
		cwd, timeout: 100, maxBuffer: 16_384, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
	});
	const fields = output.split("\0");
	if (fields.pop() !== "" || fields.length % 2 !== 0) return false;
	for (let i = 0; i < fields.length; i += 2) {
		const [scope, key] = [fields[i], fields[i + 1]!];
		if (scope === "local") {
			if (!GIT_CONFIG.test(key)) return false;
		} else if (scope === "global" || scope === "system") {
			if (!GIT_CONFIG.test(key) && !GLOBAL_GIT_CONFIG.test(key)) return false;
		} else return false;
	}
	return true;
}

function nearestGitRoot(cwd: string, checks: PathChecks): string | undefined {
	let current = realpathSync(cwd);
	for (let depth = 0; depth < 16 && safeRoot(current, checks); depth++) {
		try {
			// Do not skip worktrees or symlinked .git directories in favor of a
			// different ancestor repository.
			return lstatSync(join(current, ".git")).isDirectory() ? current : undefined;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") return;
		}
		const parent = dirname(current);
		if (parent === current) return;
		current = parent;
	}
}

function git(binary: string, args: string[], cwd: string, checks: PathChecks): boolean {
	let repo = cwd;
	if (args[0] === "-C") {
		const dir = operand(args[1] ?? "", cwd, checks, "directory");
		if (!dir || !checks.inside(dir, cwd)) return false;
		repo = dir;
		args = args.slice(2);
	}
	const [sub, ...rest] = args;
	if (!sub || !Object.hasOwn(GIT_FLAGS, sub) || !safeRoot(repo, checks)) return false;
	const root = nearestGitRoot(repo, checks);
	if (!root || !safeGitConfig(binary, root)) return false;
	const flags = GIT_FLAGS[sub]!;
	let range: string[] | undefined;
	let paths = false;
	let revision = false;
	let summary = false;
	for (let index = 0; index < rest.length; index++) {
		const arg = rest[index]!;
		if (!paths && arg === "--" && ["status", "diff", "log", "show", "ls-files"].includes(sub)) { paths = true; continue; }
		if (!paths && arg.startsWith("-")) {
			if (sub === "log" && /^-[0-9]{1,9}$/.test(arg)) continue;
			if (sub === "log" && arg === "-n") {
				const count = rest[++index];
				if (!count || !number.test(count) || Number(count) > 1000) return false;
				continue;
			}
			if (!flags.has(arg)) return false;
			summary ||= ["--stat", "--shortstat", "--name-only", "--name-status", "--no-patch", "--oneline", "-s"].includes(arg);
			continue;
		}
		if (arg.startsWith("-") || arg.includes(":")) return false;
		if (!paths && (sub === "diff" || sub === "log") && arg.includes("..")) {
			const endpoints = arg.split("..");
			if (revision || range || endpoints.length !== 2 ||
				!endpoints.every(ref => /^(?:refs\/heads\/)?[A-Za-z0-9][A-Za-z0-9_/-]{0,119}$/.test(ref) &&
					!ref.includes("//") && !ref.endsWith("/"))) return false;
			range = endpoints;
			revision = true;
			continue;
		}
		if (!paths && ["log", "show", "describe", "rev-parse"].includes(sub)) {
			// Only an unambiguous local revision, not object/path expressions or options.
			if (revision || !/^(?:HEAD|[0-9a-f]{7,64})$/.test(arg)) return false;
			revision = true;
			continue;
		}
		if (!["status", "diff", "log", "show", "ls-files"].includes(sub) || !operand(arg, repo, checks, "either")) return false;
	}
	// Unscoped patches or commit bodies can expose tracked historical secrets.
	if (["diff", "log", "show"].includes(sub) && !summary) return false;
	// "show --oneline" alone still emits a patch.
	if (sub === "show" && !rest.some((arg) => ["--stat", "--shortstat", "--name-only", "--name-status", "--no-patch", "-s"].includes(arg))) return false;
	if (range) {
		// Resolve both endpoints as local commits before authorizing a range;
		// reject ambiguous object/path expressions and missing refs.
		for (const ref of range) {
			execFileSync(binary, ["--no-optional-locks", "rev-parse", "--verify", "--quiet", "--end-of-options", ref + "^{commit}"], {
				cwd: root, timeout: 100, maxBuffer: 256, stdio: ["ignore", "pipe", "ignore"],
			});
		}
	}
	return true;
}

const SYSTEM_BIN_DIRS = new Set(["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin", "/opt/local/bin"]);
const SYSTEM_REAL_ROOTS = ["/bin", "/usr/bin", "/usr/local/bin", "/usr/local/Cellar", "/usr/lib/cargo/bin", "/opt"];

// Use exactly the inspected executable for both policy and execution. If PATH
// chooses a workspace shim or other unrecognized binary, use ordinary scoring.
function installedBinary(name: string, cwd: string): string | null {
	const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
	const bin = join(agentDir, "bin");
	const hostPath = process.env.PATH ?? "/usr/bin:/bin";
	const entries = hostPath ? hostPath.split(delimiter) : [];
	// Pi inserts its managed bin into the built-in Bash environment, even
	// when it isn't present in the parent process's PATH.
	if (!entries.includes(bin)) entries.unshift(bin);
	for (const entry of entries) {
		const candidate = resolve(cwd, entry, name);
		try { accessSync(candidate, constants.X_OK); }
		catch (error) {
			if (["ENOENT", "ENOTDIR", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) continue;
			return null;
		}
		const physical = realpathSync(candidate);
		if (name === "rg" && entry === bin && isAbsolute(bin)) {
			const st = lstatSync(candidate);
			if (!st.isFile() || st.nlink !== 1 || beneath(candidate, cwd) || beneath(physical, cwd) ||
				dirname(physical) !== realpathSync(bin)) return null;
			const directory = lstatSync(bin);
			const agent = lstatSync(agentDir);
			if (!directory.isDirectory() || !agent.isDirectory()) return null;
			const uid = process.getuid?.() ?? userInfo().uid;
			if ([st, directory, agent].some((entry) =>
				(entry.uid !== uid && entry.uid !== 0) || (entry.mode & 0o022) !== 0)) return null;
			return physical;
		}
		// Validate the referent, but preserve argv[0]: Ubuntu's uutils /usr/bin
		// links can resolve to a single multicall binary such as "coreutils".
		return SYSTEM_BIN_DIRS.has(entry) && SYSTEM_REAL_ROOTS.some((root) => beneath(physical, root)) &&
			statSync(physical).isFile() ? candidate : null;
	}
	return null;
}

function quoteArg(arg: string): string {
	return "'" + arg.replaceAll("'", "'\\''") + "'";
}

export function planReadOnlyBash(
	command: string,
	cwd: string,
	checks: PathChecks,
	getBinary: (name: string, cwd: string) => string | null = installedBinary,
): string | null {
	try {
		if (process.platform === "win32" || process.env.BASH_ENV || process.env.ENV ||
			Object.keys(process.env).some((key) => key.startsWith("BASH_FUNC_") || /^(?:LD_|DYLD_)/.test(key))) return null;
		const words = tokenize(command);
		if (!words) return null;
		const [cmd, ...args] = words;
		const root = realpathSync(cwd);
		if (cmd === "pwd") return args.length === 0 || args.length === 1 && ["-L", "-P"].includes(args[0]!)
			? words.map(quoteArg).join(" ") : null;
		if (!cmd || !READ_ONLY_COMMANDS.has(cmd)) return null;
		const binary = getBinary(cmd, root);
		if (!binary) return null;
		const accepted = cmd === "rg" ? search(args, root, checks)
			: cmd === "find" ? find(args, root, checks)
			: cmd === "git" ? git(binary, args, root, checks)
			: displayArgs(cmd, args, root, checks);
		if (!accepted) return null;
		// Git status normally may refresh the index. Disable optional writes and
		// paging even though Pi normally captures output with no terminal.
		if (cmd === "rg") {
			// A later CLI glob overrides earlier globs and repository ignore files.
			// Exclude both the metadata node (also a file in worktrees) and its tree.
			const end = args.indexOf("--");
			args.splice(end === -1 ? args.length : end, 0,
				"--no-config", "--glob", "!.git/**", "--glob", "!**/.git");
		}
		if (cmd === "git") {
			const subIndex = args[0] === "-C" ? 2 : 0;
			// Don't let status/diff consult submodule worktrees and their configuration.
			if (args[subIndex] === "status" || args[subIndex] === "diff") {
				args.splice(subIndex + 1, 0, "--ignore-submodules=all");
			}
			args.unshift("--no-pager", "--no-optional-locks");
		}
		return [binary, ...args].map(quoteArg).join(" ");
	} catch {
		// Inaccessible path, unresolvable symlink or unknown runtime: classify instead.
		return null;
	}
}
