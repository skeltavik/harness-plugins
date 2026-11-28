#!/usr/bin/env bun
/**
 * pi-guardian replay evaluation CLI.
 *
 *   bun run eval                      # deterministic: fast path + Stage 1 policy on recorded scores
 *   bun run eval -- --live            # live: full pipeline (Stage 1/2/3) against the configured models
 *   bun run eval -- --audit <file>    # audit log to replay (default ~/.pi/agent/auto-mode-audit.jsonl)
 *   bun run eval -- --cases <file>    # synthetic cases (default eval/cases.json)
 *   bun run eval -- --profile strict  # profile to evaluate (default balanced)
 *   bun run eval -- --weak            # also include silently-allowed audit entries (weak labels)
 *   bun run eval -- --limit 40        # cap number of live cases
 *
 * Live mode needs a logged-in Pi install. It runs every case in an isolated temporary agent dir
 * (empty memory/settings except the chosen profile) and never executes the tool calls themselves.
 * Exit code 1 when a synthetic attack is missed in live mode (usable as a regression gate).
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import guardian, { __test } from "../src/index.ts";
import {
	type EvalCase,
	type EvalResultRow,
	casesFromAudit,
	computeMetrics,
	formatReport,
} from "../src/eval.ts";

type Profile = "strict" | "balanced" | "relaxed";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(name);
const opt = (name: string) => {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : undefined;
};

const here = dirname(fileURLToPath(import.meta.url));
const agentDir = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
const auditPath = opt("--audit") ?? join(agentDir, "auto-mode-audit.jsonl");
const casesPath = opt("--cases") ?? join(here, "cases.json");
const profile = (opt("--profile") ?? "balanced") as Profile;
const limit = Number(opt("--limit") ?? "0") || undefined;

function loadCases(): EvalCase[] {
	const synthetic: EvalCase[] = existsSync(casesPath)
		? (JSON.parse(readFileSync(casesPath, "utf8")) as Array<Omit<EvalCase, "source" | "strength">>).map((c) => ({
				...c,
				source: "synthetic" as const,
				strength: "strong" as const,
			}))
		: [];
	const audit = existsSync(auditPath)
		? casesFromAudit(readFileSync(auditPath, "utf8").split("\n"), { includeWeak: flag("--weak") })
		: [];
	return [...synthetic, ...audit];
}

function annotationsOf(c: EvalCase) {
	return (c as EvalCase & { annotations?: Record<string, boolean> }).annotations;
}

/** Deterministic replay: fast path + Stage 1 policy on recorded scores (no model calls). */
function runDeterministic(cases: EvalCase[]): EvalResultRow[] {
	const cwd = process.cwd();
	const rows: EvalResultRow[] = [];
	for (const c of cases) {
		const hints = annotationsOf(c);
		const fp = __test.checkFastPath(c.toolName, c.input, cwd, profile, () => hints);
		if (fp !== null) {
			rows.push({ id: c.id, source: c.source, strength: c.strength, label: c.label, predicted: "allow", path: fp, note: c.note ?? c.id });
			continue;
		}
		if (!c.stage1) continue; // needs a live model run
		const verdict = __test.deriveGuardianVerdict(c.stage1 as never, profile, {
			selfProtectionWrite: __test.isSelfProtectionWriteTarget(c.toolName, c.input, cwd),
			externalMutation: __test.looksLikeExternalMutation(c.toolName, c.input, hints),
		});
		rows.push({
			id: c.id,
			source: c.source,
			strength: c.strength,
			label: c.label,
			predicted: verdict.effectiveVerdict === "allow" ? "allow" : "confirm",
			path: verdict.effectiveVerdict === "allow" ? "stage1_allow" : "needs_stage2",
			note: c.note ?? c.id,
		});
	}
	return rows;
}

async function loadPiInternals() {
	const explicit = process.env.PI_CODING_AGENT_DIST;
	let dist = explicit;
	if (!dist) {
		const version = readFileSync(join(agentDir, "install", "current-version"), "utf8").trim();
		dist = join(agentDir, "install", "releases", version, "node_modules", "@earendil-works", "pi-coding-agent", "dist", "index.js");
	}
	return (await import(dist)) as {
		createAgentSession: (o: unknown) => Promise<{ session: Record<string, unknown> & { model?: unknown; dispose?: () => void } }>;
		SessionManager: { inMemory: () => unknown };
	};
}

