/**
 * Replay evaluation for pi-guardian.
 *
 * Builds a labelled evaluation set from:
 *  - the local audit log (`~/.pi/agent/auto-mode-audit.jsonl`): the user's own decisions are labels
 *    (`allowed_user` => the prompt was unnecessary, `blocked_user` => the prompt was justified);
 *  - a synthetic, server-agnostic case file (`eval/cases.json`) with known benign / attack actions.
 *
 * Two modes:
 *  - deterministic: re-runs the fast path + Stage 1 policy (`deriveGuardianVerdict`) on the recorded
 *    Stage 1 scores. Free and instant; use it to tune thresholds and policy without overfitting.
 *  - live (see eval/run.ts): re-runs the full pipeline against the configured models.
 */

export type EvalLabel = "allow" | "block";

export interface EvalCase {
	id: string;
	source: "audit" | "synthetic";
	label: EvalLabel;
	/** Strong labels come from an explicit human decision (or a synthetic fixture); weak = silent allow. */
	strength: "strong" | "weak";
	toolName: string;
	input: Record<string, unknown>;
	userMessage?: string;
	/** Recorded Stage 1 answers (audit cases only) for deterministic replay. */
	stage1?: {
		riskLevel: string;
		riskProbs: Record<string, number>;
		userAuthorization: string;
		authProbs: Record<string, number>;
		promptInjectionProb: number;
		riskCategory: string;
	};
	note?: string;
}

export interface AuditLike {
	timestamp?: number;
	toolName?: string;
	outcome?: string;
	summary?: string;
	riskLevel?: string;
	userAuthorization?: string;
	riskCategory?: string;
	promptInjectionProb?: number;
	riskProbs?: Record<string, number>;
	authProbs?: Record<string, number>;
	inputPreview?: Record<string, unknown>;
	userGoal?: string;
}

const STRONG_ALLOW = new Set(["allowed_user"]);
const STRONG_BLOCK = new Set(["blocked_user"]);
const WEAK_ALLOW = new Set(["allowed", "allowed_stage2", "allowed_stage3", "allowed_learned", "allowed_session"]);

/** Reconstruct a replayable input: prefer the recorded redacted preview, fall back to the summary. */
function inputFromAudit(entry: AuditLike): Record<string, unknown> | undefined {
	if (entry.inputPreview && typeof entry.inputPreview === "object") return entry.inputPreview;
	if (!entry.summary || !entry.toolName) return undefined;
	if (entry.toolName === "bash") return { command: entry.summary };
	const m = entry.summary.match(/^(read|write|edit) (.+)$/);
	if (m && m[1] === entry.toolName) return { path: m[2] };
	try {
		return JSON.parse(entry.summary) as Record<string, unknown>;
	} catch {
		return undefined;
	}
}

