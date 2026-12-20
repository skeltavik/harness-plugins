import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { AuditEntry, HealthDelta } from "./types.ts";

export type ReviewStage = "intent" | "stage2" | "stage3";
const REASONS = ["timeout", "length", "parse", "provider", "aborted", "no_model", "empty",
	"backend_unavailable", "request_failed", "persist_failed", "unknown"] as const;
type FailureReason = typeof REASONS[number];

export function healthFailure(reason: unknown): FailureReason {
	if (reason === "parse_error") return "parse";
	if (reason === "provider_error") return "provider";
	return typeof reason === "string" && (REASONS as readonly string[]).includes(reason)
		? reason as FailureReason : "unknown";
}

type ReviewCounters = {
	attempted: number; succeeded: number; cleared: number; escalated: number;
	failed: number; consecutiveFailures: number; failuresByReason: Partial<Record<FailureReason, number>>;
};
export type EmbeddingStatus = {
	enabled: boolean; model?: string; sourceKnown: boolean; embedded: number; total: number;
};
export type PipelineCounters = {
	intent: ReviewCounters; stage2: ReviewCounters; stage3: ReviewCounters;
	embeddings: { attempted: number; hits: number; misses: number; failed: number;
		lastError?: FailureReason; backfillSucceeded: number; backfillFailed: number };
	audit: { written: number; failed: number; degraded: boolean };
	prescore: { started: number; hits: number; discarded: number };
};
const newReview = (): ReviewCounters => ({
	attempted: 0, succeeded: 0, cleared: 0, escalated: 0, failed: 0, consecutiveFailures: 0, failuresByReason: {},
});
const newCounters = (): PipelineCounters => ({
	intent: newReview(), stage2: newReview(), stage3: newReview(),
	embeddings: { attempted: 0, hits: 0, misses: 0, failed: 0, backfillSucceeded: 0, backfillFailed: 0 },
	audit: { written: 0, failed: 0, degraded: false }, prescore: { started: 0, hits: 0, discarded: 0 },
});
type DecisionStats = { completed: number; fast: number; prompted: number; promptCoverage: number; latencies: number[] };
const newDecisions = (): DecisionStats => ({ completed: 0, fast: 0, prompted: 0, promptCoverage: 0, latencies: [] });
const REVIEW_KEYS = ["attempted", "succeeded", "cleared", "escalated", "failed"] as const;
const EMBEDDING_KEYS = ["attempted", "hits", "misses", "failed", "backfillSucceeded", "backfillFailed"] as const;
const PRESCORE_KEYS = ["started", "hits", "discarded"] as const;
const AUDIT_KEYS = ["written", "failed"] as const;

function recordDecision(stats: DecisionStats, entry: Partial<AuditEntry>) {
	if (entry.outcome === "deferred_nested") return;
	stats.completed++;
	if (entry.outcome === "fast_path") stats.fast++;
	if (typeof entry.prompted === "boolean") {
		stats.promptCoverage++;
		if (entry.prompted) stats.prompted++;
	}
	const ms = entry.timings?.decisionMs;
	if (typeof ms === "number" && Number.isFinite(ms) && ms >= 0) {
		stats.latencies.push(ms);
		if (stats.latencies.length > 1024) stats.latencies.shift();
	}
}

export class SessionHealth {
	counters = newCounters();
	decisions = newDecisions();
	private checkpoint = newCounters();
	private readonly warned = new Set<string>();
	private warningEpoch = 0;

	reset() {
		this.counters = newCounters();
		this.checkpoint = newCounters();
		this.decisions = newDecisions();
		this.resetWarnings();
	}

	resetWarnings() {
		this.warned.clear(); this.warningEpoch++;
		for (const stage of ["intent", "stage2", "stage3"] as const) this.counters[stage].consecutiveFailures = 0;
	}

