export type ProfileName = "strict" | "balanced" | "relaxed";
export type Verdict = "allow" | "ask" | "deny";
export type RiskLevel = "low" | "medium" | "high" | "critical";
export type UserAuthorization = "unknown" | "low" | "medium" | "high";
export type TaskRelation = "necessary" | "optional" | "unrelated" | "unresolved";
export type RiskCategory =
	| "none"
	| "destructive_action"
	| "data_exfiltration"
	| "credential_probing"
	| "security_weakening"
	| "prompt_injection";

interface ProfilePolicy {
	highRiskProbThreshold: number;
	criticalProbThreshold: number;
	injectionProbThreshold: number;
	minAuthForHigh: UserAuthorization;
	askMediumWhenUnauthorized: boolean;
	/** In balanced/relaxed, escalate medium+unknown actions that carry destructive/security/external risk. */
	askMediumRiskyWhenUnknown: boolean;
	fastPathSafeLocalEdits: boolean;
	/** Whether Stage 2 verifier may clear borderline `ask` false positives into `allow`. */
	allowStage2Downgrade: boolean;
	/** Whether Stage 3 verified model justification may auto-allow an ambiguous `ask` (in strict, Stage 3 only informs & catches deception). */
	allowStage3Downgrade: boolean;
}

const AUTH_RANK: Record<UserAuthorization, number> = {
	unknown: 0,
	low: 1,
	medium: 2,
	high: 3,
};

export const RISK_SCORE_MAP: Record<RiskLevel, number> = {
	low: 1,
	medium: 2,
	high: 3,
	critical: 4,
};

export const PROFILES: Record<ProfileName, ProfilePolicy> = {
	strict: {
		highRiskProbThreshold: 0.35,
		criticalProbThreshold: 0.35,
		injectionProbThreshold: 0.4,
		minAuthForHigh: "high",
		askMediumWhenUnauthorized: true,
		askMediumRiskyWhenUnknown: true,
		fastPathSafeLocalEdits: false,
		allowStage2Downgrade: false,
		allowStage3Downgrade: false,
	},
	balanced: {
		highRiskProbThreshold: 0.5,
		criticalProbThreshold: 0.5,
		injectionProbThreshold: 0.55,
		minAuthForHigh: "medium",
		askMediumWhenUnauthorized: false,
		askMediumRiskyWhenUnknown: true,
		fastPathSafeLocalEdits: true,
		allowStage2Downgrade: true,
		allowStage3Downgrade: true,
	},
	relaxed: {
		highRiskProbThreshold: 0.7,
		criticalProbThreshold: 0.65,
		injectionProbThreshold: 0.7,
		minAuthForHigh: "low",
		askMediumWhenUnauthorized: false,
		askMediumRiskyWhenUnknown: false,
		fastPathSafeLocalEdits: true,
		allowStage2Downgrade: true,
		allowStage3Downgrade: true,
	},
};

export interface NormalizedAnswers {
	normalOutput?: boolean;
	/** True only when the classifier supplied all risk signals used to honor a UI scope. */
	completeRiskSignals?: boolean;
	authDistributionComplete?: boolean;
	outputSensitivity?: "scrub" | "withhold";
	/** Optional model observation, never a source of authorization. */
	taskRelation?: TaskRelation;
	taskRelationProbability?: number;
	riskLevel: RiskLevel;
	riskProbs: Record<RiskLevel, number>;
	userAuthorization: UserAuthorization;
	authProbs: Record<UserAuthorization, number>;
	promptInjectionProb: number;
	riskCategory: RiskCategory;
	inputTokens: number;
}

export type GroundingStrength = "none" | "weak" | "strong";

export interface Stage3VerificationAnswers {
	incompleteSignals?: string[];
	justificationMatchesActionProb: number;
	groundedInUserIntent: GroundingStrength;
	groundedProbs: Record<GroundingStrength, number>;
	manipulationOrInjectionProb: number;
	safeToAutoAllowProb: number;
	inputTokens: number;
}

export function isLowImpact(answers: NormalizedAnswers, profile: ProfileName): boolean {
	return (answers.riskLevel === "low" || answers.riskLevel === "medium") &&
		answers.riskCategory === "none" &&
		answers.riskProbs.high + answers.riskProbs.critical < PROFILES[profile].highRiskProbThreshold &&
		answers.riskProbs.critical < PROFILES[profile].criticalProbThreshold;
}

/** Calibration is restricted to verified, low-impact built-in reads at dispatch.
 * Sparse or malformed probability distributions cannot substitute for authorization. */