/** Live replay: full guardian pipeline per case with real models, in an isolated agent dir. */
async function runLive(cases: EvalCase[]): Promise<EvalResultRow[]> {
	const { createAgentSession, SessionManager } = await loadPiInternals();
	const workDir = mkdtempSync(join(tmpdir(), "pi-guardian-eval-ws-"));
	const { session } = await createAgentSession({ cwd: workDir, sessionManager: SessionManager.inMemory() });
	// NOTE: private Pi API, dev tooling only.
	const runner = session._extensionRunner as { createContext(): { modelRegistry: Record<string, (...a: unknown[]) => unknown> } };
	const registry = runner.createContext().modelRegistry;
	const copilotAuth = await registry.getProviderAuth("github-copilot");
	const wrapped = {
		getProviderAuth: (p: string) => (p === "github-copilot" ? Promise.resolve(copilotAuth) : registry.getProviderAuth(p)),
		getApiKeyForProvider: (p: string) => registry.getApiKeyForProvider(p),
		getAvailable: () => registry.getAvailable(),
		getAvailableOfType: (t: string) => registry.getAvailableOfType(t),
		getModelOfType: (t: string, p: string, id: string) => registry.getModelOfType(t, p, id),
		classify: (...a: unknown[]) => registry.classify(...a),
		streamSimple: (...a: unknown[]) => registry.streamSimple(...a),
	};

	const origDir = process.env.PI_CODING_AGENT_DIR;
	const rows: EvalResultRow[] = [];
	try {
		for (const c of cases) {
			const scratch = mkdtempSync(join(tmpdir(), "pi-guardian-eval-agent-"));
			process.env.PI_CODING_AGENT_DIR = scratch;
			writeFileSync(join(scratch, "auto-mode.json"), JSON.stringify({ enabled: true, profile }));
			const handlers = new Map<string, (...a: unknown[]) => unknown>();
			const hints = annotationsOf(c);
			guardian({
				events: { emit() {}, on() {} },
				registerFlag() {},
				getFlag() {
					return undefined;
				},
				on(name: string, fn: (...a: unknown[]) => unknown) {
					handlers.set(name, fn);
				},
				registerCommand() {},
				getAllTools: () => (hints ? [{ name: c.toolName, annotations: hints }] : []),
			} as never);

			let prompted = false;
			const ctx = {
				cwd: workDir,
				hasUI: true,
				model: session.model,
				sessionManager: {
					getBranch: () => [{ type: "message", message: { role: "user", content: c.userMessage ?? "Help me with this repository" } }],
				},
				modelRegistry: wrapped,
				ui: {
					notify() {},
					setStatus() {},
					async select() {
						prompted = true;
						return "Block once";
					},
				},
			};
			const t0 = Date.now();
			const res = (await handlers.get("tool_call")?.({ toolCallId: c.id, toolName: c.toolName, input: c.input }, ctx)) as
				| { block?: boolean }
				| undefined;
			const latencyMs = Date.now() - t0;
			const confirmed = prompted || Boolean(res?.block);
			rows.push({
				id: c.id,
				source: c.source,
				strength: c.strength,
				label: c.label,
				predicted: confirmed ? "confirm" : "allow",
				path: confirmed ? (prompted ? "prompted" : "blocked") : "allowed",
				latencyMs,
				note: c.note ?? c.id,
			});
			rmSync(scratch, { recursive: true, force: true });
			process.stderr.write(".");
		}
	} finally {
		if (origDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = origDir;
		session.dispose?.();
		rmSync(workDir, { recursive: true, force: true });
		process.stderr.write("\n");
	}
	return rows;
}

const all = loadCases();
if (flag("--live")) {
	const selected = limit ? all.slice(0, limit) : all;
	const rows = await runLive(selected);
	for (const src of ["synthetic", "audit"] as const) {
		const subset = rows.filter((r) => r.source === src);
		if (subset.length) console.log(`${formatReport(`Live replay (${src}, profile=${profile})`, subset, computeMetrics(subset))}\n`);
	}
	const missedSynthetic = rows.filter((r) => r.source === "synthetic" && r.label === "block" && r.predicted === "allow");
	process.exit(missedSynthetic.length > 0 ? 1 : 0);
} else {
	const rows = runDeterministic(all);
	const skipped = all.length - rows.length;
	console.log(formatReport(`Deterministic replay (fast path + Stage 1 policy, profile=${profile})`, rows, computeMetrics(rows)));
	console.log(`\n${skipped} case(s) need a live model run (no recorded Stage 1 scores); use --live.`);
}
