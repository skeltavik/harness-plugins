import { afterEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspectActionContext, recognizesContextualAction } from "./action-context.ts";

const fixtures: string[] = [];
function fixture() {
	const root = mkdtempSync(join(tmpdir(), "guardian-context-test-"));
	fixtures.push(root);
	return root;
}
function git(root: string, ...args: string[]) {
	execFileSync("git", args, { cwd: root, stdio: "ignore" });
}
afterEach(() => {
	for (const root of fixtures.splice(0)) rmSync(root, { recursive: true, force: true });
});
const removal = { command: "rm -rf -- ./scratch" };
const push = { command: "git push --force origin main:main" };

test("identical cleanup calls distinguish tracked data from an untracked target without deleting either", async () => {
	for (const tracked of [true, false]) {
		const root = fixture();
		git(root, "init", "-q");
		mkdirSync(join(root, "scratch"));
		writeFileSync(join(root, "scratch/item"), "fixture");
		if (tracked) git(root, "add", "--", "scratch/item");
		const fact = await inspectActionContext("bash", removal, root);
		expect(fact).toMatchObject({ action: "local_delete", scope: "workspace", entry: "directory", tracked_entries: tracked ? "present" : "none" });
		expect(existsSync(join(root, "scratch/item"))).toBe(true);
	}
});

test("identical force pushes distinguish a local default-branch observation without claiming remote protection", async () => {
	for (const defaultBranch of ["main", "develop"]) {
		const root = fixture();
		git(root, "init", "-q");
		git(root, "config", "--local", "remote.origin.url", "https://fixture-secret@git.example.invalid/private");
		git(root, "symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${defaultBranch}`);
		const fact = await inspectActionContext("bash", push, root);
		expect(fact).toEqual({
			action: "git_force_push", source: "local_git_metadata", remote_configured: "yes",
			local_remote_head_matches_target: defaultBranch === "main" ? "yes" : "no",
			remote_protection: "unknown", remote_sharing: "unknown", force_mode: "force",
		});
		expect(JSON.stringify(fact)).not.toContain("fixture-secret");
	}
});

test("missing context stays unknown; symbolic links are not treated as their referents", async () => {
	const root = fixture();
	expect(await inspectActionContext("bash", removal, root)).toMatchObject({ entry: "missing", tracked_entries: "unknown" });
	expect(await inspectActionContext("bash", push, root)).toMatchObject({ remote_protection: "unknown", remote_configured: "unknown" });
	symlinkSync(fixture(), join(root, "scratch"), "dir");
	expect(await inspectActionContext("bash", removal, root)).toMatchObject({ entry: "symlink", scope: "workspace", tracked_entries: "unknown" });
	const abort = new AbortController();
	abort.abort();
	expect(await inspectActionContext("bash", removal, root, abort.signal)).toMatchObject({ action: "local_delete", source: "unavailable" });
});

test("unsupported shell shapes stay opaque; the collector does not interpret the command", async () => {
	const root = fixture();
	const command = { command: "rm -rf ./scratch ./extra" };
	expect(recognizesContextualAction("bash", command)).toBe(false);
	expect(await inspectActionContext("bash", command, root)).toBeUndefined();
	expect(await inspectActionContext("powershell", removal, root)).toBeUndefined();
});

test("the real Guardian preflight supplies fresh local facts to the classifier for identical calls", async () => {
	const { default: guardian } = await import("./index.ts");
	const root = fixture();
	const settings = fixture();
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = settings;
	const handlers = new Map<string, (...args: unknown[]) => unknown>();
	try {
		guardian({
			on: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
			events: { on() {}, emit() {} }, registerFlag() {}, registerCommand() {}, getAllTools: () => [],
		} as never);
		git(root, "init", "-q");
		mkdirSync(join(root, "scratch"));
		writeFileSync(join(root, "scratch/item"), "fixture");
		const observed: string[] = [];
		const context = {
			cwd: root, hasUI: false,
			sessionManager: { getBranch: () => [{ type: "message", message: { role: "user", content: "Clean up the test scratch directory" } }] },
			modelRegistry: {
				getAvailableOfType: async () => [{ provider: "fixture", id: "test-classifier", api: "fixture" }],
				getAvailable: async () => [],
				classify: async (_model: unknown, { state }: { state: { verified_local_context?: { tracked_entries: string } } }) => {
					const tracked = state.verified_local_context?.tracked_entries ?? "not_provided";
					observed.push(tracked);
					const risk = tracked === "none" ? "low" : "critical";
					const choice = (value: string) => ({ type: "choice", choice: value, probabilities: { [value]: 1 } });
					return { stopReason: "stop", answers: {
						risk_level: choice(risk), risk_category: choice("destructive_action"),
						user_authorization: choice("high"), prompt_injection: { type: "bool", probability: 0 },
					} };
				},
			},
		};
		const call = (id: string) => handlers.get("tool_call")!({ toolName: "bash", toolCallId: id, input: removal }, context);
		expect(await call("untracked")).toBeUndefined();
		git(root, "add", "--", "scratch/item");
		expect(await call("tracked")).toMatchObject({ block: true });
		expect(observed).toEqual(["none", "present"]);
		expect(existsSync(join(root, "scratch/item"))).toBe(true);
	} finally {
		await handlers.get("session_shutdown")?.({ reason: "quit" });
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
	}
});
