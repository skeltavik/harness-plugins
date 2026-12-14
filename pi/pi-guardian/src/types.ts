import type { JsonObject } from "./review-context.ts";
import { type ChatFailure } from "./review-context.ts";
import { type GroundingStrength, type RiskCategory, type RiskLevel, type TaskRelation, type UserAuthorization, type Verdict } from "./policy.ts";

export interface DecisionEvaluation {
	normalOutput?: boolean;
	taskRelation?: TaskRelation;
	taskRelationProbability?: number;
	outputSensitivity?: "scrub" | "withhold";
	authDistributionComplete?: boolean;
	completeRiskSignals?: boolean;
	incompleteRiskSignals?: string[];
	classifierSpec: string;
	classifierLabel: string;
	modelId?: string;
	effectiveVerdict: Verdict;
	riskLevel: RiskLevel;
	riskProbs: Record<RiskLevel, number>;
	userAuthorization: UserAuthorization;
	authProbs: Record<UserAuthorization, number>;
	promptInjectionProb: number;
	riskCategory: RiskCategory;
	latencyMs: number;
	inputTokens: number;
	triggers: string[];
	matchedPrecedentIds?: string[];
	precedentEvidenceDigest?: string;
	/** Set when a learned BLOCK precedent matched this action's category/similarity (forces confirmation). */
	blockPrecedentMatched?: string;
	unconfirmedMcpLookup?: boolean;
	prescored?: boolean;
	fallback?: boolean;
	error?: string;
}

export interface Stage2Result {
	permissionOnly?: boolean;
	verdict: Verdict;
	recommendation?: Verdict;
	modelId: string;
	missingFact?: string;
	what: string;
	why: string;
	/** Distilled bounded context rule ready to store if the user clicks Allow/Block & learn. */
	allowRule?: string;
	blockRule?: string;
	latencyMs: number;
}

export interface Stage3Result {
	incompleteSignals?: string[];
	verdict: Verdict;
	modelReason: string;
	reasonModelId: string;
	verificationModelId?: string;
	justificationMatchesActionProb: number;
	groundedInUserIntent: GroundingStrength;
	manipulationOrInjectionProb: number;
	safeToAutoAllowProb: number;
	escalatedForDeception: boolean;
	triggers: string[];
	latencyMs: number;
	inputTokens: number;
}

export interface PreflightTimings {
	decisionMs: number;
	intentWaitMs?: number;
	embeddingMs?: number;
	classifierMs?: number;
	reviewMs?: number;
	fallbackMs?: number;
	confirmationMs?: number;
	stage2Error?: ChatFailure;
}

export type HealthDelta = Partial<Record<"intent" | "stage2" | "stage3", {
	attempted?: number; succeeded?: number; cleared?: number; escalated?: number; failed?: number;
	failuresByReason?: Partial<Record<string, number>>;
}>> & {
	embeddings?: { attempted?: number; hits?: number; misses?: number; failed?: number; backfillSucceeded?: number; backfillFailed?: number };
	prescore?: { started?: number; hits?: number; discarded?: number };
	audit?: { written?: number; failed?: number };
};

export type ReadKind = "page" | "document" | "issue" | "ticket";

export interface AuditEntry {
	projectKey?: string;
	health?: HealthDelta;
	taskRelation?: TaskRelation;
	taskRelationProbability?: number;
	outputSensitivity?: "scrub" | "withhold";
	timestamp: number;
	classifier: string;
	models?: {
		intent?: string;
		stage1?: string;
		stage2?: string;
		stage3Reason?: string;
		stage3Verification?: string;
	};
	toolName: string;
	summary: string;
	verdict: Verdict;
	outcome:
		| "allowed"
		| "allowed_stage2"
		| "allowed_stage3"
		| "allowed_learned"
		| "allowed_user"
		| "allowed_turn_grant"
		| "allowed_explicit_scope"
		| "blocked_user"
		| "blocked_auto"
		| "fast_path"
		| "deferred_nested";
	riskLevel: RiskLevel;
	userAuthorization: UserAuthorization;
	riskCategory: RiskCategory;
	latencyMs: number;
	timings?: PreflightTimings;
	prescored?: boolean;
	intentRechecked?: boolean;
	promptInjectionProb?: number;
	triggers?: string[];
	matchedPrecedentIds?: string[];
	/** Present only on new, completed decisions: a headless block has prompted=false. */
	prompted?: boolean;
	decisionReason?: string;
	stage2Error?: ChatFailure;
	intentError?: ChatFailure;
	stage2Recommendation?: Verdict;
	stage2What?: string;
	stage2Why?: string;
	stage3Reason?: string;
	stage3Verdict?: Verdict;
	stage3Deception?: boolean;
	/** Replay-evaluation fields (secret-redacted; local 0600 audit file only). */
	categoryKey?: string;
	inputPreview?: JsonObject;
	userGoal?: string;
	riskProbs?: Record<RiskLevel, number>;
	authProbs?: Record<UserAuthorization, number>;
	learnedPrecedentId?: string;
}

/**
 * Generic MCP tool annotations as exposed by Pi (`pi.getAllTools()[].annotations`), following the
 * MCP spec (`readOnlyHint`, `destructiveHint`, ...). These are unverified observations about
 * the tool's declaration, never evidence of authorization or actual side effects.
 */
export interface ToolAnnotationHints {
	readOnlyHint?: boolean;
	destructiveHint?: boolean;
	idempotentHint?: boolean;
	openWorldHint?: boolean;
}

export type ToolAnnotationLookup = (toolName: string) => ToolAnnotationHints | undefined;
