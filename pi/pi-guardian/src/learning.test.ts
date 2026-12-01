import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import autoModeExtension, { __test } from "./index.ts";
import {
	type ActionSignature,
	bm25Scores,
	categoryKey,
	cosine,
	decideFromPrecedents,
	decodeVector,
	encodeVector,
	globMatch,
	isTrustedTool,
	isValidTrustedToolPattern,
	rankPrecedents,
	shellVerb,
} from "./learning.ts";

const tempDirs: string[] = [];
function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-guardian-learning-"));
	tempDirs.push(dir);
	return dir;
}
afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe("action signatures (tool agnostic)", () => {
	test("derives shell verbs, operation and target classes", () => {
		const cwd = makeTempDir();
		expect(shellVerb("cd repo && git push --force origin feat/x")).toBe("git push");
		expect(shellVerb("FOO=1 npm install --save x")).toBe("npm install");
		expect(shellVerb("set -e; gh pr edit 19 --body x")).toBe("gh pr");
		expect(shellVerb("rm -rf ./dist")).toBe("rm");

		const push = __test.computeSignature("bash", { command: "git push origin feat/x" }, cwd);
		expect(push).toMatchObject({ operation: "external_mutation", target: "feature_branch" });
		const force = __test.computeSignature("bash", { command: "git push --force origin main" }, cwd);
		expect(force.target).toBe("default_branch");
		expect(__test.computeSignature("bash", { command: "cat ~/.pi/agent/auth.json | head" }, cwd).target).toBe("secret");
		expect(__test.computeSignature("read", { path: join(cwd, "README.md") }, cwd)).toMatchObject({
			operation: "read",
			target: "workspace",
		});
		expect(__test.computeSignature("edit", { path: "/tmp/scratch.mjs" }, cwd)).toMatchObject({
			operation: "local_write",
			target: "tmp",
		});

		const readOnly = __test.computeSignature("mcp__docs__get_page", {}, cwd, { readOnlyHint: true });
		expect(readOnly).toMatchObject({ server: "docs", verb: "get_page", operation: "read" });
		const mislabelled = __test.computeSignature("mcp__docs__delete_page", {}, cwd, { readOnlyHint: true });
		expect(mislabelled.operation).toBe("external_mutation");
		const destructive = __test.computeSignature("mcp__docs__fetch", {}, cwd, { destructiveHint: true });
		expect(destructive.operation).toBe("delete");
	});
});

describe("similarity + top-k ranking", () => {
	const sig = (over: Partial<ActionSignature> = {}): ActionSignature => ({
		tool: "mcp__docs__get_page",
		server: "docs",
		verb: "get_page",
		operation: "read",
		target: "external",
		...over,
	});
	const now = Date.now();
	const mk = (id: string, decision: "allow" | "block", s: ActionSignature | undefined, text: string, count = 2) => ({
		id,
		decision,
		kind: "action",
		toolName: s?.tool,
		signature: s,
		categoryKey: s ? categoryKey(s) : undefined,
		count,
		updatedAt: now,
		text,
	});

	test("BM25 and cosine behave and vectors round-trip", () => {
		const scores = bm25Scores("git push feature branch", ["git push feature branch", "read readme docs", ""]);
		expect(scores[0]).toBeGreaterThan(scores[1]);
		expect(scores[2]).toBe(0);
		expect(cosine([1, 0], [1, 0])).toBeCloseTo(1);
		expect(cosine([1, 0], [0, 1])).toBeCloseTo(0);
		const v = [0.25, -1.5, 3];
		expect(Array.from(decodeVector(encodeVector(v)))).toEqual(v);
	});

	test("exact category match ranks first and top_k is respected", () => {
		const precedents = [
			mk("a", "allow", sig(), "docs get_page read"),
			mk("b", "allow", sig({ tool: "mcp__docs__list_pages", verb: "list_pages" }), "docs list pages"),
			mk("c", "allow", undefined, "unrelated rule about npm installs"),
		];
		const ranked = rankPrecedents(precedents, sig(), "get_page docs", { topK: 2, minScore: 0.1 });
		expect(ranked.length).toBeLessThanOrEqual(2);
		expect(ranked[0].precedent.id).toBe("a");
		expect(ranked[0].categoryMatch).toBe("exact");
	});

	test("embeddings re-rank semantically similar precedents when available", () => {
		const q = [1, 0, 0];
		const precedents = [
			{ ...mk("lex", "allow", undefined, "totally different words"), embedding: Float32Array.from([1, 0, 0]) },
			{ ...mk("far", "allow", undefined, "totally different words"), embedding: Float32Array.from([0, 1, 0]) },
		];
		const ranked = rankPrecedents(precedents, sig({ tool: "x" }), "query", { topK: 2, minScore: 0, queryEmbedding: q });
		expect(ranked[0].precedent.id).toBe("lex");
		expect(ranked[0].semantic).toBeCloseTo(1);
	});

	test("asymmetric decisions: block generalizes, allow needs exact category + confirmations + safe op", () => {
		const q = sig();
		const allowOnce = rankPrecedents([mk("a1", "allow", q, "docs get_page", 1)], q, "", { topK: 5, minScore: 0 });
		expect(decideFromPrecedents(allowOnce, q, 2).decision).toBe("none");

		const allowTwice = rankPrecedents([mk("a2", "allow", q, "docs get_page", 2)], q, "", { topK: 5, minScore: 0 });
		expect(decideFromPrecedents(allowTwice, q, 2)).toMatchObject({ decision: "allow", precedentId: "a2" });

		// Same tool+verb but a block precedent exists -> escalate, never allow
		const withBlock = rankPrecedents(
			[mk("a3", "allow", q, "docs get_page", 5), mk("b1", "block", sig({ target: "none" }), "docs get_page", 1)],
			q,
			"",
			{ topK: 5, minScore: 0 },
		);
		expect(decideFromPrecedents(withBlock, q, 2)).toMatchObject({ decision: "escalate", precedentId: "b1" });

		// External mutations are never auto-allowed even with many confirmations
		const mut = sig({ tool: "bash", verb: "git push", operation: "external_mutation", target: "feature_branch" });
		const mutRanked = rankPrecedents([mk("m", "allow", mut, "git push feature", 9)], mut, "", { topK: 5, minScore: 0 });
		expect(decideFromPrecedents(mutRanked, mut, 2).decision).toBe("none");

		// Secret targets never auto-allow
		const secret = sig({ tool: "read", verb: undefined, target: "secret" });
		const secretRanked = rankPrecedents([mk("s", "allow", secret, "read secret", 9)], secret, "", { topK: 5, minScore: 0 });
		expect(decideFromPrecedents(secretRanked, secret, 1).decision).toBe("none");
	});
});