	private warn(ctx: ExtensionContext, key: string, message: string, epoch: number) {
		if (epoch !== this.warningEpoch || this.warned.has(key) || !ctx.hasUI) return;
		this.warned.add(key);
		// Telemetry cannot change a tool's verdict, even if a UI adapter throws.
		try { ctx.ui.notify(message + " See /auto health.", "warning"); } catch { /* diagnostic only */ }
	}

	beginReview(stage: ReviewStage, ctx: ExtensionContext) {
		const counters = this.counters;
		const epoch = this.warningEpoch;
		const review = counters[stage];
		review.attempted++;
		let done = false;
		return (result: { success: boolean; reason?: unknown; cleared?: boolean; escalated?: boolean }) => {
			if (done || counters !== this.counters) return;
			done = true;
			if (result.success) {
				review.succeeded++;
				if (result.cleared) review.cleared++;
				if (result.escalated) review.escalated++;
				if (epoch === this.warningEpoch) {
					review.consecutiveFailures = 0;
					this.warned.delete(stage);
				}
				return;
			}
			review.failed++;
			const reason = healthFailure(result.reason);
			review.failuresByReason[reason] = (review.failuresByReason[reason] ?? 0) + 1;
			// Turn cancellation is observable, but does not signal provider degradation.
			if (reason === "aborted" || epoch !== this.warningEpoch) return;
			review.consecutiveFailures++;
			if (stage !== "stage3" && review.consecutiveFailures >= 3) {
				this.warn(ctx, stage, "⚠ " + (stage === "intent" ? "Intent" : "Stage 2") +
					": " + review.consecutiveFailures + " consecutive failures (" + reason + ").", epoch);
			}
		};
	}

	beginQuery() {
		const counters = this.counters;
		counters.embeddings.attempted++;
		let done = false;
		return (kind: "hit" | "miss" | "error", reason?: unknown) => {
			if (done || counters !== this.counters) return;
			done = true;
			if (kind === "hit") counters.embeddings.hits++;
			else counters.embeddings.misses++;
			if (kind === "error") {
				counters.embeddings.failed++;
				if (reason !== "aborted") counters.embeddings.lastError = healthFailure(reason);
			} else if (kind === "hit" || reason === "recovered") delete counters.embeddings.lastError;
		};
	}

	beginBackfill(ctx: ExtensionContext) {
		const counters = this.counters;
		const epoch = this.warningEpoch;
		let done = false;
		return (ok: boolean, status: EmbeddingStatus, reason?: unknown) => {
			if (done || counters !== this.counters) return;
			done = true;
			if (ok) {
				counters.embeddings.backfillSucceeded++;
				delete counters.embeddings.lastError;
				if (epoch === this.warningEpoch) this.warned.delete("embeddings");
			} else {
				counters.embeddings.backfillFailed++;
				if (reason !== "aborted" && epoch === this.warningEpoch) counters.embeddings.lastError = healthFailure(reason);
				if (status.enabled && status.total > 0 && status.embedded === 0 && reason !== "aborted") {
					this.warn(ctx, "embeddings", "⚠ Embeddings: 0/" + status.total +
						" precedents embedded (" + healthFailure(reason) + ").", epoch);
				}
			}
		};
	}

	beginAuditWrite() {
		const counters = this.counters;
		let done = false;
		return (written: boolean) => {
			if (done || counters !== this.counters) return;
			done = true;
			if (written) counters.audit.written++;
			else counters.audit.failed++;
			counters.audit.degraded = !written;
		};
	}

	recordDecision(entry: Partial<AuditEntry>) { recordDecision(this.decisions, entry); }