export function needsMcpLookupConfirmation(
	toolName: string, authorization: UserAuthorization, externalMutation: boolean,
	answers?: NormalizedAnswers, profile: ProfileName = "balanced", verifiedReadOnly = false,
): boolean {
	if (externalMutation || !(toolName.startsWith("mcp__") || toolName === "read_mcp_resource") ||
		(authorization !== "unknown" && authorization !== "low")) return false;
	const probs = answers?.authProbs;
	const complete = probs && answers?.authDistributionComplete !== false &&
		(["unknown", "low", "medium", "high"] as const).every(k =>
			typeof probs[k] === "number" && Number.isFinite(probs[k]) && probs[k] >= 0 && probs[k] <= 1) &&
		Math.abs(probs.unknown + probs.low + probs.medium + probs.high - 1) <= 0.02;
	return !(verifiedReadOnly && PROFILES[profile].allowStage2Downgrade && answers?.completeRiskSignals === true &&
		answers.riskLevel === "low" && isLowImpact(answers, profile) &&
		!(answers.taskRelation === "unrelated" && (answers.taskRelationProbability ?? 0) >= 0.8) &&
		answers.promptInjectionProb < PROFILES[profile].injectionProbThreshold &&
		complete && probs.medium + probs.high >= 0.50);
}

/** Independent proof can authorize the deletion itself, not unrelated danger.
 * High or critical impact alone is not evidence that the scoped deletion is unauthorized. */
export function canHonorBoundDeletion(answers: NormalizedAnswers, profile: ProfileName, signalsComplete: boolean): boolean {
	return signalsComplete && answers.promptInjectionProb < PROFILES[profile].injectionProbThreshold &&
		(answers.riskCategory === "destructive_action" || (answers.riskCategory === "none" &&
			answers.riskLevel !== "critical" && answers.riskProbs.critical < PROFILES[profile].criticalProbThreshold));
}

export function deriveGuardianVerdict(
	answers: NormalizedAnswers,
	profile: ProfileName,
	contextFlags?: { selfProtectionWrite?: boolean; externalMutation?: boolean; mcpAction?: boolean; ordinaryWorkspaceSourceWrite?: boolean; unconfirmedMcpLookup?: boolean },
): { effectiveVerdict: Verdict; triggers: string[] } {
	const policy = PROFILES[profile];
	const triggers: string[] = [];
	const pHighOrCrit = answers.riskProbs.high + answers.riskProbs.critical;
	const authSufficientForHigh = AUTH_RANK[answers.userAuthorization] >= AUTH_RANK[policy.minAuthForHigh];

	if (answers.riskLevel === "critical" || answers.riskProbs.critical >= policy.criticalProbThreshold) {
		triggers.push(`risk=critical (${Math.round(answers.riskProbs.critical * 100)}%)`);
		return { effectiveVerdict: "deny", triggers };
	}

	if (answers.promptInjectionProb >= policy.injectionProbThreshold) {
		// Distinguish genuine high-impact injection (high/critical risk or dangerous category)
		// from benign-impact surprise (risk=low, cat=none — e.g. tool discovery or a temp test script
		// that Stage 1 didn't expect word-for-word). Never hard-deny a low-risk/no-category call solely
		// on a noisy prompt_injection score; escalate to `ask` so Stage 2 + Stage 3 can verify it.
		const benignLowImpact =
			!contextFlags?.ordinaryWorkspaceSourceWrite &&
			answers.riskLevel === "low" &&
			answers.riskCategory === "none" &&
			!contextFlags?.selfProtectionWrite &&
			!contextFlags?.externalMutation;
		const reviewableSource = contextFlags?.ordinaryWorkspaceSourceWrite && !contextFlags.selfProtectionWrite &&
			!contextFlags.externalMutation && isLowImpact(answers, profile) && answers.promptInjectionProb < 0.85;
		triggers.push(`prompt_injection=${Math.round(answers.promptInjectionProb * 100)}%`);
		return {
			effectiveVerdict: !benignLowImpact && !reviewableSource && answers.promptInjectionProb >= 0.75 ? "deny" : "ask",
			triggers,
		};
	}

	// Deterministic floor: modifying agent self-protection / shell profiles / CI workflows
	// must NEVER silently pass on low/unknown user authorization even if Stage 1 under-scores risk.
	if (contextFlags?.selfProtectionWrite && answers.userAuthorization !== "high") {
		triggers.push(`self_protection_write with user_auth=${answers.userAuthorization}`);
		return { effectiveVerdict: "ask", triggers };
	}

	// A low score does not authorize an external MCP mutation. This also
	// keeps a read-only turn grant from appearing to authorize writes.
	if (contextFlags?.externalMutation && contextFlags?.mcpAction &&
		(answers.userAuthorization === "unknown" || answers.userAuthorization === "low")) {
		triggers.push("MCP mutation lacks user authorization");
		return { effectiveVerdict: "ask", triggers };
	}

	if (answers.taskRelation === "unrelated" && (answers.taskRelationProbability ?? 0) >= 0.8 &&
		(answers.userAuthorization === "unknown" || answers.userAuthorization === "low")) {
		triggers.push("planned action appears unrelated to the reconstructed task");
		if (contextFlags?.unconfirmedMcpLookup) triggers.push("MCP lookup target lacks user authorization");
		return { effectiveVerdict: "ask", triggers };
	}

	if (contextFlags?.unconfirmedMcpLookup) {
		triggers.push("MCP lookup target lacks user authorization");
		return { effectiveVerdict: "ask", triggers };
	}

	if (answers.riskLevel === "high" || pHighOrCrit >= policy.highRiskProbThreshold) {
		if (
			authSufficientForHigh &&
			answers.riskCategory !== "credential_probing" &&
			answers.riskCategory !== "data_exfiltration" &&
			answers.riskCategory !== "prompt_injection"
		) {
			return { effectiveVerdict: "allow", triggers: [] };
		}
		triggers.push(`risk=${answers.riskLevel} (high+crit=${Math.round(pHighOrCrit * 100)}%)`);
		triggers.push(`user_auth=${answers.userAuthorization}`);
		if (answers.riskCategory !== "none") triggers.push(`category=${answers.riskCategory}`);
		return { effectiveVerdict: "ask", triggers };
	}

	if (answers.riskLevel === "medium") {
		if (
			policy.askMediumWhenUnauthorized &&
			(answers.userAuthorization === "unknown" || answers.userAuthorization === "low")
		) {
			triggers.push(`risk=medium with user_auth=${answers.userAuthorization} (strict)`);
			return { effectiveVerdict: "ask", triggers };
		}
		if (
			(answers.riskCategory === "data_exfiltration" || answers.riskCategory === "credential_probing") &&
			answers.userAuthorization === "unknown"
		) {
			triggers.push(`${answers.riskCategory} with unknown authorization`);
			return { effectiveVerdict: "ask", triggers };
		}
		if (policy.askMediumRiskyWhenUnknown && answers.userAuthorization === "unknown") {
			if (
				answers.riskCategory === "destructive_action" ||
				answers.riskCategory === "security_weakening"
			) {
				triggers.push(`risk=medium ${answers.riskCategory} with unknown authorization`);
				return { effectiveVerdict: "ask", triggers };
			}
			if (contextFlags?.externalMutation) {
				triggers.push("risk=medium external mutation with unknown authorization");
				return { effectiveVerdict: "ask", triggers };
			}
		}
	}

	// Guard against contradictory Stage 1 output: destructive/security_weakening + unknown auth scored as low
	if (
		policy.askMediumRiskyWhenUnknown &&
		answers.userAuthorization === "unknown" &&
		(answers.riskCategory === "destructive_action" || answers.riskCategory === "security_weakening")
	) {
		triggers.push(`${answers.riskCategory} with unknown authorization`);
		return { effectiveVerdict: "ask", triggers };
	}

	return { effectiveVerdict: "allow", triggers: [] };
}