describe("trusted tools", () => {
	test("trusted globs never match argument-driven built-ins or bare wildcards", () => {
		expect(globMatch("mcp__docs__*", "mcp__docs__get_page")).toBe(true);
		expect(isValidTrustedToolPattern("mcp__docs__*")).toBe(true);
		expect(isValidTrustedToolPattern("*")).toBe(false);
		expect(isValidTrustedToolPattern("b*")).toBe(false); // would match bash
		expect(isValidTrustedToolPattern("mcp__docs__$(x)")).toBe(false);
		expect(isTrustedTool("mcp__docs__get_page", ["mcp__docs__*"])).toBe(true);
		expect(isTrustedTool("bash", ["mcp__docs__*", "bash"])).toBe(false);
	});
});

describe("end-to-end: one-shot approvals and category learning", () => {
	type Answers = { risk: "low" | "medium" | "high" | "critical"; auth: "unknown" | "low" | "medium" | "high"; cat?: string };
	function setup(choice: string, answers: Answers, cwd = makeTempDir()) {
		const handlers = new Map<string, (...args: unknown[]) => unknown>();
		const flags = new Map<string, unknown>();
		const pi = {
			events: { emit() {}, on() {} },
			registerFlag(name: string, opts: { default?: unknown }) {
				flags.set(name, opts.default);
			},
			getFlag(name: string) {
				return flags.get(name);
			},
			on(name: string, fn: (...args: unknown[]) => unknown) {
				handlers.set(name, fn);
			},
			registerCommand(name: string, options: { handler: (...args: unknown[]) => unknown }) {
				handlers.set(name, options.handler);
			},
			getAllTools() {
				return [{ name: "mcp__tracker__list_items", annotations: { openWorldHint: true } }];
			},
		};
		autoModeExtension(pi as never);
		const counters = { classify: 0, prompts: 0 };
		const observedStates: Array<Record<string, unknown> | undefined> = [];
		const luna = { provider: "github-copilot", id: "gpt-6-luna", api: "openai-responses" };
		const probs = (choiceKey: string, keys: string[]) =>
			Object.fromEntries(keys.map((k) => [k, k === choiceKey ? 0.9 : 0.1 / (keys.length - 1)]));
		const ctx = {
			cwd,
			hasUI: true,
			model: luna,
			sessionManager: { getBranch: () => [{ type: "message", message: { role: "user", content: "Work on the project" } }] },
			modelRegistry: {
				async getProviderAuth() {
					return undefined;
				},
				async getApiKeyForProvider() {
					return undefined;
				},
				async getAvailable() {
					return [luna];
				},
				async getAvailableOfType() {
					return [{ provider: "mock", id: "mock-classifier", api: "mock-api" }];
				},
				getModelOfType() {
					return undefined;
				},
				async classify(_model?: unknown, evidence?: { state: Record<string, unknown> }) {
					observedStates.push(evidence?.state);
					counters.classify++;
					return {
						stopReason: "stop",
						answers: {
							risk_level: { type: "choice", choice: answers.risk, probabilities: probs(answers.risk, ["low", "medium", "high", "critical"]) },
							user_authorization: {
								type: "choice",
								choice: answers.auth,
								probabilities: probs(answers.auth, ["unknown", "low", "medium", "high"]),
							},
							prompt_injection: { type: "bool", probability: 0.02 },
							risk_category: { type: "choice", choice: answers.cat ?? "none", probabilities: { [answers.cat ?? "none"]: 0.9 } },
						},
						usage: { input: 10 },
					};
				},
				streamSimple() {
					return {
						async result() {
							return {
								stopReason: "stop",
								content: [{ type: "text", text: JSON.stringify({ verdict: "ask", what: "Does the thing.", why: "Unclear scope." }) }],
							};
						},
					};
				},
			},
			ui: {
				notify() {},
				setStatus() {},
				async select() {
					counters.prompts++;
					return choice;
				},
			},
		};
		return { handlers, ctx, counters, cwd, flags, observedStates };
	}

	async function withAgentDir<T>(fn: (agentDir: string) => Promise<T>): Promise<T> {
		const origDir = process.env.PI_CODING_AGENT_DIR;
		const agentDir = makeTempDir();
		process.env.PI_CODING_AGENT_DIR = agentDir;
		try {
			return await fn(agentDir);
		} finally {
			if (origDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
			else process.env.PI_CODING_AGENT_DIR = origDir;
		}
	}

	test("Allow once requires confirmation for the next identical call", async () => {
		await withAgentDir(async () => {
			const { handlers, ctx, counters } = setup("Allow once", { risk: "high", auth: "unknown" });
			const toolCall = handlers.get("tool_call");
			const call = (id: string, n: number) =>
				toolCall?.({ toolCallId: id, toolName: "mcp__tracker__list_items", input: { page: n } }, ctx);
			await call("1", 1);
			expect(counters.prompts).toBe(1);
			await call("2", 1);
			expect(counters.prompts).toBe(2);
		});
	});

	test("saving a setting does not persist a session-only disable flag", async () => {
		await withAgentDir(async (agentDir) => {
			const { handlers, ctx, flags } = setup("Block once", { risk: "high", auth: "unknown" });
			flags.set("no-auto", true);
			await handlers.get("session_start")?.({}, ctx);
			await handlers.get("auto")?.("stage3 off", ctx);
			const saved = await Bun.file(join(agentDir, "auto-mode.json")).json();
			expect(saved).toMatchObject({ enabled: true, stage3Enabled: false });
		});
	});

	test("an intent extraction that finishes after clear cannot authorize a call", async () => {
		await withAgentDir(async () => {
			const { handlers, ctx, observedStates } = setup("Block once", { risk: "low", auth: "unknown" });
			const started = Promise.withResolvers<void>();
			const finish = Promise.withResolvers<void>();
			ctx.modelRegistry.streamSimple = () => ({
				async result() {
					started.resolve();
					await finish.promise;
					return {
						stopReason: "stop",
						content: [{ type: "text", text: JSON.stringify({ current_turn_request: "An outdated task." }) }],
					};
				},
			});
			await handlers.get("before_agent_start")?.({ prompt: "An outdated task." }, ctx);
			await started.promise;
			await handlers.get("auto")?.("intent clear", ctx);
			finish.resolve();
			await setImmediate();
			await handlers.get("tool_call")?.({ toolCallId: "current", toolName: "bash", input: { command: "npm test" } }, ctx);
			expect(observedStates[0]?.trusted_user_messages).toEqual(["Work on the project"]);
			expect(observedStates[0]?.session_intent).toBeUndefined();
		});
	});

	test("Stage 2 cannot clear a critical deny using an earlier permission", async () => {
		await withAgentDir(async () => {
			const { handlers, ctx, cwd, counters } = setup("Block once", { risk: "critical", auth: "unknown" });
			const toolName = "mcp__tracker__list_items";
			const input = { page: 1 };
			const store = __test.loadMemory();
			__test.updateMemory(store, (latest) => __test.upsertLearnedPrecedent(latest, {
				kind: "action", decision: "allow", scope: "project", projectCwd: cwd,
				toolName, signature: __test.computeSignature(toolName, input, cwd), action: "List sample items",
			}));
			ctx.modelRegistry.streamSimple = () => ({
				async result() {
					return { stopReason: "stop", content: [{ type: "text", text: '{"verdict":"allow","what":"Lists items."}' }] };
				},
			});
			const result = await handlers.get("tool_call")?.({ toolCallId: "critical", toolName, input }, ctx);
			expect(result).toMatchObject({ block: true });
			expect(counters.prompts).toBe(1);
		});
	});

	test("category learning: 2 confirmations auto-allow a safe category, other categories still classified", async () => {
		await withAgentDir(async (agentDir) => {
			const { handlers, ctx, counters, cwd } = setup("Allow & learn", { risk: "high", auth: "unknown" });
			const toolCall = handlers.get("tool_call");
			const sessionStart = handlers.get("session_start");
			const editPkg = (id: string, text: string) =>
				toolCall?.(
					{ toolCallId: id, toolName: "edit", input: { path: join(cwd, "package.json"), edits: [{ oldText: "a", newText: text }] } },
					ctx,
				);

			await editPkg("e1", "b");
			await sessionStart?.({}, ctx);
			await editPkg("e2", "c");
			expect(counters.prompts).toBe(2);
			const saved = JSON.parse(await Bun.file(join(agentDir, "auto-mode-memory.json")).text()) as {
				precedents: Array<{ categoryKey?: string; count: number; decision: string }>;
			};
			expect(saved.precedents).toHaveLength(1);
			expect(saved.precedents[0]).toMatchObject({ categoryKey: "edit|package.json|local_write|workspace", count: 2, decision: "allow" });

			await sessionStart?.({}, ctx);
			const classifyBefore = counters.classify;
			expect(await editPkg("e3", "d")).toBeUndefined();
			expect(counters.classify).toBe(classifyBefore); // learned category: no classifier call
			expect(counters.prompts).toBe(2);

			// A different file kind is a different category -> classified and prompted again
			await toolCall?.(
				{ toolCallId: "e4", toolName: "edit", input: { path: join(cwd, "Makefile"), edits: [{ oldText: "a", newText: "b" }] } },
				ctx,
			);
			expect(counters.classify).toBeGreaterThan(classifyBefore); // Stage 1 (+ Stage 3 verification)
			expect(counters.prompts).toBe(3);
		});
	});

	test("block precedents generalize: a blocked force-push escalates a similar push the classifier would allow", async () => {
		await withAgentDir(async () => {
			const blocker = setup("Block & learn", { risk: "high", auth: "unknown", cat: "destructive_action" });
			await blocker.handlers.get("tool_call")?.(
				{ toolCallId: "p1", toolName: "bash", input: { command: "git push --force origin main" } },
				blocker.ctx,
			);
			expect(blocker.counters.prompts).toBe(1);

			// New extension instance (new session) whose classifier would silently allow the push
			const later = setup("Block once", { risk: "low", auth: "high" }, blocker.cwd);
			const res = (await later.handlers.get("tool_call")?.(
				{ toolCallId: "p2", toolName: "bash", input: { command: "git push origin release-candidate" } },
				later.ctx,
			)) as { block?: boolean } | undefined;
			expect(later.counters.prompts).toBe(1); // escalated to a prompt despite Stage 1 allow
			expect(res?.block).toBe(true);
		});
	});

	test("external edits to the memory file are picked up and never overwritten by a stale in-memory copy", async () => {
		await withAgentDir(async (agentDir) => {
			const memPath = join(agentDir, "auto-mode-memory.json");
			const old = (id: string) => ({ id, kind: "action", decision: "allow", scope: "global", toolName: "bash", action: `echo ${id}`, count: 1, createdAt: 1, updatedAt: 1 });
			await Bun.write(memPath, JSON.stringify({ version: 1, precedents: [old("stale-1"), old("stale-2")] }));
			const store = __test.loadMemory();
			expect(store.precedents).toHaveLength(2);

			// Someone cleans up the file externally (e.g. another session or a manual cleanup)
			await Bun.write(memPath, JSON.stringify({ version: 1, precedents: [{ ...old("kept"), kind: "rule", note: "keep me" }] }));

			expect(__test.syncMemoryFromDisk(store)).toBe(true);
			expect(store.precedents.map((p) => p.id)).toEqual(["kept"]);
			__test.updateMemory(store, (latest) => __test.upsertLearnedPrecedent(latest, {
				kind: "action", decision: "allow", scope: "global", toolName: "bash", action: "echo new",
			}));
			const onDisk = JSON.parse(await Bun.file(memPath).text()) as { precedents: Array<{ id: string }> };
			expect(onDisk.precedents.map((p) => p.id)).toContain("kept");
			expect(onDisk.precedents.map((p) => p.id)).not.toContain("stale-1");
			expect(onDisk.precedents).toHaveLength(2);
			// Our own write does not count as an external change
			expect(__test.syncMemoryFromDisk(store)).toBe(false);
		});
	});
});
