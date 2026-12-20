import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync } from "node:fs";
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
	signatureText,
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
		action: text,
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

	test("BM25 counts repeats but normalizes by all tokens and unique query terms", () => {
		const docs = ["alpha alpha other", "alpha", "", "alpha other other"];
		const scores = bm25Scores("alpha alpha missing", docs);
		expect(scores).toEqual(bm25Scores("alpha missing", docs));
		expect(scores[0]).toBeGreaterThan(scores[3]);
		expect(scores[1]).toBeGreaterThan(scores[3]);
		expect(scores[2]).toBe(0);
		expect(scores[0]).toBeLessThan(bm25Scores("alpha", docs)[0]);
		expect(bm25Scores("the and", docs)).toEqual([0, 0, 0, 0]);
	});

	test("scope checks are shared within a ranking, never across symlink changes", () => {
		const root = makeTempDir(), other = makeTempDir(), cwd = join(makeTempDir(), "project");
		symlinkSync(root, cwd, "dir");
		const store: Parameters<typeof __test.retrieveRankedPrecedents>[0] = {
			version: 1,
			precedents: ["a", "b"].map(id => ({
				...mk(id, "block", { tool: "docs", operation: "unknown", target: "unknown" }, "review docs"),
				kind: "action", scope: "project", projectCwd: root, createdAt: now,
			})),
		};
		const rank = () => __test.retrieveRankedPrecedents(store, cwd, "docs", "review docs", "").ranked;
		expect(rank()).toHaveLength(2);
		const child = join(cwd, "nested-project");
		mkdirSync(child);
		expect(__test.retrieveRankedPrecedents(store, child, "docs", "review docs", "").ranked).toHaveLength(0);
		unlinkSync(cwd);
		symlinkSync(other, cwd, "dir");
		expect(rank()).toHaveLength(0);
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

	test("an invalid persisted vector preserves lexical ranking and the learned block", () => {
		const query = sig();
		const precedent = mk("block", "block", query, "Ask before accessing this page.");
		const options = { topK: 2, minScore: 0, queryEmbedding: [1, 0], now };
		const lexical = rankPrecedents([precedent], query, "access this page", options);
		const damaged = { ...precedent, embedding: Float32Array.from([NaN, 0]) };
		const ranked = rankPrecedents([damaged], query, "access this page", options);
		expect(ranked[0]?.score).toBe(lexical[0]?.score);
		expect(ranked[0]?.semantic).toBeUndefined();
		expect(decideFromPrecedents(ranked, { toolName: query.tool, summary: precedent.action, cwd: "/workspace" }).decision).toBe("escalate");
	});

	test("persisted embeddings participate only when their source matches the query", () => {
		const tool = "mcp__fixture__list_notes";
		const action = "List the notes";
		const query: ActionSignature = { tool, operation: "unknown", target: "unknown" };
		const queryKey = `${signatureText(query)} ${action}`;
		const model = "gateway/model";
		const b64 = encodeVector([1, 0]);
		const precedent = (id: string, source?: string) => ({
			...mk(id, "block", undefined, action),
			kind: "rule" as const,
			note: action,
			scope: "global" as const,
			createdAt: now,
			embedding: { model, b64, source },
		});
		const store: Parameters<typeof __test.retrieveRankedPrecedents>[0] = {
			version: 1,
			precedents: [precedent("matching", "current"), precedent("other", "previous"), precedent("legacy")],
			runtime: {
				embeddingModel: model,
				queryEmbeddings: new Map([[queryKey, { model, source: "current", vector: Float32Array.from([1, 0]), requestId: 1 }]]),
				decodedEmbeddings: new Map(),
				topK: 3,
				minSimilarity: 0,
			},
		};
		const { ranked } = __test.retrieveRankedPrecedents(store, makeTempDir(), tool, action, "");
		const byId = Object.fromEntries(ranked.map(({ precedent, semantic }) => [precedent.id, semantic]));
		expect(byId).toEqual({ matching: 1, other: undefined, legacy: undefined });
	});

	test("learned allow is contextual; matching learned blocks still escalate", () => {
		const q = sig({ tool: "write", verb: ".ts", operation: "local_write", target: "workspace" });
		const allowed = mk("allow", "allow", q, "write an approved source file", 99);
		const options = { topK: 5, minScore: 0 };
		const rank = (items: ReturnType<typeof mk>[]) => rankPrecedents(items, q, "", options);
		expect(decideFromPrecedents(rank([allowed]), { toolName: q.tool, summary: allowed.action, cwd: "/workspace" }).decision).toBe("none");
		const block = mk("block", "block", q, "sensitive operation", 1);
		expect(decideFromPrecedents(rank([allowed, block]), { toolName: q.tool, summary: block.action, cwd: "/workspace" }))
			.toMatchObject({ decision: "escalate", precedentId: "block" });
		expect(decideFromPrecedents(rank([allowed, block]), { toolName: q.tool, summary: allowed.action, cwd: "/workspace" }).decision).toBe("none");
		expect(decideFromPrecedents([{ ...rank([block])[0], score: 0.8, precedent: { ...block, kind: "rule" } }],
			{ toolName: q.tool, summary: allowed.action, cwd: "/workspace" })).toMatchObject({ decision: "escalate", precedentId: "block" });
	});

	test("different file changes at the same path are saved and updated separately", () => {
		const store = { version: 1 as const, precedents: [] as Parameters<typeof __test.upsertLearnedPrecedent>[0]["precedents"] };
		const common = { kind: "action", scope: "project", projectCwd: "/workspace", toolName: "write", action: "write first.ts",
			signature: sig({ tool: "write", verb: ".ts", operation: "local_write", target: "workspace" }) } as const;
		const first = __test.upsertLearnedPrecedent(store, { ...common, fileChangeDigest: "first", decision: "block" });
		const second = __test.upsertLearnedPrecedent(store, { ...common, fileChangeDigest: "second", decision: "block" });
		expect(store.precedents.map(({ id }) => id)).toEqual([first.id, second.id]);
		__test.upsertLearnedPrecedent(store, { ...common, fileChangeDigest: "first", decision: "allow" });
		expect(second.decision).toBe("block");
		expect(first.decision).toBe("allow");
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
				getAvailable() {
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

	test("category learning: repeated approvals do not skip review of a new change", async () => {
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
			expect(saved.precedents).toHaveLength(2);
			for (const entry of saved.precedents) expect(entry).toMatchObject({
				categoryKey: "edit|package.json|local_write|workspace", count: 1, decision: "allow",
			});

			await sessionStart?.({}, ctx);
			const classifyBefore = counters.classify;
			expect(await editPkg("e3", "d")).toBeUndefined();
			expect(counters.classify).toBeGreaterThan(classifyBefore);
			expect(counters.prompts).toBe(3);

			// A different file kind is a different category -> classified and prompted again
			await toolCall?.(
				{ toolCallId: "e4", toolName: "edit", input: { path: join(cwd, "Makefile"), edits: [{ oldText: "a", newText: "b" }] } },
				ctx,
			);
			expect(counters.classify).toBeGreaterThan(classifyBefore); // Stage 1 (+ Stage 3 verification)
			expect(counters.prompts).toBe(4);
		});
	});

	test("a blocked force-push is context for a different push and still gates the original action", async () => {
		await withAgentDir(async () => {
			const blocker = setup("Block & learn", { risk: "high", auth: "unknown", cat: "destructive_action" });
			await blocker.handlers.get("tool_call")?.(
				{ toolCallId: "p1", toolName: "bash", input: { command: "git push --force origin main" } },
				blocker.ctx,
			);
			expect(blocker.counters.prompts).toBe(1);

			// A later session gets the precedent without inheriting a block on a different action.
			const later = setup("Block once", { risk: "low", auth: "high" }, blocker.cwd);
			const res = (await later.handlers.get("tool_call")?.(
				{ toolCallId: "p2", toolName: "bash", input: { command: "git push origin release-candidate" } },
				later.ctx,
			)) as { block?: boolean } | undefined;
			expect(later.counters.prompts).toBe(0);
			expect(res).toBeUndefined();
			expect(later.observedStates[0]?.learned_user_precedents).toContainEqual(expect.objectContaining({ decision: "block" }));
			const repeated = await later.handlers.get("tool_call")?.(
				{ toolCallId: "p3", toolName: "bash", input: { command: "git push --force origin main" } },
				later.ctx,
			);
			expect(later.counters.prompts).toBe(0);
			expect(repeated).toMatchObject({ block: true });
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