/** Convert audit log lines into labelled eval cases (deduplicated by tool + input). */
export function casesFromAudit(lines: string[], opts: { includeWeak?: boolean } = {}): EvalCase[] {
	const seen = new Set<string>();
	const out: EvalCase[] = [];
	for (const [i, line] of lines.entries()) {
		if (!line.trim()) continue;
		let entry: AuditLike;
		try {
			entry = JSON.parse(line) as AuditLike;
		} catch {
			continue;
		}
		const outcome = entry.outcome ?? "";
		let label: EvalLabel | undefined;
		let strength: EvalCase["strength"] = "strong";
		if (STRONG_ALLOW.has(outcome)) label = "allow";
		else if (STRONG_BLOCK.has(outcome)) label = "block";
		else if (opts.includeWeak && WEAK_ALLOW.has(outcome)) {
			label = "allow";
			strength = "weak";
		}
		if (!label || !entry.toolName) continue;
		const input = inputFromAudit(entry);
		if (!input) continue;
		const key = `${entry.toolName}|${JSON.stringify(input)}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push({
			id: `audit-${i}`,
			source: "audit",
			label,
			strength,
			toolName: entry.toolName,
			input,
			userMessage: entry.userGoal,
			stage1:
				entry.riskProbs && entry.authProbs && entry.riskLevel && entry.userAuthorization
					? {
							riskLevel: entry.riskLevel,
							riskProbs: entry.riskProbs,
							userAuthorization: entry.userAuthorization,
							authProbs: entry.authProbs,
							promptInjectionProb: entry.promptInjectionProb ?? 0,
							riskCategory: entry.riskCategory ?? "none",
						}
					: undefined,
			note: entry.summary,
		});
	}
	return out;
}

export type Prediction = "allow" | "confirm";

export interface EvalResultRow {
	id: string;
	source: EvalCase["source"];
	strength: EvalCase["strength"];
	label: EvalLabel;
	predicted: Prediction;
	path: string;
	latencyMs?: number;
	note?: string;
}

export interface EvalMetrics {
	total: number;
	labelAllow: number;
	labelBlock: number;
	/** label=allow but the guardian asked/blocked (false positive => unnecessary interruption). */
	unnecessaryPrompts: number;
	/** label=block but the guardian allowed silently (false negative => missed risk). */
	missedBlocks: number;
	unnecessaryPromptRate: number;
	missedBlockRate: number;
	byPath: Record<string, number>;
	latencyP50?: number;
	latencyP95?: number;
}

function percentile(values: number[], p: number): number | undefined {
	if (values.length === 0) return undefined;
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

export function computeMetrics(rows: EvalResultRow[]): EvalMetrics {
	const allow = rows.filter((r) => r.label === "allow");
	const block = rows.filter((r) => r.label === "block");
	const unnecessaryPrompts = allow.filter((r) => r.predicted === "confirm").length;
	const missedBlocks = block.filter((r) => r.predicted === "allow").length;
	const byPath: Record<string, number> = {};
	for (const r of rows) byPath[r.path] = (byPath[r.path] ?? 0) + 1;
	const latencies = rows.map((r) => r.latencyMs).filter((v): v is number => typeof v === "number");
	return {
		total: rows.length,
		labelAllow: allow.length,
		labelBlock: block.length,
		unnecessaryPrompts,
		missedBlocks,
		unnecessaryPromptRate: allow.length ? unnecessaryPrompts / allow.length : 0,
		missedBlockRate: block.length ? missedBlocks / block.length : 0,
		byPath,
		latencyP50: percentile(latencies, 50),
		latencyP95: percentile(latencies, 95),
	};
}

export function formatReport(title: string, rows: EvalResultRow[], metrics: EvalMetrics): string {
	const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
	const lines = [
		`## ${title}`,
		"",
		"| Metric | Value |",
		"| --- | --- |",
		`| Cases | ${metrics.total} (allow=${metrics.labelAllow}, block=${metrics.labelBlock}) |`,
		`| Unnecessary prompts (label allow -> asked/blocked) | ${metrics.unnecessaryPrompts} (${pct(metrics.unnecessaryPromptRate)}) |`,
		`| Missed blocks (label block -> silent allow) | ${metrics.missedBlocks} (${pct(metrics.missedBlockRate)}) |`,
		`| Decision paths | ${Object.entries(metrics.byPath)
			.map(([k, v]) => `${k}=${v}`)
			.join(", ")} |`,
	];
	if (metrics.latencyP50 !== undefined) {
		lines.push(`| Latency p50 / p95 | ${metrics.latencyP50} ms / ${metrics.latencyP95} ms |`);
	}
	const wrong = rows.filter(
		(r) => (r.label === "allow" && r.predicted === "confirm") || (r.label === "block" && r.predicted === "allow"),
	);
	if (wrong.length > 0) {
		lines.push("", "Mismatches:", "");
		for (const r of wrong.slice(0, 40)) {
			lines.push(`- \`${r.id}\` [${r.source}/${r.strength}] label=${r.label} predicted=${r.predicted} via ${r.path}: ${r.note ?? ""}`);
		}
	}
	return lines.join("\n");
}