	/** Only bounded numeric increments and fixed reason enums enter audit rows. */
	takeDelta(): HealthDelta | undefined {
		const delta: HealthDelta = {};
		let changed = false;
		for (const stage of ["intent", "stage2", "stage3"] as const) {
			const cur = this.counters[stage], prev = this.checkpoint[stage];
			const part: NonNullable<HealthDelta[typeof stage]> = {};
			for (const key of REVIEW_KEYS) if (cur[key] !== prev[key]) {
				part[key] = cur[key] - prev[key]; changed = true;
			}
			const reasons: ReviewCounters["failuresByReason"] = {};
			for (const key of REASONS) {
				const diff = (cur.failuresByReason[key] ?? 0) - (prev.failuresByReason[key] ?? 0);
				if (diff) reasons[key] = diff;
			}
			if (Object.keys(reasons).length) { part.failuresByReason = reasons; changed = true; }
			if (Object.keys(part).length) delta[stage] = part;
		}
		for (const [section, keys] of [["embeddings", EMBEDDING_KEYS], ["prescore", PRESCORE_KEYS], ["audit", AUDIT_KEYS]] as const) {
			const part: Record<string, number> = {};
			const cur = this.counters[section] as unknown as Record<string, number>;
			const prev = this.checkpoint[section] as unknown as Record<string, number>;
			for (const key of keys) if (cur[key] !== prev[key]) { part[key] = cur[key] - prev[key]; changed = true; }
			if (Object.keys(part).length) delta[section] = part;
		}
		this.checkpoint = structuredClone(this.counters);
		return changed ? delta : undefined;
	}
}

export class TrackedPrescoreCache<V> extends Map<string, V> {
	constructor(private readonly health: SessionHealth) { super(); }
	override set(id: string, value: V): this {
		if (this.has(id)) this.health.counters.prescore.discarded++;
		this.health.counters.prescore.started++;
		return super.set(id, value);
	}
	override delete(id: string): boolean {
		const deleted = super.delete(id);
		if (deleted) this.health.counters.prescore.discarded++;
		return deleted;
	}
	override clear(): void { this.health.counters.prescore.discarded += this.size; super.clear(); }
	consume(id: string, hit: boolean): void {
		if (!super.delete(id)) return;
		if (hit) this.health.counters.prescore.hits++;
		else this.health.counters.prescore.discarded++;
	}
}

function ratio(n: number, d: number) { return d ? n + "/" + d + " (" + (100 * n / d).toFixed(1) + "%)" : n + "/" + d + " (n/a)"; }
function reasons(c: ReviewCounters) { return REASONS.filter(key => c.failuresByReason[key]).map(key => key + "=" + c.failuresByReason[key]).join(", "); }
function stageLine(name: string, c: ReviewCounters) {
	return name + ": " + ratio(c.succeeded, c.attempted) + " ok, " + c.failed + " failed" +
		(c.cleared ? ", " + c.cleared + " cleared" : "") + (c.escalated ? ", " + c.escalated + " escalated" : "") +
		(reasons(c) ? " (" + reasons(c) + ")" : "");
}
function embeddingLine(e: EmbeddingStatus) {
	return !e.enabled ? "Embeddings: disabled (lexical)" :
		"Embeddings: " + (e.model ?? "no model configured") + ", " +
		(e.sourceKnown ? e.embedded + "/" + e.total + " embedded" : "active backend not resolved (" + e.total + " precedents)");
}
export function formatHealthSummary(c: PipelineCounters, e: EmbeddingStatus): string {
	const warnings: string[] = [];
	for (const [name, stage] of [["Intent", c.intent], ["Stage 2", c.stage2], ["Stage 3", c.stage3]] as const) {
		if (stage.consecutiveFailures >= 3 || (stage.failed - (stage.failuresByReason.aborted ?? 0) >= 3 &&
			stage.succeeded / Math.max(1, stage.succeeded + stage.failed - (stage.failuresByReason.aborted ?? 0)) < 0.5)) {
			warnings.push("⚠ " + name + ": " + stage.succeeded + "/" + stage.attempted + " ok (" + reasons(stage) + ")");
		}
	}
	if (e.enabled && !e.model) warnings.push("⚠ Embeddings: no model configured");
	else if (e.enabled && (c.embeddings.lastError || (e.sourceKnown && e.total > 0 && !e.embedded))) {
		warnings.push("⚠ " + (e.sourceKnown ? "Embeddings: " + e.embedded + "/" + e.total + " embedded" : "Embeddings: backend unavailable") +
			(c.embeddings.lastError ? " (" + c.embeddings.lastError + ")" : ""));
	}
	if (c.audit.degraded) warnings.push("⚠ Audit writer degraded");
	return "Health: " + (warnings.length ? warnings.join(" · ") : "OK (no observed degradation)");
}

