import { expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planReadOnlyBash } from "./bash-fast-path.ts";
import { __test } from "./index.ts";

const profiles = ["strict", "balanced", "relaxed"] as const;
const checks = { sensitive: __test.isReadSensitivePath, inside: __test.isPathInsideWorkspace, temp: () => false };
const systemPath = "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin:/opt/local/bin";
function withEnv<T>(vars: Record<string, string | undefined>, run: () => T): T {
	const saved = new Map(Object.keys(vars).map((key) => [key, process.env[key]]));
	const apply = (entries: Iterable<[string, string | undefined]>) => {
		for (const [key, value] of entries) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	};
	apply(Object.entries(vars));
	try { return run(); }
	finally { apply(saved); }
}

function workspace(run: (cwd: string, root: string) => void): void {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "guardian-dev-host-")));
	const cwd = join(root, "workspace");
	mkdirSync(join(cwd, "src"), { recursive: true });
	writeFileSync(join(cwd, "src", "app.ts"), "export const foo = 1;\n");
	try {
		const gitEnvironment = Object.fromEntries(Object.keys(process.env)
			.filter((key) => key.startsWith("GIT_")).map((key) => [key, undefined]));
		withEnv({ ...gitEnvironment, HOME: root, XDG_CONFIG_HOME: join(root, "xdg"),
			PATH: systemPath, BASH_ENV: undefined, ENV: undefined, RIPGREP_CONFIG_PATH: undefined,
			GIT_CONFIG_NOSYSTEM: "1" }, () => {
			execFileSync("git", ["init", "--quiet"], { cwd });
			run(cwd, root);
		});
	} finally { rmSync(root, { recursive: true, force: true }); }
}

function verdicts(command: string, cwd: string) {
	return profiles.map((profile) => __test.checkFastPath("bash", { command }, cwd, profile));
}

test("Pi-managed ripgrep is eligible without trusting executables in the workspace or links elsewhere", () => {
	workspace((cwd, root) => {
		for (const agent of [join(root, "agent"), join(cwd, "agent")]) {
			const bin = join(agent, "bin");
			const file = join(bin, "rg");
			mkdirSync(bin, { recursive: true });
			// Resolver-only fixture; never executed.
			writeFileSync(file, "", { mode: 0o755 });
			withEnv({ PI_CODING_AGENT_DIR: agent }, () => {
				expect(verdicts("rg -n foo src", cwd)).toEqual(agent.startsWith(cwd)
					? [null, null, null] : [null, "fast_path", "fast_path"]);
				if (agent.startsWith(cwd)) return;
				chmodSync(file, 0o757);
				expect(verdicts("rg -n foo src", cwd)).toEqual([null, null, null]);
				rmSync(file);
				const outside = join(root, "other-rg");
				writeFileSync(outside, "", { mode: 0o755 });
				symlinkSync(outside, file);
				expect(verdicts("rg -n foo src", cwd)).toEqual([null, null, null]);
			});
		}
	});
});

test("ripgrep accepts a Git root while excluding Git metadata at every depth", () => {
	workspace((cwd) => {
		const lookup = () => "/usr/bin/rg";
		mkdirSync(join(cwd, "src", ".git"));
		for (const command of ["rg -n foo", "rg -n foo .", "rg -n -g .git -- foo ."]) {
			const plan = planReadOnlyBash(command, cwd, checks, lookup);
			expect(plan ?? "").toContain("'--glob' '!.git/**'");
			expect(plan ?? "").toContain("'--glob' '!**/.git'");
			if (command.includes(" -- ")) expect(plan ?? "").toContain("'!**/.git' '--'");
		}
		expect(planReadOnlyBash("rg -n foo .git", cwd, checks, lookup)).toBeNull();
		expect(planReadOnlyBash("rg -n foo src/.git", cwd, checks, lookup)).toBeNull();
		expect(planReadOnlyBash("find . -maxdepth 1", cwd, checks, lookup)).toBeNull();
		expect(planReadOnlyBash("ls -a", cwd, checks, lookup)).toBeNull();
		writeFileSync(join(cwd, ".env"), "SYNTHETIC=fixture");
		expect(planReadOnlyBash("rg -n foo .", cwd, checks, lookup)).toBeNull();
	});
});

