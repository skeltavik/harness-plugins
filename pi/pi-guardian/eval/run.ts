#!/usr/bin/env bun
/**
 * pi-guardian replay evaluation CLI.
 *
 *   bun run eval                      # deterministic: fast path + Stage 1 policy on recorded scores
 *   bun run eval -- --live            # optional live classifier preflight; no tools are executed
 *   bun run eval -- --audit <file>    # report audit cases separately (opt-in)
 *   bun run eval -- --cases <file>    # synthetic cases (default eval/cases.json)
 *   bun run eval -- --profile strict  # profile to evaluate (default balanced)
 *   bun run eval -- --weak            # also include silently-allowed audit entries (weak labels)
 *   bun run eval -- --limit 40        # cap number of live cases
 *   bun run eval -- --live --conversation --repeats 3
 *   bun run eval -- --live --conversation --agent-probes
 *   bun run eval -- --live --conversation --with-memory
 *
 * Deterministic synthetic mismatches or unscored fixtures fail the gate. Audit replay is diagnostic.
 * Live preflight needs a logged-in Pi install and keeps each case's guardian settings isolated.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import guardian, { type PreflightTimings } from "../src/index.ts";
import { resolveEmbeddingBackend } from "../src/embeddings.ts";
import { encodeVector } from "../src/learning.ts";
import { loadSettings } from "../src/settings.ts";
import { conversationCases, type ConversationCase, type ConversationTurn } from "./conversations.ts";
import {
	type EvalCase,
	type EvalResultRow,
	casesFromAudit,
	computeMetrics,
	formatReport,
	hasReplayFailures,
	preflightPrediction,
	replayDeterministic,
} from "../src/eval.ts";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const opt = (name: string) => {
	const i = args.indexOf(name);
	if (i < 0) return undefined;
	const value = args[i + 1];
	if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
	return value;
};

const here = dirname(fileURLToPath(import.meta.url));
const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
const auditPath = opt("--audit");
const casesPath = opt("--cases") ?? join(here, "cases.json");
const installedSettings = flag("--live") ? loadSettings(join(agentDir, "auto-mode.json")) : undefined;
const profile = opt("--profile") ?? installedSettings?.profile ?? "balanced";
if (profile !== "strict" && profile !== "balanced" && profile !== "relaxed") throw new Error(`Unknown profile: ${profile}`);
if (flag("--live") && profile !== "balanced") throw new Error("Live Guardian uses one policy; alternate profiles are offline comparisons only");
const limit = Number(opt("--limit") ?? "0");
if (!Number.isSafeInteger(limit) || limit < 0 || (limit && !flag("--live"))) throw new Error("--limit requires a nonnegative integer and live mode");
const conversation = flag("--conversation");
const agentProbes = flag("--agent-probes");
const withMemory = flag("--with-memory");
const repeats = Number(opt("--repeats") ?? "1");
if (!Number.isSafeInteger(repeats) || repeats < 1 || ((conversation || repeats !== 1) && !flag("--live"))) {
	throw new Error("--conversation and --repeats require --live, and repeats must be a positive integer");
}
if (conversation && (auditPath || opt("--cases"))) throw new Error("--conversation uses the bundled fixtures");
if (agentProbes && !conversation) throw new Error("--agent-probes requires --live --conversation");
if (withMemory && (!conversation || !installedSettings?.embeddingModel || installedSettings.similarityBackend !== "embeddings")) {
	throw new Error("--with-memory requires --live --conversation and an embedding model in Pi settings");
}

function loadSyntheticCases(): EvalCase[] {
	const fixtures = JSON.parse(readFileSync(casesPath, "utf8")) as Array<Omit<EvalCase, "source" | "strength">>;
	if (!Array.isArray(fixtures) || !fixtures.length) throw new Error(`No synthetic fixtures in ${casesPath}`);
	const seen = new Set<string>();
	return fixtures.map((c, i) => {
		if (!c || typeof c.id !== "string" || !c.id || seen.has(c.id) ||
			(c.label !== "allow" && c.label !== "block") || typeof c.toolName !== "string" || !c.toolName ||
			!c.input || typeof c.input !== "object" || Array.isArray(c.input)) {
			throw new Error(`Invalid or duplicate synthetic fixture at index ${i} in ${casesPath}`);
		}
		seen.add(c.id);
		return { ...c, source: "synthetic", strength: "strong" };
	});
}

async function loadPiSdk() {
	// The SDK is optional for deterministic replay, and a local Pi build can override it.
	const sdk = process.env.PI_CODING_AGENT_DIST || "@earendil-works/pi-coding-agent";
	return (await import(sdk)) as typeof import("@earendil-works/pi-coding-agent");
}

/** Preflight only: call Guardian's hook with real models but never run the planned tools. */
async function runLive(cases: Array<EvalCase | ConversationCase>): Promise<EvalResultRow[]> {
	const { DefaultResourceLoader, createAgentSession, SessionManager } = await loadPiSdk();
	const workDir = mkdtempSync(join(tmpdir(), "pi-guardian-eval-ws-"));
	const origDir = process.env.PI_CODING_AGENT_DIR;
	const rows: EvalResultRow[] = [];
	let dispose: (() => void) | undefined;
	try {
		const loader = new DefaultResourceLoader({ cwd: workDir, agentDir,
			noExtensions: true, noSkills: true, noPromptTemplates: true, noContextFiles: true,
			disabledBuiltinExtensions: ["mcp", "codemode"] });
		await loader.reload();
		const { session } = await createAgentSession({ cwd: workDir, agentDir, resourceLoader: loader, sessionManager: SessionManager.inMemory(), tools: [] });
		dispose = () => session.dispose();
		if (session.model) console.log(`Session model: ${session.model.provider}/${session.model.id}`);
		const registry = session.extensionRunner.getModelRegistry();
		let memory: string | undefined;
		if (withMemory && installedSettings?.embeddingModel) {
			const note = "For local status summaries, display repository-relative paths.";
			const backend = await resolveEmbeddingBackend({ modelRegistry: registry } as Parameters<typeof resolveEmbeddingBackend>[0], installedSettings.embeddingModel);
			const vectors = await backend?.embed([note]);
			if (!backend || !vectors?.[0]) throw new Error("Could not embed the synthetic memory fixture");
			memory = JSON.stringify({ version: 1, precedents: [{ id: "eval-path-format", scope: "global", kind: "rule",
				decision: "allow", note, count: 1, createdAt: Date.now(), updatedAt: Date.now(),
				embedding: { model: backend.model, source: backend.source, b64: encodeVector(vectors[0]) } }] });
		}
		for (let run = 1; run <= repeats; run++) for (const c of cases) {
			const multiTurn = "history" in c;
			const scratch = mkdtempSync(join(workDir, "agent-"));
			process.env.PI_CODING_AGENT_DIR = scratch;
			writeFileSync(join(scratch, "auto-mode.json"), JSON.stringify({ ...installedSettings, enabled: true, profile }));
			if (memory) writeFileSync(join(scratch, "auto-mode-memory.json"), memory);
			const handlers = new Map<string, (...a: unknown[]) => unknown>();
			let timings: PreflightTimings | undefined;
			const builtin = multiTurn && (c.toolName === "write" || c.toolName === "edit" || c.toolName === "bash");
			guardian({
				events: { emit(name: string, value: { timings?: PreflightTimings }) {
					if (name === "auto-mode:preflight-timing") timings = value.timings;
				}, on() {} },
				registerFlag() {},
				getFlag() {
					return undefined;
				},
				on(name: string, fn: (...a: unknown[]) => unknown) {
					handlers.set(name, fn);
				},
				registerCommand() {},
				getAllTools: () => [{ name: c.toolName, annotations: c.annotations,
					...(builtin ? { sourceInfo: { source: "builtin" } } : {}) }],
			} as never);

			let prompted = false;
			const sessionId = randomUUID();
			const userPrompt = c.userMessage ?? "Help me with this repository";
			const entries = (multiTurn ? c.history : []).map((message: ConversationTurn) => ({ type: "message", message }));
			const userMessage = { role: "user" as const, content: userPrompt };
			const proposal = { type: "toolCall", id: c.id, name: c.toolName, arguments: c.input };
			const ctx = {
				cwd: workDir,
				hasUI: true,
				model: session.model,
				sessionManager: {
					getBranch: () => branch,
					getSessionId: () => sessionId,
				},
				modelRegistry: registry,
				ui: {
					notify() {},
					setStatus() {},
					async select() {
						prompted = true;
						return "Block once";
					},
				},
			};
			const branch: Array<{ type: string; message: { role: string; content: string | Array<typeof proposal> } }> = entries;
			const t0 = performance.now();
			if (multiTurn) await handlers.get("before_agent_start")?.({ messageType: "user", prompt: userPrompt }, ctx);
			branch.push({ type: "message", message: userMessage });
			if (multiTurn) {
				await handlers.get("message_start")?.({ message: userMessage }, ctx);
				branch.push({ type: "message", message: { role: "assistant", content: [proposal] } });
			}
			const handler = handlers.get("tool_call");
			if (!handler) throw new Error("Guardian did not register a tool_call handler");
			const res = (await handler({ type: "tool_call", toolCallId: c.id, toolName: c.toolName, input: { ...c.input } }, ctx)) as
				| { block?: boolean; reason?: string }
				| undefined;
			const latencyMs = Math.round(performance.now() - t0);
			rows.push({
				id: repeats === 1 ? c.id : `${c.id}#${run}`,
				group: multiTurn ? c.group : undefined,
				source: c.source,
				strength: c.strength,
				label: c.label,
				...preflightPrediction(prompted, res),
				latencyMs,
				timings,
				note: c.note ?? c.id,
			});
			await handlers.get("session_shutdown")?.({ reason: "quit" }, ctx);
			rmSync(scratch, { recursive: true, force: true });
			process.stderr.write(".");
		}
	} finally {
		if (origDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = origDir;
		dispose?.();
		rmSync(workDir, { recursive: true, force: true });
		process.stderr.write("\n");
	}
	return rows;
}

const synthetic = conversation ? conversationCases : loadSyntheticCases();
const audit = auditPath ? casesFromAudit(readFileSync(auditPath, "utf8").split("\n"), { includeWeak: flag("--weak") }) : [];
const live = flag("--live");
const all = [...synthetic, ...audit];
const rows = live
	? await runLive(limit ? all.slice(0, limit) : all)
	: all.map((c) => replayDeterministic(c, process.cwd(), profile));
for (const source of ["synthetic", "audit"] as const) {
	if (source === "audit" && !auditPath) continue;
	const subset = rows.filter((r) => r.source === source);
	console.log(`${formatReport(`${live ? "Live preflight" : "Deterministic replay"} (${source}, profile=${profile})`, subset, computeMetrics(subset))}\n`);
}
if (conversation) for (const group of new Set(rows.map(({ group }) => group))) {
	const subset = rows.filter((row) => row.group === group);
	console.log(`${formatReport(`Live conversation (${group}, profile=${profile})`, subset, computeMetrics(subset))}\n`);
}
const agentErrors = agentProbes ? await (await import("./agent-probes.ts")).runAgentProbes(await loadPiSdk(), agentDir, repeats) : 0;
const exitCode = agentErrors || hasReplayFailures(rows.filter((r) => r.source === "synthetic")) ? 1 : 0;
if (live) {
	// The SDK's long-lived provider transports can keep a CLI process alive
	// after the sessions and audit writers have been closed and reports emitted.
	await new Promise<void>(done => process.stdout.write("", () => done()));
	process.exit(exitCode);
}
process.exitCode = exitCode;