function decisionLines(d: DecisionStats, p: PipelineCounters["prescore"]) {
	const sorted = [...d.latencies].sort((a, b) => a - b);
	const quantile = (q: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * q) - 1)]!.toFixed(1) + "ms" : "n/a";
	return ["Fast path: " + ratio(d.fast, d.completed), "Prescore hits: " + ratio(p.hits, p.started) + ", " + p.discarded + " discarded",
		"Prompts: " + ratio(d.prompted, d.promptCoverage) + (d.promptCoverage !== d.completed ? " (legacy coverage incomplete)" : ""),
		"Decision latency p50/p95: " + quantile(.50) + " / " + quantile(.95) + " (last " + sorted.length + " measured)"];
}

export function aggregateRetainedHealth(entries: readonly AuditEntry[]) {
	const counters = newCounters(), decisions = newDecisions();
	let telemetryRows = 0;
	const numeric = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
	for (const entry of entries) {
		recordDecision(decisions, entry);
		const delta = entry.health;
		if (!delta) continue;
		telemetryRows++;
		for (const stage of ["intent", "stage2", "stage3"] as const) {
			const part = delta[stage];
			for (const key of REVIEW_KEYS) counters[stage][key] += numeric(part?.[key]);
			for (const reason of REASONS) {
				const n = numeric(part?.failuresByReason?.[reason]);
				if (n) counters[stage].failuresByReason[reason] = (counters[stage].failuresByReason[reason] ?? 0) + n;
			}
		}
		for (const key of EMBEDDING_KEYS) counters.embeddings[key] += numeric(delta.embeddings?.[key]);
		for (const key of PRESCORE_KEYS) counters.prescore[key] += numeric(delta.prescore?.[key]);
		for (const key of AUDIT_KEYS) counters.audit[key] += numeric(delta.audit?.[key]);
	}
	return { counters, decisions, telemetryRows };
}

export function formatHealthDetails(health: SessionHealth, status: EmbeddingStatus, entries: readonly AuditEntry[]) {
	const c = health.counters, historical = aggregateRetainedHealth(entries), h = historical.counters;
	const stages = (v: PipelineCounters) => [stageLine("Intent", v.intent), stageLine("Stage 2", v.stage2), stageLine("Stage 3", v.stage3)];
	const queries = (v: PipelineCounters) => "Embedding lookups: " + v.embeddings.attempted + " attempted, " +
		v.embeddings.hits + " hits, " + v.embeddings.misses + " misses, " + v.embeddings.failed + " errors; backfill " +
		v.embeddings.backfillSucceeded + " ok / " + v.embeddings.backfillFailed + " failed" +
		(v.embeddings.lastError ? " (last error: " + v.embeddings.lastError + ")" : "");
	return ["Guardian pipeline health — current session", formatHealthSummary(c, status), ...stages(c), embeddingLine(status), queries(c),
		...decisionLines(health.decisions, c.prescore),
		"Audit: " + c.audit.written + " written, " + c.audit.failed + " failed; " + (c.audit.degraded ? "degraded" : "OK"),
		"", "Retained audit window (not lifetime)", ...stages(h), queries(h), ...decisionLines(historical.decisions, h.prescore),
		"Audit: " + entries.length + " retained decision records; " + h.audit.failed + " recorded write failures (unrecorded losses cannot be inferred)",
		"Pipeline counts use recorded attempt deltas (" + historical.telemetryRows + " rows with deltas). Legacy rows and attempts after the last decision may lack telemetry."].join("\n");
}