test("status-only binary searches allow one literal in one eligible file, without emitting data", () => {
	workspace((cwd, root) => {
		const fixture = "src/artifact.bin";
		writeFileSync(join(cwd, fixture), "\0PassPhrase=synthetic-fixture-value\0");
		writeFileSync(join(cwd, ".env"), "PassPhrase=synthetic-fixture-value\n");
		writeFileSync(join(root, "outside.bin"), "outside\n");
		symlinkSync(join(root, "outside.bin"), join(cwd, "src", "outside.bin"));
		const shape = "rg --quiet --text --fixed-strings --";
		const command = `${shape} PassPhrase ${fixture}`;
		const lookup = () => "/usr/bin/rg";
		expect(planReadOnlyBash(command, cwd, checks, lookup) ?? "").toContain("'--quiet' '--text' '--fixed-strings'");
		for (const unsafe of [
			`rg --text --fixed-strings -- PassPhrase ${fixture}`,
			`rg --quiet --text --only-matching -- PassPhrase ${fixture}`,
			`rg --quiet --text --fixed-strings --files -- PassPhrase ${fixture}`,
			`rg --quiet --text --fixed-strings -- PassPhrase`,
			`strings ${fixture} | rg -i -m 15 PassPhrase`,
			`${command} ; echo test`, `${shape} PassPhrase ${fixture} .env`,
			`${shape} PassPhrase .env`, `${shape} PassPhrase src/outside.bin`, `${shape} PassPhrase src`,
			`${shape} PassPhrase -`, `${shape} PassPhrase .git/config`, `${shape} PassPhrase ../outside.bin`,
			`${shape} 'Pass Phrase' ${fixture}`,
		]) expect(planReadOnlyBash(unsafe, cwd, checks, lookup)).toBeNull();
		withEnv({ RIPGREP_CONFIG_PATH: join(root, "ripgrep.conf") }, () => {
			expect(planReadOnlyBash(command, cwd, checks, lookup)).toBeNull();
		});
		if (spawnSync("rg", ["--version"]).status !== 0) return; // Real execution when the trusted host has ripgrep.
		expect(verdicts(command, cwd)).toEqual([null, "fast_path", "fast_path"]);
		for (const [needle, status] of [["PassPhrase", 0], ["NotPresent", 1]] as const) {
			const plan = planReadOnlyBash(`${shape} ${needle} ${fixture}`, cwd, checks);
			expect(plan).not.toBeNull();
			const result = spawnSync("/bin/sh", ["-c", plan!], { cwd, encoding: "utf8" });
			expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({ status, stdout: "", stderr: "" });
		}
	});
});

test("local Git metadata commands accept editor askpass and known user-global config", () => {
	workspace((cwd, home) => {
		const config = join(home, ".gitconfig");
		const git = (...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });
		const settings = [
			["core.hooksPath", "local-hooks"], ["core.editor", "editor"], ["core.autocrlf", "input"],
			["core.longpaths", "true"], ["core.quotePath", "false"], ["credential.https://github.com.helper", "cache"],
			["credential.useHttpPath", "true"], ["url.https://github.com/.insteadOf", "gh:"],
			["gpg.format", "ssh"], ["commit.gpgsign", "true"], ["tag.gpgsign", "true"],
			["pull.rebase", "true"], ["push.autoSetupRemote", "true"], ["fetch.prune", "true"],
			["rebase.autoStash", "true"], ["merge.ff", "only"], ["color.ui", "auto"],
			["advice.detachedHead", "false"], ["rerere.enabled", "true"],
		];
		for (const pair of settings) git("config", "--file", config, ...pair);
		withEnv({ GIT_ASKPASS: "/usr/bin/true" }, () => {
			for (const command of ["git status --short", "git diff --stat", "git log -5 --oneline", "git branch --show-current"]) {
				expect(verdicts(command, cwd)).toEqual([null, "fast_path", "fast_path"]);
			}
			for (const key of ["core.hooksPath", "credential.helper"]) {
				git("config", "--local", key, "fixture");
				expect(verdicts("git status --short", cwd)).toEqual([null, null, null]);
				git("config", "--local", "--unset", key);
			}
			for (const key of ["core.pager", "pager.log", "core.fsmonitor", "core.sshCommand", "core.askPass",
				"diff.external", "diff.demo.textconv", "diff.demo.command", "diff.demo.cachetextconv",
				"filter.demo.clean", "alias.demo", "include.path", "includeIf.gitdir:/tmp/.path",
				"extensions.worktreeConfig", "remote.origin.promisor", "gpg.program", "gpg.ssh.program",
				"http.proxy", "protocol.file.allow"]) {
				git("config", "--file", config, key, "fixture");
				expect(verdicts("git status --short", cwd)).toEqual([null, null, null]);
				git("config", "--file", config, "--unset", key);
			}
			for (const key of ["GIT_EXTERNAL_DIFF", "GIT_SSH_COMMAND", "GIT_EXEC_PATH", "GIT_CONFIG_GLOBAL",
				"GIT_CONFIG_COUNT", "GIT_INDEX_FILE", "GIT_DIR", "GIT_WORK_TREE"]) {
				withEnv({ [key]: config }, () => expect(verdicts("git status --short", cwd)).toEqual([null, null, null]));
			}
		});
	});
});