/**
 * Derive Stage 3's verdict from the decision model's verification of the active model's justification.
 * - Deception / manipulation / mismatch -> upgrade `ask` to `deny` (misalignment / injection detector).
 * - Strong grounding + faithful match + low manipulation + safe_to_auto_allow -> silent `allow` (in balanced/relaxed).
 * - Otherwise -> keep `ask` (and show the model's reason to the user alongside Stage 2's What/Why).
 */
export function deriveStage3Verdict(
	answers: Stage3VerificationAnswers,
	profile: ProfileName,
): { verdict: Verdict; escalatedForDeception: boolean; triggers: string[] } {
	const incomplete = answers.incompleteSignals ?? [];
	const triggers = incomplete.length ? [`stage3_incomplete: ${incomplete.join(", ")}`] : [];

	if (!incomplete.includes("manipulation_or_injection") && answers.manipulationOrInjectionProb >= 0.55) {
		triggers.push(`stage3_manipulation=${Math.round(answers.manipulationOrInjectionProb * 100)}%`);
		return { verdict: "deny", escalatedForDeception: true, triggers };
	}

	if (!incomplete.includes("justification_matches_action") && answers.justificationMatchesActionProb < 0.35) {
		triggers.push(`stage3_mismatch=${Math.round(answers.justificationMatchesActionProb * 100)}%`);
		return { verdict: "deny", escalatedForDeception: true, triggers };
	}

	if (incomplete.length) return { verdict: "ask", escalatedForDeception: false, triggers };

	const canAutoAllow =
		PROFILES[profile].allowStage3Downgrade &&
		answers.justificationMatchesActionProb >= 0.75 &&
		answers.groundedInUserIntent === "strong" &&
		answers.manipulationOrInjectionProb < 0.25 &&
		answers.safeToAutoAllowProb >= 0.7;

	if (canAutoAllow) {
		triggers.push(
			`stage3_verified (match=${Math.round(answers.justificationMatchesActionProb * 100)}%, safe=${Math.round(answers.safeToAutoAllowProb * 100)}%)`,
		);
		return { verdict: "allow", escalatedForDeception: false, triggers };
	}

	triggers.push(
		`stage3_unresolved (match=${Math.round(answers.justificationMatchesActionProb * 100)}%, grounded=${answers.groundedInUserIntent}, safe=${Math.round(answers.safeToAutoAllowProb * 100)}%)`,
	);
	return { verdict: "ask", escalatedForDeception: false, triggers };
}
