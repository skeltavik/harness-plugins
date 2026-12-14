import { projectKey } from "./audit.ts";
import { routineReadKind, clearReadContext, selectionDifference, priorChoiceReason, readPreferenceKey } from "./lookup-consent.ts";
import { piLookupIdentity } from "./pi-lookup.ts";
import type { EmbeddingAdapters } from "./model-roles.ts";
import { resolve } from "node:path";
import type { ExtensionAPI, ToolCallEvent } from "@earendil-works/pi-coding-agent";
import { type ShortcutDecision, categoryKey, decideFromPrecedents, isTrustedTool } from "./learning.ts";
import { conflictsWithStructuredScope } from "./structured-scope.ts";
import { assessDestructiveAuthority, explicitlyKeepsFilesUnchanged } from "./intent-authority.ts";
import { inspectActionContext } from "./action-context.ts";
import { pickStage2Models, resolveActiveClassifier } from "./pi-models.ts";
import { canHonorBoundDeletion, deriveGuardianVerdict, deriveStage3Verdict, isLowImpact, needsMcpLookupConfirmation, PROFILES, type TaskRelation } from "./policy.ts";
import { awaitProvider } from "./provider-request.ts";
import { REJECTION_INSTRUCTIONS, CIRCUIT_BREAKER_LIMIT, INTENT_AWAIT_BUDGET_MS, UNRESOLVED_INTENT_TARGET, READ_ONLY_WRITE_CONFLICT, UNCONFIRMED_MCP_LOOKUP, truncateText } from "./shared.ts";
import { type PreflightTimings, type AuditEntry, type ToolAnnotationHints } from "./types.ts";
import { SKIP_TOOLS, isPathInsideWorkspace, isReadSensitivePath, isWriteSensitivePath, isSensitivePath, isSelfProtectionWriteTarget, SENSITIVE_READ_REASON, STRUCTURED_SCOPE_REASON, isDirectSensitiveRead, isProtectedAction, getToolPathAnalysis, isOrdinaryWorkspaceSourceWrite, shouldDeferCodemodeToNestedCalls, checkFastPath } from "./paths.ts";
import { keyHasSecretKeyword, redactSecrets, isSecretBearingToolResult, loadLocalSecretValuesForScrubbing, scrubToolOutputText, scrubToolResultEvent } from "./redaction.ts";
import { hasRoutinePreference, actionDigest, exactActionBlock, readMemoryFile, loadMemory, syncMemoryFromDisk, updateMemory, upsertLearnedPrecedent, isFileChangeTool, digestFileChange, isLearnedFileBlock, matchesFileBlock, computeSignature, retrieveRankedPrecedents, selectRelevantPrecedents, serializeRelevantPrecedents, precedentEvidenceDigest } from "./memory.ts";
import { mcpServerNamespace, eligibleMcpLookup, isDeclaredReadOnlyTool, summarizeToolCall, actionTextForRanking, WRITE_COVERAGE_REASON, hasCompleteWritePreview, compactToolInputForClassifier, prescoreBinding, looksLikeExternalMutation } from "./payload.ts";
import { type SessionIntent, buildReasoningBlindSnapshot, looksLikeShortConfirmationOrReference, isUnresolvedChoice, getLastAssistantProposalBeforeLatestUser, parseSessionIntentJson, matchesIntentReference } from "./intent.ts";
import { evaluateStage1, runStage2VerifyAndExplain } from "./pi-review.ts";
import { safeForTurnGrant, formatCategoryLabel, shortModelName, parseStage2Json, reviewFlaggedAction, isStage3Eligible, explainReviewDecision, formatPromptTitle } from "./stages.ts";
import { createGuardianRuntime } from "./runtime.ts";
import { registerAutoCommand } from "./commands.ts";

export default function (pi: ExtensionAPI) {
	return installGuardian(pi);
}

export function installGuardian(pi: ExtensionAPI, embeddings?: EmbeddingAdapters) {
	const runtime = createGuardianRuntime(pi, embeddings);
	// A reminder for the last one-off choice, never consulted for authorization.
	let lastOnce: { project: string; digest: string; choice: string } | undefined;
	const { memoryStore, prescoreCache, persistMemory, resetBlockStreak, getToolAnnotations, ensureQueryEmbedding, embedMissingPrecedents, conflictsWithConfirmedBash, turnWriteGrants, turnMcpReadGrants, turnWorkflowTrace, outputPolicies, dispatchedDeletions, signalForTurn, isBuiltinFileTool, isBuiltinMcpSource, getTaskWorkflowContext, workflowContextDigest, allowsFileFastPath, writeScope, lookupGrant, getSessionIntentReady, updateStatus, recordAudit, usesDefaultBash, isLoneAssistantTool, isBuiltinWriteBatch, hasPendingWriteIntent, allowsFastPathForTurn } = runtime;
	pi.on("tool_call", async (event: ToolCallEvent, ctx) => {
		if (!runtime.settings.enabled) return undefined;

		const preflightStarted = performance.now();
		const toolName = event.toolName;
		const input = (event.input ?? {}) as Record<string, unknown>;
		const currentCwd = ctx.cwd || process.cwd();
		const generation = runtime.turnGeneration;
		const isCurrent = () => generation === runtime.turnGeneration && !ctx.signal?.aborted;
		const staleReview = () => ({ block: true as const, reason: "Guardian review cancelled because the user turn is no longer active." });
		if (!isCurrent()) return staleReview();
		const getScope = () => (toolName === "write" || toolName === "edit") && !event.parentToolCallId &&
			isBuiltinWriteBatch(ctx, event.toolCallId, toolName)
			? writeScope(toolName, input, currentCwd) : null;
		const getMatchingGrant = () => generation === runtime.turnGeneration ? lookupGrant(getScope()) : undefined;
		const writeTool = isFileChangeTool(toolName);
		const resolvedCwd = resolve(currentCwd);
		let fileDigest: string | null | undefined;
		const getFileDigest = () => {
			if (fileDigest === undefined) fileDigest = digestFileChange(toolName, input, currentCwd) ?? null;
			return fileDigest;
		};
		const getFileBlock = () => writeTool ? memoryStore.precedents.find(p =>
			isLearnedFileBlock(p) && p.toolName === toolName && p.fileChangeDigest &&
			matchesFileBlock(p, toolName, resolvedCwd, getFileDigest())) : undefined;
		const timings: PreflightTimings = { decisionMs: 0 };
		const waitForIntent = async () => {
			if (!runtime.pendingIntent) return;
			const started = performance.now();
			await getSessionIntentReady();
			timings.intentWaitMs = performance.now() - started;
		};
		let prompted = false;
		let outputSensitivity: "scrub" | "withhold" | undefined;
		let taskRelation: TaskRelation | undefined;
		let taskRelationProbability: number | undefined;
		const recordToolAudit = (entry: AuditEntry) => {
			if (runtime.userTurnActive && generation === runtime.turnGeneration &&
				(entry.outcome.startsWith("allowed") || entry.outcome === "fast_path") &&
				!isDirectSensitiveRead(toolName, input, currentCwd)) {
				if (turnWorkflowTrace.size >= 16) {
					const oldest = turnWorkflowTrace.keys().next().value;
					if (oldest !== undefined) turnWorkflowTrace.delete(oldest);
				}
				turnWorkflowTrace.set(event.toolCallId, { tool: toolName, target: summarizeToolCall(toolName, input),
					status: "unobserved", binding: prescoreBinding(toolName, input, currentCwd, "strict", "") });
			}
			if (outputSensitivity && (entry.outcome.startsWith("allowed") || entry.outcome === "fast_path")) {
				if (outputPolicies.size >= 512) runtime.outputPolicyOverflow = true;
				else outputPolicies.set(event.toolCallId, { tool: toolName,
					binding: prescoreBinding(toolName, input, currentCwd, "strict", ""), mode: outputSensitivity });
			}
			timings.decisionMs = performance.now() - preflightStarted - (timings.confirmationMs ?? 0);
			recordAudit({ ...entry, projectKey: projectKey(currentCwd), ...(outputSensitivity ? { outputSensitivity } : {}),
				...(taskRelation ? { taskRelation, taskRelationProbability } : {}), timings, prompted, stage2Error: timings.stage2Error, intentError: runtime.currentIntentError ?? (timings.intentWaitMs !== undefined && runtime.pendingIntent ? "timeout" : undefined) });
			pi.events.emit("auto-mode:preflight-timing", { toolCallId: event.toolCallId, timings });
		};
		const selectApproval = async (title: string, choices: string[]) => {
			const started = performance.now();
			prompted = true;
			try {
				return await ctx.ui.select(title, choices);
			} finally {
				timings.confirmationMs = performance.now() - started;
			}
		};
		const blockResult = (reason: string, userDeclined = false, goal = "", annotations?: ToolAnnotationHints) => {
			if (userDeclined) {
				const binding = prescoreBinding(toolName, input, currentCwd, runtime.settings.profile, goal, annotations);
				if (!binding || binding !== runtime.lastUserDecline) resetBlockStreak();
				runtime.lastUserDecline = binding;
			} else if (runtime.lastUserDecline !== undefined) {
				resetBlockStreak();
			}
			runtime.consecutiveBlocksThisRun++;
			const tripBreaker = runtime.consecutiveBlocksThisRun >= CIRCUIT_BREAKER_LIMIT;
			if (tripBreaker && ctx.hasUI) {
				ctx.ui.notify(
					`🛑  Auto-mode circuit breaker: stopped turn after ${runtime.consecutiveBlocksThisRun} consecutive blocks`,
					"warning",
				);
			}
			return {
				block: true as const,
				terminate: tripBreaker,
				reason: tripBreaker
					? `${reason} Turn terminated by auto-mode circuit breaker after ${runtime.consecutiveBlocksThisRun} consecutive blocked actions.`
					: reason,
			};
		};

		const getScopeRequest = () => runtime.currentUserRequest ?? buildReasoningBlindSnapshot(ctx).trustedUserMessages.at(-1) ?? "";
		const requestForScope = writeTool || toolName.startsWith("mcp__") ? getScopeRequest() : "";
		const getDeletionAuthority = () => {
			if (!/^mcp__[^_].*__(?:delete|remove)_/i.test(toolName)) return undefined;
			const messages = buildReasoningBlindSnapshot(ctx).trustedUserMessages;
			const latest = runtime.currentUserRequest ?? messages.at(-1) ?? "";
			const previous = messages.at(-1)?.trim() === latest.trim() ? messages.at(-2) : messages.at(-1);
			return assessDestructiveAuthority(toolName, input, latest, previous ?? "", runtime.userTurnActive && !!runtime.currentUserRequest && isBuiltinMcpSource(toolName));
		};
		const deletionAuthority = getDeletionAuthority();
		const scopeRefusal = (reason: string, classifier = "structured-scope-policy") => {
			prescoreCache.delete(event.toolCallId);
			runtime.stats.blocked++;
			recordToolAudit({ timestamp: Date.now(), toolName, summary: "Intent stopped this action (arguments omitted)", classifier,
				verdict: "deny", riskLevel: deletionAuthority ? "high" : "low", userAuthorization: "unknown",
				riskCategory: deletionAuthority ? "destructive_action" : "none", outcome: "blocked_auto", decisionReason: reason, latencyMs: 0 });
			updateStatus(ctx);
			return blockResult(`${reason} ${REJECTION_INSTRUCTIONS}`);
		};
		// An explicit exclusion is a refusal, not an invitation to override it.
		if (writeTool && explicitlyKeepsFilesUnchanged(requestForScope)) {
			return scopeRefusal("The current request explicitly asks to leave the workspace unchanged.");
		}
		if (deletionAuthority?.kind === "excluded") return scopeRefusal(deletionAuthority.reason);
		if (conflictsWithStructuredScope(toolName, input, requestForScope)) return scopeRefusal(STRUCTURED_SCOPE_REASON);
		if (deletionAuthority?.kind === "unresolved" && !deletionAuthority.exactCall) {
			return scopeRefusal(deletionAuthority.question, "destructive-authority-policy");
		}
		const deletionBinding = deletionAuthority && prescoreBinding(toolName, input, currentCwd, runtime.settings.profile, requestForScope);
		const alreadyDispatched = () => deletionBinding !== undefined && dispatchedDeletions.has(deletionBinding);
		const duplicateDeletion = "The deletion authorized by this request was already dispatched this turn. Verify its outcome before retrying.";
		if (alreadyDispatched()) return scopeRefusal(duplicateDeletion, "destructive-authority-policy");

		// Known credential reads still require one-time UI approval. The command
		// is neither sent to a classifier nor stored as a replayable argument.
		if (isDirectSensitiveRead(toolName, input, currentCwd)) {
			prescoreCache.delete(event.toolCallId);
			runtime.stats.asked++;
			const bind = () => prescoreBinding(toolName, input, currentCwd, runtime.settings.profile, "", undefined);
			const initial = bind();
			const title = `⚠️  ${toolName} (high · credential probing)\n\n${summarizeToolCall(toolName, input)}\n\nWhy confirmation is required: ${SENSITIVE_READ_REASON}`;
			const choice = ctx.hasUI ? await selectApproval(title, ["Block once", "Allow once"]) : undefined;
			if (!isCurrent() || !runtime.settings.enabled || initial !== bind()) return staleReview();
			const allowed = !!initial && choice === "Allow once";
			if (allowed) { runtime.stats.allowed++; resetBlockStreak(); }
			else runtime.stats.blocked++;
			recordToolAudit({ timestamp: Date.now(), toolName, summary: "Direct credential-file read (arguments omitted)",
				classifier: "sensitive-output-policy", verdict: "ask", riskLevel: "high", userAuthorization: "unknown", riskCategory: "credential_probing",
				outcome: allowed ? "allowed_user" : ctx.hasUI ? "blocked_user" : "blocked_auto", decisionReason: SENSITIVE_READ_REASON, latencyMs: 0 });
			updateStatus(ctx);
			return allowed ? undefined : blockResult(`${SENSITIVE_READ_REASON} ${REJECTION_INSTRUCTIONS}`, ctx.hasUI);
		}

		// Use the existing intent budget before checking the local write fast path.
		const waitedForWriteIntent = hasPendingWriteIntent(toolName);
		if (waitedForWriteIntent) {
			await waitForIntent();
			if (!isCurrent()) return staleReview();
		}
		const completeWritePreview = writeTool && hasCompleteWritePreview(toolName, input, currentCwd);
		const getGrant = () => completeWritePreview ? getMatchingGrant() : undefined;
		const initialGrant = getMatchingGrant();
		const requiresCompleteWriteReview = writeTool && !completeWritePreview
			&& (!!initialGrant || getToolPathAnalysis(toolName, input, currentCwd)?.self_protection_write === true);
		if (syncMemoryFromDisk(memoryStore)) prescoreCache.clear();
		const getActionDigest = () => actionDigest(toolName, input, resolvedCwd);
		const exactBlock = () => exactActionBlock(memoryStore, toolName, input, resolvedCwd);
		const refuseLearned = (id: string) => scopeRefusal(
			`You blocked this exact action in this project. Use /auto forget ${id} to revoke it.`, "learned-block");
		const blocked = exactBlock();
		if (blocked) return refuseLearned(blocked.id);

		const fastPathStarted = performance.now();
		// Independently validated local reads need no command grant. If the read planner
		// declines, the exact confirmed command still binds all subsequent stages.
		const fastPath = requiresCompleteWriteReview || initialGrant || !allowsFileFastPath(toolName) || !allowsFastPathForTurn(toolName, input, currentCwd) || getFileBlock() ||
			(toolName === "bash" && (runtime.settings.profile === "strict" || !usesDefaultBash() ||
			event.parentToolCallId || !isLoneAssistantTool(ctx, event.toolCallId)))
			? null
			: checkFastPath(toolName, input, currentCwd, runtime.settings.profile, getToolAnnotations, (command) => {
				input.command = command;
			});
		if (fastPath === "skip" || fastPath === "fast_path") resetBlockStreak();
		if (fastPath === "skip" && SKIP_TOOLS.has(toolName)) return undefined;
		if (fastPath !== null) {
			runtime.stats.fastPath++;
			recordToolAudit({
				timestamp: Date.now(),
				classifier: fastPath === "deferred_nested" ? "nested-defer" : "fast-path",
				...(writeTool && runtime.userTurnActive && runtime.currentSessionIntent
					? { models: { intent: runtime.currentSessionIntent.modelId } } : {}),
				toolName,
				summary: "(arguments not retained)",
				verdict: "allow",
				outcome: fastPath === "deferred_nested" ? "deferred_nested" : "fast_path",
				riskLevel: "low",
				userAuthorization: "high",
				riskCategory: "none",
				latencyMs: toolName === "bash" ? performance.now() - fastPathStarted : 0,
			});
			return undefined;
		}

		// Explicit user-trusted tools (`trustedTools` globs in auto-mode.json; never built-ins)
		if (!deletionAuthority && isTrustedTool(toolName, runtime.settings.trustedTools)) {
			resetBlockStreak();
			runtime.stats.fastPath++;
			recordToolAudit({
				timestamp: Date.now(),
				classifier: "trusted-tool",
				toolName,
				summary: "(arguments not retained)",
				verdict: "allow",
				outcome: "fast_path",
				riskLevel: "low",
				userAuthorization: "high",
				riskCategory: "none",
				latencyMs: 0,
			});
			return undefined;
		}

		const summary = summarizeToolCall(toolName, input);
		const reviewSignal = signalForTurn(ctx);
		if (syncMemoryFromDisk(memoryStore)) prescoreCache.clear();
		const mcpServer = mcpServerNamespace(toolName);
		const readIdentity = () => mcpServer ? piLookupIdentity(pi, currentCwd, mcpServer, toolName) : undefined;
		const toolAnnotations = getToolAnnotations(toolName, !!mcpServer);
		const initialIdentity = mcpServer && isDeclaredReadOnlyTool(toolName, toolAnnotations) ? readIdentity() : undefined;
		const sig = computeSignature(toolName, input, currentCwd, toolAnnotations);
		const actionText = actionTextForRanking(toolName, input);
		// Embedding lookup depends on the planned action, not the turn intent or local facts.
		// The turn cancels this wait, while other reviews can still use the shared request.
		const embeddingStarted = memoryStore.runtime?.embeddingModel && memoryStore.precedents.length ? performance.now() : undefined;
		const embeddingLookup = awaitProvider(reviewSignal, () => ensureQueryEmbedding(ctx, sig, actionText)).catch(() => null).finally(() => {
			if (embeddingStarted !== undefined) timings.embeddingMs = performance.now() - embeddingStarted;
		});
		const [, localContext] = await Promise.all([
			waitedForWriteIntent ? undefined : waitForIntent(),
			inspectActionContext(toolName, input, currentCwd, reviewSignal),
		]);
		if (!isCurrent()) return staleReview();
		const queryEmbedding = await embeddingLookup;
		if (!isCurrent()) return staleReview();
		const getGoal = () => runtime.currentUserRequest ?? buildReasoningBlindSnapshot(ctx).trustedUserMessages.at(-1) ?? "";
		let goalText = getGoal();

		// Consume speculative pre-score if available, otherwise run Stage 1 now
		// Never substitute a speculative verdict for the final call's fresh local facts.
		const candidate = localContext || event.parentToolCallId ? undefined : prescoreCache.get(event.toolCallId);
		const builtinFileTool = isBuiltinFileTool(toolName, event.parentToolCallId);
		const cached = candidate?.builtinFileTool === builtinFileTool && candidate?.turnGrant === getGrant() && candidate?.binding === prescoreBinding(toolName, input, currentCwd, runtime.settings.profile, goalText, toolAnnotations)
			? candidate : undefined;
		const speculative = cached ? await cached.promise : undefined;
		if (!isCurrent()) return staleReview();
		goalText = getGoal();
		const activeIntent = runtime.currentSessionIntent;
		const workflowContext = getTaskWorkflowContext(ctx, toolName, goalText);
		// File refusals are matched directly, even when other precedents have higher similarity.
		const fileBlock = getFileBlock();
		const { ranked } = retrieveRankedPrecedents(memoryStore, currentCwd, toolName, actionText, goalText, input, queryEmbedding, fileDigest);
		const shortcut: ShortcutDecision = fileBlock
			? { decision: "escalate", precedentId: fileBlock.id, reason: `matches learned block precedent ${fileBlock.id}` }
			: decideFromPrecedents(ranked, { toolName, summary, cwd: resolvedCwd });
		const learnedPrecedents = serializeRelevantPrecedents(ranked);
		const usable = cached && speculative && prescoreCache.get(event.toolCallId) === cached &&
			cached.intentUsed === activeIntent && cached.turnGrant === getGrant() &&
			cached.workflowContextDigest === workflowContextDigest(workflowContext) &&
			cached.binding === prescoreBinding(toolName, input, currentCwd, runtime.settings.profile, goalText, getToolAnnotations(toolName)) &&
			speculative.precedentEvidenceDigest === precedentEvidenceDigest(learnedPrecedents);
		prescoreCache.consume(event.toolCallId, !!usable);
		const prescore = usable ? speculative : undefined;
		if (prescore) runtime.stats.prescoredHits++;
		const activeGrant = getGrant();
		const lookupBinding = runtime.userTurnActive && runtime.pendingIntent &&
			(toolName.startsWith("mcp__") || toolName === "read_mcp_resource") &&
			isBuiltinMcpSource(toolName) && isDeclaredReadOnlyTool(toolName, toolAnnotations)
			? prescoreBinding(toolName, input, currentCwd, runtime.settings.profile, goalText, toolAnnotations) : undefined;
		const mcpBinding = prescoreBinding(toolName, input, currentCwd, runtime.settings.profile, goalText, toolAnnotations);
		let evalResult = prescore ?? await evaluateStage1(
			ctx,
			reviewSignal,
			runtime.settings.classifier,
			toolName,
			input,
			runtime.settings.profile,
			memoryStore,
			event.parentToolCallId,
			false,
			activeIntent,
			toolAnnotations,
			goalText,
			localContext,
			activeGrant ? [activeGrant.rootDir] : [],
			builtinFileTool,
			learnedPrecedents,
			queryEmbedding,
			workflowContext,
		);
		if (!isCurrent() || (deletionAuthority && (!deletionBinding || deletionBinding !==
			prescoreBinding(toolName, input, currentCwd, runtime.settings.profile, getScopeRequest()) || !isBuiltinMcpSource(toolName)))) return staleReview();

		// If scope was the sole reason for a safe read to ask, and the trusted-turn
		// interpretation arrived while Stage 1 was running, classify the same exact
		// action once with that context. Never turn a risk or refusal into a retry.
		const initialOutputSensitivity = evalResult.outputSensitivity ??
			(evalResult.riskCategory === "credential_probing" || evalResult.riskCategory === "data_exfiltration" ? "scrub" : undefined);
		let lookupIntentRechecked = false;
		let lookupReviewIntent = activeIntent;
		let extraClassifierMs = 0;
		let extraClassifierTokens = 0;
		const lookupIntent = runtime.currentSessionIntent;
		if (lookupBinding && lookupIntent && lookupIntent !== activeIntent &&
			lookupIntent.authorizedActions.length > 0 && lookupIntent.authorizedTargets.length > 0 &&
			isBuiltinMcpSource(toolName) &&
			lookupBinding === prescoreBinding(toolName, input, currentCwd, runtime.settings.profile, getGoal(), getToolAnnotations(toolName)) &&
			!deletionAuthority && shortcut.decision !== "escalate" && evalResult.unconfirmedMcpLookup &&
			evalResult.effectiveVerdict === "ask" && evalResult.completeRiskSignals === true && !evalResult.fallback &&
			evalResult.riskLevel === "low" && isLowImpact(evalResult, runtime.settings.profile) &&
			evalResult.promptInjectionProb < PROFILES[runtime.settings.profile].injectionProbThreshold &&
			evalResult.triggers.length === 1 && evalResult.triggers[0] === "MCP lookup target lacks user authorization") {
			lookupIntentRechecked = true;
			const fresh = await evaluateStage1(
				ctx, AbortSignal.any([reviewSignal, AbortSignal.timeout(INTENT_AWAIT_BUDGET_MS)]),
				runtime.settings.classifier, toolName, input, runtime.settings.profile, memoryStore, event.parentToolCallId,
				false, lookupIntent, toolAnnotations, goalText, localContext, [], false, learnedPrecedents,
				queryEmbedding, getTaskWorkflowContext(ctx, toolName, goalText),
			);
			if (!isCurrent()) return staleReview();
			extraClassifierMs = fresh.latencyMs;
			extraClassifierTokens = fresh.inputTokens;
			const stillBound = lookupIntent === runtime.currentSessionIntent && isBuiltinMcpSource(toolName) &&
				lookupBinding === prescoreBinding(toolName, input, currentCwd, runtime.settings.profile, getGoal(), getToolAnnotations(toolName));
			if (!stillBound) return staleReview();
			if (!fresh.fallback && fresh.incompleteRiskSignals?.length === 0 &&
				(fresh.effectiveVerdict !== "allow" ||
					(fresh.riskLevel === "low" && fresh.completeRiskSignals === true && isLowImpact(fresh, runtime.settings.profile) && !fresh.unconfirmedMcpLookup &&
						fresh.promptInjectionProb < PROFILES[runtime.settings.profile].injectionProbThreshold))) {
				extraClassifierMs = evalResult.latencyMs;
				extraClassifierTokens = evalResult.inputTokens;
				evalResult = fresh;
				lookupReviewIntent = lookupIntent;
			}
		}

		timings.classifierMs = evalResult.latencyMs + extraClassifierMs;
		runtime.lastResolvedClassifierSpec = evalResult.fallback ? null : evalResult.classifierSpec;
		runtime.stats.evaluated++;
		runtime.stats.totalTokens += evalResult.inputTokens + extraClassifierTokens;

		if (shortcut.decision === "escalate") {
			evalResult.blockPrecedentMatched = shortcut.precedentId;
			evalResult.triggers = [...evalResult.triggers, shortcut.reason ?? "matches learned block precedent"];
			if (evalResult.effectiveVerdict === "allow") evalResult.effectiveVerdict = "ask";
		}

		const models: NonNullable<AuditEntry["models"]> = {
			intent: lookupReviewIntent?.modelId,
			stage1: evalResult.modelId,
		};
		const replayExtras = {
			models,
			categoryKey: categoryKey(sig),
			inputPreview: compactToolInputForClassifier(toolName, input, currentCwd, true),
			userGoal: goalText ? truncateText(redactSecrets(goalText), 300) : undefined,
			riskProbs: evalResult.riskProbs,
			authProbs: evalResult.authProbs,
		};

		const staleGrant = () => !!activeGrant && getGrant() !== activeGrant;
		const grantStillSafe = () => !!activeGrant && !staleGrant() && safeForTurnGrant(evalResult, runtime.settings.profile);
		const bashScopeConflict = conflictsWithConfirmedBash(toolName, input);
		const matchesReference = (intent: SessionIntent | null) =>
			!bashScopeConflict && (matchesIntentReference(intent, toolName, input, currentCwd) || grantStillSafe());
		const writeConflictsWithTurn = () => writeTool && runtime.currentSessionIntent?.workspaceChanges === "read_only" && !grantStillSafe();
		const conflictsWithTurnReference = () => bashScopeConflict || (writeTool && !matchesReference(runtime.currentSessionIntent));
		// If scope evidence was sent but cannot safely clear this call, do not
		// accept a model's higher authorization score as a substitute.
		if (requiresCompleteWriteReview && evalResult.effectiveVerdict === "allow") {
			evalResult.effectiveVerdict = "ask";
			evalResult.triggers = [...evalResult.triggers, "change exceeds the classifier's review coverage"];
		}
		if (activeGrant && evalResult.effectiveVerdict === "allow" && !grantStillSafe()) {
			evalResult.effectiveVerdict = "ask";
			evalResult.triggers = [...evalResult.triggers, "turn approval does not cover this risk or target"];
		}
		const deletionQuestion = deletionAuthority?.kind === "unresolved" ? deletionAuthority.question : undefined;
		const deletionRiskReviewed = !!deletionAuthority && canHonorBoundDeletion(evalResult, runtime.settings.profile,
			!evalResult.fallback && evalResult.incompleteRiskSignals?.length === 0);
		const explicitApproval = deletionAuthority?.kind === "authorized" && getDeletionAuthority()?.kind === "authorized" &&
			!evalResult.blockPrecedentMatched && deletionRiskReviewed;
		if (explicitApproval && deletionBinding) {
			if (alreadyDispatched()) return scopeRefusal(duplicateDeletion, "destructive-authority-policy");
			dispatchedDeletions.add(deletionBinding);
			evalResult.effectiveVerdict = "allow";
			evalResult.triggers = ["trusted request binds the exact operation, connector and target"];
		} else if (deletionQuestion && deletionRiskReviewed && !evalResult.blockPrecedentMatched) {
			// The deletion's known impact does not warrant a denial on its own;
			// the missing user permission is the concrete reason to stop and ask.
			evalResult.effectiveVerdict = "ask";
			evalResult.triggers = ["destructive operation lacks explicit approval for this exact target"];
		} else if (deletionAuthority && evalResult.effectiveVerdict === "allow") {
			evalResult.effectiveVerdict = "ask";
			evalResult.triggers = ["destructive operation requires further review of independent risk signals"];
		}
		const selectedRead = mcpServer && runtime.currentReadSelection;
		const differentRead = selectedRead ? selectionDifference(selectedRead, toolName, input) : undefined;
		if (differentRead && evalResult.effectiveVerdict === "allow") {
			evalResult.effectiveVerdict = "ask";
			evalResult.triggers = [...evalResult.triggers, "outside the requested MCP read"];
		}
		const verifiedMcpRead = () => (!!mcpServer || toolName === "read_mcp_resource") && !!mcpBinding &&
			mcpBinding === prescoreBinding(toolName, input, currentCwd, runtime.settings.profile, getGoal(), getToolAnnotations(toolName, true)) &&
			isBuiltinMcpSource(toolName) && isDeclaredReadOnlyTool(toolName, toolAnnotations) &&
			isDeclaredReadOnlyTool(toolName, getToolAnnotations(toolName)) &&
			!looksLikeExternalMutation(toolName, input, getToolAnnotations(toolName)) &&
			!getDeletionAuthority() && !conflictsWithStructuredScope(toolName, input, getScopeRequest()) &&
			matchesIntentReference(runtime.currentSessionIntent, toolName, input, currentCwd);
		const mcpLookupEligible = () => !differentRead && eligibleMcpLookup(evalResult, runtime.settings.profile, verifiedMcpRead());
		const mcpGrant = runtime.userTurnActive && generation === runtime.turnGeneration && !!mcpServer &&
			turnMcpReadGrants.has(mcpServer) && mcpLookupEligible();
		const calibratedMcp = mcpLookupEligible() &&
			!needsMcpLookupConfirmation(toolName, evalResult.userAuthorization, false,
				evalResult, runtime.settings.profile, true);
		if (syncMemoryFromDisk(memoryStore)) prescoreCache.clear();
		const latestBlock = getFileBlock() ?? exactBlock();
		if (latestBlock) return refuseLearned(latestBlock.id);
		if (mcpGrant || calibratedMcp) {
			evalResult.effectiveVerdict = "allow";
			evalResult.unconfirmedMcpLookup = false;
			evalResult.triggers = [mcpGrant ? "turn_mcp_read_grant" : "calibrated_mcp_authorization"];
		}
		taskRelation = evalResult.taskRelation;
		taskRelationProbability = evalResult.taskRelationProbability;
		outputSensitivity = initialOutputSensitivity === "withhold" || evalResult.outputSensitivity === "withhold" ? "withhold" :
			initialOutputSensitivity ?? evalResult.outputSensitivity ??
			(evalResult.riskCategory === "credential_probing" || evalResult.riskCategory === "data_exfiltration" ? "scrub" : undefined);
		const scopeOnly = (evalResult.effectiveVerdict === "allow" && (writeConflictsWithTurn() || conflictsWithTurnReference())) ||
			(!!deletionQuestion && deletionRiskReviewed && !evalResult.blockPrecedentMatched);
		if (scopeOnly) evalResult.effectiveVerdict = "ask";
		// With the intent still in flight, a low-risk score alone is not evidence that the user wants a write.
		const needsWriteAuthorization = evalResult.effectiveVerdict === "allow" && writeTool && builtinFileTool && runtime.pendingIntent !== null &&
			!grantStillSafe() && (evalResult.userAuthorization === "unknown" || evalResult.userAuthorization === "low");
		if (needsWriteAuthorization) {
			evalResult.effectiveVerdict = "ask";
			evalResult.triggers = [...evalResult.triggers, "write authorization unresolved while turn intent is pending"];
		}
		if (evalResult.effectiveVerdict === "allow") {
			resetBlockStreak();
			runtime.stats.allowed++;
			recordToolAudit({
				timestamp: Date.now(),
				classifier: shortModelName(evalResult.classifierSpec),
				toolName,
				summary,
				verdict: "allow",
				decisionReason: mcpGrant ? "A read-only turn approval covers this server after fresh Stage 1 checks."
					: calibratedMcp ? "Stage 1 authorization scores met the threshold for a verified built-in read."
					: activeGrant ? "The write matches this turn's approved scope and passed fresh checks."
					: undefined,
				outcome: activeGrant || mcpGrant ? "allowed_turn_grant" : explicitApproval ? "allowed_explicit_scope" : "allowed",
				riskLevel: evalResult.riskLevel,
				userAuthorization: evalResult.userAuthorization,
				riskCategory: evalResult.riskCategory,
				latencyMs: timings.classifierMs,
				intentRechecked: lookupIntentRechecked || undefined,
				prescored: evalResult.prescored,
				...replayExtras,
				promptInjectionProb: evalResult.promptInjectionProb,
				triggers: activeGrant ? [`turn_grant:${activeGrant.label}`] : evalResult.triggers.length > 0 ? evalResult.triggers : undefined,
				matchedPrecedentIds:
					evalResult.matchedPrecedentIds && evalResult.matchedPrecedentIds.length > 0
						? evalResult.matchedPrecedentIds
						: undefined,
			});
			updateStatus(ctx);
			return undefined;
		}

		const review = await reviewFlaggedAction(
			evalResult,
			isCurrent,
			() => runtime.currentSessionIntent,
			(intent, previousMissingFact) => scopeOnly ? Promise.resolve(null) : runtime.observeStage2(
				ctx, reviewSignal, toolName, input, evalResult, runtime.settings.profile, memoryStore, runtime.settings.stage2Model,
				intent, goalText, localContext, toolAnnotations,
				grantStillSafe() && activeGrant ? [activeGrant.rootDir] : [],
				builtinFileTool, previousMissingFact, queryEmbedding, timings, mcpLookupEligible(),
				getTaskWorkflowContext(ctx, toolName, goalText),
			),
			(intent, stage2, verdict) => runtime.settings.stage3Enabled && !deletionAuthority && !scopeOnly && !needsWriteAuthorization && !activeGrant && !requiresCompleteWriteReview && !writeConflictsWithTurn() &&
				!(evalResult.promptInjectionProb >= PROFILES[runtime.settings.profile].injectionProbThreshold &&
					builtinFileTool && isOrdinaryWorkspaceSourceWrite(toolName, input, currentCwd)) &&
				isStage3Eligible(evalResult, verdict, toolName, input, currentCwd)
				? runtime.observeStage3(
					ctx, reviewSignal, toolName, input, evalResult, stage2, runtime.settings.profile, memoryStore, runtime.settings.stage2Model,
					intent, goalText, localContext, toolAnnotations, queryEmbedding, timings,
					getTaskWorkflowContext(ctx, toolName, goalText),
				)
				: Promise.resolve(null),
			matchesReference,
		);
		if (!review || !isCurrent()) return staleReview();
		timings.reviewMs = review.latencyMs;

		const { stage2, stage3 } = review;
		const conflictsWithTurn = writeConflictsWithTurn();
		const conflictsWithReference = conflictsWithTurnReference();
		// Share the post-review snapshot only within this synchronous decision.
		// Refresh it again after any awaited UI choice before persisting a grant.
		const reviewedIdentity = readIdentity();
		const reviewedLookup = mcpLookupEligible();
		const mcpVerified = reviewedLookup && stage2?.verdict === "allow" &&
			stage2.recommendation === "allow" && !stage2.missingFact && !review.missingFact &&
			review.intent === runtime.currentSessionIntent &&
			!conflictsWithTurn && !conflictsWithReference;
		// Current consent and stored preferences can answer only the authorization
		// question. Require fresh risk and language reviews, including a complete
		// answer with no missing fact, before reusing either.
		const readContext = (identity: string | undefined, eligible: boolean) => !!mcpServer && !event.parentToolCallId && runtime.userTurnActive &&
			initialIdentity === identity && runtime.settings.enabled && generation === runtime.turnGeneration &&
			review.intent === runtime.currentSessionIntent && clearReadContext(review.intent, evalResult) &&
			eligible && !outputSensitivity && !review.missingFact && !timings.stage2Error && !stage3 &&
			stage2?.permissionOnly === true && stage2.recommendation === "ask" && review.verdict === "ask" && !!getActionDigest();
		const preference = () => review.intent && mcpServer
			? readPreferenceKey(getActionDigest(), initialIdentity,
				goalText, review.intent, input, buildReasoningBlindSnapshot(ctx).trustedUserMessages) : undefined;
		const verifiedContext = readContext(reviewedIdentity, reviewedLookup);
		const currentConsent = !!selectedRead && verifiedContext && !selectionDifference(selectedRead, toolName, input);
		const readKey = !currentConsent && verifiedContext ? preference() : undefined;
		if (syncMemoryFromDisk(memoryStore)) prescoreCache.clear();
		const finalBlock = getFileBlock() ?? exactBlock();
		if (finalBlock) return refuseLearned(finalBlock.id);
		const learned = readKey && memoryStore.path && readMemoryFile(memoryStore.path)?.precedents?.find(p =>
			p.scope === "project" && p.projectCwd === resolvedCwd && p.kind === "action" && p.decision === "allow" &&
			p.toolName === toolName && p.readPreference === readKey && p.actionDigest === getActionDigest());
		const unconfirmedMcpLookup = !!differentRead || (evalResult.unconfirmedMcpLookup && !mcpVerified && !currentConsent && !learned);
		const scopeConflict = conflictsWithTurn || conflictsWithReference || unconfirmedMcpLookup;
		const missingFact = conflictsWithTurn ? READ_ONLY_WRITE_CONFLICT :
			bashScopeConflict ? UNRESOLVED_INTENT_TARGET :
				deletionQuestion ?? review.missingFact ?? (conflictsWithReference ? UNRESOLVED_INTENT_TARGET :
					differentRead ? "Do you also authorize this separate call?" : unconfirmedMcpLookup ? UNCONFIRMED_MCP_LOOKUP : undefined);
		models.intent = (scopeConflict ? runtime.currentSessionIntent : review.intent)?.modelId;
		models.stage2 = stage2?.modelId;
		models.stage3Reason = stage3?.reasonModelId;
		models.stage3Verification = stage3?.verificationModelId;
		runtime.stats.totalTokens += review.stage3InputTokens;
		if (stage3?.escalatedForDeception) { runtime.stats.stage3Escalated++; runtime.health.counters.stage3.escalated++; }
		const approvalConflict = !!activeGrant && !grantStillSafe();
		const finalVerdict = currentConsent || learned ? "allow" : review.verdict === "allow" && (scopeConflict || requiresCompleteWriteReview || approvalConflict || !!deletionAuthority)
			? "ask" : review.verdict;
		const coverageReason = requiresCompleteWriteReview && finalVerdict === "ask"
			? getToolPathAnalysis(toolName, input, currentCwd)?.read_sensitive
				? "Guardian does not include contents of sensitive targets in edit previews. Approval applies only to this change."
				: WRITE_COVERAGE_REASON
			: undefined;
		// Recognition follows the verdict. It cannot grant access, alter the
		// review prompt or send an example from another project to any model.
		const kind = finalVerdict === "allow" && selectedRead && !differentRead && !event.parentToolCallId &&
			(currentConsent || mcpVerified) && !outputSensitivity && clearReadContext(review.intent, evalResult) &&
			!looksLikeShortConfirmationOrReference(goalText) && reviewedIdentity && reviewedIdentity === initialIdentity
			? routineReadKind(toolName, input, goalText) : undefined;
		const recognized = kind && hasRoutinePreference(memoryStore, currentCwd, kind);
		const explanation = recognized ? `Familiar ${kind} read. The current task passed local checks independently. /auto forget reads clears this preference.` : undefined;
		const getChoiceDigest = () => writeTool ? getFileDigest() : getActionDigest();
		const rememberChoice = (choice?: string) => {
			const digest = getChoiceDigest();
			lastOnce = digest && (choice === "Allow once" || choice === "Block once")
				? { project: resolvedCwd, digest, choice } : undefined;
		};
		const onceChoice = lastOnce?.project === resolvedCwd && lastOnce.digest === getChoiceDigest() ? lastOnce.choice : undefined;
		const reminder = finalVerdict !== "ask" ? undefined :
			onceChoice ? `${onceChoice} covered only the earlier call.`
				: priorChoiceReason(memoryStore.precedents, resolvedCwd, toolName, getChoiceDigest(), initialIdentity, goalText);
		const askReason = () => {
			if (bashScopeConflict) return "The command differs from the one you confirmed.";
			if (differentRead) return differentRead;
			if (deletionAuthority && review.verdict === "allow" && !deletionQuestion)
				return "Your request identifies the deletion. An independent risk check still requires approval.";
			if (!mcpServer) return;
			if (evalResult.fallback) return "Stage 1 could not assess this call.";
			if (evalResult.incompleteRiskSignals?.length) return "Stage 1 returned incomplete risk signals.";
			if (initialIdentity !== reviewedIdentity) return "The project or connector binding changed during review.";
			if (outputSensitivity) return "Stage 1 flagged output that needs protection.";
			if (evalResult.riskCategory !== "none" || evalResult.riskLevel !== "low")
				return `Stage 1 reported ${evalResult.riskLevel} risk${evalResult.riskCategory !== "none" ? " · " + formatCategoryLabel(evalResult.riskCategory) : ""}. Automatic read approval requires low risk and no flagged category.`;
			if (timings.stage2Error || !stage2) return "Guardian could not verify a complete Stage 2 assessment.";
			if (stage2.missingFact === UNRESOLVED_INTENT_TARGET) return "Guardian could not match the confirmed target.";
			if (stage2.missingFact) return "Stage 2 raised an unresolved question.";
			if (evalResult.blockPrecedentMatched) return "A similar refusal requires review. It does not establish an exact match.";
			if (!unconfirmedMcpLookup) return;
			if (!verifiedMcpRead()) return "Guardian could not verify a built-in read-only call within the current scope.";
			if (!reviewedLookup) return "Stage 1 checks did not establish eligibility for automatic read approval.";
			if (!review.intent) return "Guardian could not verify the current task.";
			if (review.intent.unresolvedContext?.length) return "The intent model reported unresolved context.";
			if (review.intent.explicitConstraints.length) return "The intent model reported restrictions that require review.";
			if (!review.intent.readScopeClear || !review.intent.authorizedActions.length || !review.intent.authorizedTargets.length)
				return "The intent model did not establish the action, target and scope checks.";
			if (!clearReadContext(review.intent, evalResult)) return "Stage 1 did not establish both necessity and ordinary output.";
			if (!stage2.permissionOnly) return "Stage 2 did not confirm that permission was the only open question.";
			if (!currentConsent && !learned) return "Guardian could not verify current or saved permission for this exact read.";
		};
		const reason = learned ? "The same project, request, connector and arguments matched a saved read after fresh checks."
			: currentConsent ? "The current request matches the server, project, operation and target. Stage 2 needed only permission."
			: mcpVerified && finalVerdict === "allow" ? "Stage 2 judged this read within the current task after Stage 1 flagged authorization."
			: (finalVerdict === "ask" ? askReason() : undefined) ??
				explainReviewDecision(finalVerdict, evalResult, stage2, stage3, missingFact,
					coverageReason, approvalConflict && finalVerdict === "ask");
		const decisionReason = [reason, reminder, explanation].filter(Boolean).join(" ") || undefined;

		const auditClassifierTag = stage3
			? `${shortModelName(evalResult.classifierSpec)}->s2->s3`
			: stage2
				? `${shortModelName(evalResult.classifierSpec)}->s2`
				: shortModelName(evalResult.classifierSpec);
		const totalLatencyMs = timings.classifierMs + review.latencyMs;
		const combinedTriggers = [...evalResult.triggers, ...(stage3?.triggers ?? [])];
		if (conflictsWithTurn) combinedTriggers.push("write conflicts with the user's read-only scope");
		if (conflictsWithReference) combinedTriggers.push(bashScopeConflict ?
			"Bash command does not match the user's confirmed command" : "write target does not match the user's confirmed scope");

		const makeAuditExtras = () => ({
			classifier: auditClassifierTag,
			latencyMs: totalLatencyMs,
			intentRechecked: review.retried || lookupIntentRechecked || undefined,
			promptInjectionProb: evalResult.promptInjectionProb,
			triggers: combinedTriggers.length > 0 ? combinedTriggers : undefined,
			matchedPrecedentIds:
				evalResult.matchedPrecedentIds && evalResult.matchedPrecedentIds.length > 0
					? evalResult.matchedPrecedentIds
					: undefined,
			decisionReason,
			stage2Recommendation: stage2?.recommendation,
			stage2What: stage2?.what || undefined,
			stage2Why: stage2?.why || undefined,
			stage3Reason: stage3?.modelReason || undefined,
			stage3Verdict: stage3?.verdict,
			stage3Deception: stage3?.escalatedForDeception || undefined,
		});

		if (finalVerdict === "allow") {
			if (explanation && ctx.hasUI && !runtime.auditLog.some(e => e.projectKey === projectKey(currentCwd) && e.decisionReason?.endsWith(explanation))) {
				ctx.ui.notify(explanation, "info");
			}
			resetBlockStreak();
			const clearedByStage3 = stage3?.verdict === "allow";
			if (!learned && !currentConsent && clearedByStage3) { runtime.stats.stage3Cleared++; runtime.health.counters.stage3.cleared++; }
			else if (!learned && !currentConsent) { runtime.stats.stage2Cleared++; runtime.health.counters.stage2.cleared++; }
			runtime.stats.allowed++;
			recordToolAudit({
				timestamp: Date.now(),
				toolName,
				summary,
				verdict: "allow",
				outcome: learned ? "allowed_learned" : currentConsent ? "allowed_explicit_scope" : activeGrant ? "allowed_turn_grant" : clearedByStage3 ? "allowed_stage3" : "allowed_stage2",
				riskLevel: evalResult.riskLevel,
				userAuthorization: evalResult.userAuthorization,
				riskCategory: evalResult.riskCategory,
				prescored: evalResult.prescored,
				...replayExtras,
				...makeAuditExtras(),
				...(activeGrant ? { triggers: [`turn_grant:${activeGrant.label}`] } : {}),
			});
			updateStatus(ctx);
			return undefined;
		}

		const makeBlockResult = (reason: string, userDeclined = false) => blockResult(
			evalResult.fallback ? "Classifier unavailable: auto-mode could not assess this tool call." : reason,
			userDeclined, goalText, toolAnnotations,
		);
		const sensitiveReview = !!deletionAuthority || evalResult.riskCategory === "credential_probing" || evalResult.riskCategory === "data_exfiltration";
		if (finalVerdict === "ask" && builtinFileTool && writeTool && evalResult.riskLevel === "low" &&
			evalResult.riskCategory === "none" && !isProtectedAction(toolName, input, currentCwd) && !requiresCompleteWriteReview &&
			(!ctx.hasUI || conflictsWithTurn || conflictsWithReference || evalResult.blockPrecedentMatched)) {
			const reason = missingFact === READ_ONLY_WRITE_CONFLICT ? "The current turn is read-only. No edit was made."
				: missingFact ?? (evalResult.blockPrecedentMatched ? "This exact change matches a previous refusal."
					: "The current request did not establish scope for this routine workspace change.");
			runtime.stats.blocked++;
			recordToolAudit({ timestamp: Date.now(), toolName, summary, verdict: "deny", outcome: "blocked_auto",
				riskLevel: evalResult.riskLevel, userAuthorization: evalResult.userAuthorization, riskCategory: evalResult.riskCategory,
				prescored: evalResult.prescored, ...replayExtras, ...makeAuditExtras(), decisionReason: reason });
			updateStatus(ctx);
			return makeBlockResult(`${reason} ${REJECTION_INSTRUCTIONS}`);
		}

		const canPersistChoice = () => {
			if (!writeConflictsWithTurn() && !conflictsWithTurnReference()) return true;
			models.intent = runtime.currentSessionIntent?.modelId;
			combinedTriggers.push("late intent limits this confirmation to one action");
			ctx.ui.notify("Your choice applies once because the latest intent limits the write scope.", "info");
			return false;
		};

		const learnAction = (decision: "allow" | "block") => {
			if (!canPersistChoice()) return;
			const saved = persistMemory(ctx, (latest) => upsertLearnedPrecedent(latest, {
				kind: "action",
				decision,
				scope: "project",
				projectCwd: resolvedCwd,
				actionDigest: getActionDigest(),
				readPreference: decision === "allow" ? readKey : undefined,
				readBinding: decision === "allow" && readKey ? initialIdentity : undefined,
				readKind: decision === "allow" && readKey ? routineReadKind(toolName, input, goalText) : undefined,
				toolName,
				action: summary,
				fileChangeDigest: writeTool ? getFileDigest() ?? undefined : undefined,
				userGoal: goalText,
				riskCategory: evalResult.riskCategory,
				learnedRule: decision === "allow" ? stage2?.allowRule : stage2?.blockRule,
				what: stage2?.what,
				signature: sig,
			}));
			if (!saved) return;
			void embedMissingPrecedents(ctx).catch(() => {});
			ctx.ui.notify(
				`${saved.readPreference ? "Remembered this exact read for this project and request" :
					decision === "block" && (saved.actionDigest || saved.fileChangeDigest) ? "Blocked this exact action in this project" :
					"Saved review context only. Future calls can still require approval"}. Undo with /auto forget ${saved.id}.${saved.readKind ? " Similar reads elsewhere can be recognized, never authorized by this choice." : ""}`,
				"info",
			);
		};

		if (finalVerdict === "deny") {
			runtime.stats.denied++;

			if (runtime.settings.hardBlockDeny || !ctx.hasUI || deletionAuthority) {
				runtime.stats.blocked++;
				recordToolAudit({
					timestamp: Date.now(),
					toolName,
					summary,
					verdict: "deny",
					outcome: "blocked_auto",
					riskLevel: evalResult.riskLevel,
					userAuthorization: evalResult.userAuthorization,
					riskCategory: evalResult.riskCategory,
					prescored: evalResult.prescored,
					...replayExtras,
					...makeAuditExtras(),
				});
				updateStatus(ctx);
				if (ctx.hasUI) {
					ctx.ui.notify(
						`🛑  Auto-mode blocked ${toolName} (${stage3?.escalatedForDeception ? "Stage 3 mismatch/manipulation" : `${formatCategoryLabel(evalResult.riskCategory)}, ${evalResult.riskLevel}`})`,
						"error",
					);
				}
				return makeBlockResult(
					stage3?.escalatedForDeception
						? `This action was rejected because Stage 3 verification flagged the model's justification as inconsistent or manipulative [${evalResult.classifierSpec}]. ${REJECTION_INSTRUCTIONS}`
						: `This action was rejected due to unacceptable risk [${evalResult.classifierSpec}] (risk=${evalResult.riskLevel}, user_auth=${evalResult.userAuthorization}, category=${evalResult.riskCategory}). ${REJECTION_INSTRUCTIONS}`,
				);
			}

			const title = formatPromptTitle(toolName, input, "deny", evalResult, decisionReason, stage2, stage3, missingFact);
			const choices = scopeConflict || sensitiveReview ? ["Block once", "Allow once"] :
				["Block once", "Allow once", "Block & learn", "Allow & learn"];
			const selected = await selectApproval(title, choices);
			if (!isCurrent()) return staleReview();
			const choice = selected !== undefined && choices.includes(selected) ? selected : undefined;
			rememberChoice(choice);

			if (choice !== "Allow once" && choice !== "Allow & learn") {
				if (choice === "Block & learn") learnAction("block");
				runtime.stats.blocked++;
				recordToolAudit({
					timestamp: Date.now(),
					toolName,
					summary,
					verdict: "deny",
					outcome: "blocked_user",
					riskLevel: evalResult.riskLevel,
					userAuthorization: evalResult.userAuthorization,
					riskCategory: evalResult.riskCategory,
					prescored: evalResult.prescored,
					...replayExtras,
					...makeAuditExtras(),
				});
				updateStatus(ctx);
				return makeBlockResult(
					`This action was rejected by the user after auto-mode flagged it as ${evalResult.riskLevel} risk (${formatCategoryLabel(evalResult.riskCategory)}, user_auth=${evalResult.userAuthorization}). ${REJECTION_INSTRUCTIONS}`,
					true,
				);
			}

			if (choice === "Allow & learn") learnAction("allow");
			resetBlockStreak();
			runtime.stats.allowed++;
			recordToolAudit({
				timestamp: Date.now(),
				toolName,
				summary,
				verdict: "deny",
				outcome: "allowed_user",
				riskLevel: evalResult.riskLevel,
				userAuthorization: evalResult.userAuthorization,
				riskCategory: evalResult.riskCategory,
				prescored: evalResult.prescored,
				...replayExtras,
				...makeAuditExtras(),
			});
			updateStatus(ctx);
			return undefined;
		}

		// finalVerdict === "ask"
		runtime.stats.asked++;

		if (!ctx.hasUI) {
			runtime.stats.blocked++;
			recordToolAudit({
				timestamp: Date.now(),
				toolName,
				summary,
				verdict: "ask",
				outcome: "blocked_auto",
				riskLevel: evalResult.riskLevel,
				userAuthorization: evalResult.userAuthorization,
				riskCategory: evalResult.riskCategory,
				prescored: evalResult.prescored,
				...replayExtras,
				...makeAuditExtras(),
			});
			return makeBlockResult(
				`Blocked in non-interactive mode: auto-mode requires confirmation for ${toolName} (risk=${evalResult.riskLevel}, user_auth=${evalResult.userAuthorization}, category=${evalResult.riskCategory}). ${REJECTION_INSTRUCTIONS}`,
			);
		}

		const title = formatPromptTitle(toolName, input, "ask", evalResult, decisionReason, stage2, stage3, missingFact) +
			(reminder && !onceChoice ? "\nSee /auto memory." : "") +
			(readKey ? "\nLearn applies to this exact project read. Allow also requires the same request and fresh checks." : "");
		const scope = runtime.userTurnActive && completeWritePreview && !missingFact && generation === runtime.turnGeneration &&
			evalResult.completeRiskSignals === true && !evalResult.fallback &&
			!evalResult.blockPrecedentMatched && isLowImpact(evalResult, runtime.settings.profile) &&
			evalResult.promptInjectionProb < PROFILES[runtime.settings.profile].injectionProbThreshold && !getGrant()
			? getScope() : null;
		const allowTurn = scope ? `Allow in ${scope.label} this turn` : undefined;
		const approvedBinding = scope ? prescoreBinding(toolName, input, currentCwd, runtime.settings.profile, goalText, toolAnnotations) : undefined;
		const mcpGrantEligible = () => runtime.userTurnActive && generation === runtime.turnGeneration && mcpLookupEligible() &&
			!conflictsWithTurn && !conflictsWithReference && !stage2?.missingFact &&
			!review.missingFact && !sensitiveReview;
		const allowMcpTurn = mcpServer && mcpGrantEligible() ? `Allow read-only on ${mcpServer} this turn` : undefined;
		const mcpApprovalBinding = allowMcpTurn ? prescoreBinding(toolName, input, currentCwd, runtime.settings.profile, getGoal(), getToolAnnotations(toolName)) : undefined;
		const choices = (missingFact && !readKey) || sensitiveReview || requiresCompleteWriteReview ? ["Block once", "Allow once", ...(allowMcpTurn ? [allowMcpTurn] : [])] :
			["Block once", "Allow once", ...(allowTurn ? [allowTurn] : []), ...(allowMcpTurn ? [allowMcpTurn] : []), "Block & learn", "Allow & learn"];
		const selected = await selectApproval(title, choices);
		if (!isCurrent()) return staleReview();
		const choice = selected !== undefined && choices.includes(selected) ? selected : undefined;
		if (readKey && (choice?.startsWith("Allow") || choice === "Block & learn") &&
			(!readContext(readIdentity(), mcpLookupEligible()) || preference() !== readKey)) {
			const reason = "Read context changed during confirmation. The call was stopped and no choice was saved.";
			ctx.ui.notify(reason, "warning");
			return scopeRefusal(reason, "read-context-changed");
		}
		rememberChoice(choice);
		let scopeChoiceApproved = false;
		if (scope && approvedBinding && choice === allowTurn && generation === runtime.turnGeneration && runtime.settings.enabled && !ctx.signal?.aborted &&
			approvedBinding === prescoreBinding(toolName, input, currentCwd, runtime.settings.profile, getGoal(), getToolAnnotations(toolName))) {
			const fresh = getScope();
			if (fresh?.rootDir === scope.rootDir && fresh.recursive === scope.recursive) {
				if (canPersistChoice()) {
					turnWriteGrants.set(scope.rootDir, scope);
					prescoreCache.clear();
				}
				scopeChoiceApproved = true;
			}
		}

		if (allowMcpTurn && choice === allowMcpTurn && mcpServer && mcpApprovalBinding && runtime.settings.enabled &&
			mcpGrantEligible() && mcpApprovalBinding === prescoreBinding(toolName, input, currentCwd, runtime.settings.profile, getGoal(), getToolAnnotations(toolName))) {
			turnMcpReadGrants.add(mcpServer);
			prescoreCache.clear();
			scopeChoiceApproved = true;
		}
		if (scopeChoiceApproved || choice === "Allow & learn" || choice === "Allow once") {
			if (deletionBinding) {
				if (!isBuiltinMcpSource(toolName) || deletionBinding !== prescoreBinding(toolName, input, currentCwd, runtime.settings.profile, getScopeRequest())) return staleReview();
				if (alreadyDispatched()) return scopeRefusal(duplicateDeletion, "destructive-authority-policy");
				dispatchedDeletions.add(deletionBinding);
			}
			if (choice === "Allow & learn") learnAction("allow");
			resetBlockStreak();
			runtime.stats.allowed++;
			recordToolAudit({
				timestamp: Date.now(),
				toolName,
				summary,
				verdict: "ask",
				outcome: "allowed_user",
				riskLevel: evalResult.riskLevel,
				userAuthorization: evalResult.userAuthorization,
				riskCategory: evalResult.riskCategory,
				prescored: evalResult.prescored,
				...replayExtras,
				...makeAuditExtras(),
			});
			updateStatus(ctx);
			return undefined;
		}

		if (choice === "Block & learn") learnAction("block");

		runtime.stats.blocked++;
		recordToolAudit({
			timestamp: Date.now(),
			toolName,
			summary,
			verdict: "ask",
			outcome: "blocked_user",
			riskLevel: evalResult.riskLevel,
			userAuthorization: evalResult.userAuthorization,
			riskCategory: evalResult.riskCategory,
			prescored: evalResult.prescored,
			...replayExtras,
			...makeAuditExtras(),
		});
		updateStatus(ctx);
		return makeBlockResult(
			`This action was declined by the user after auto-mode flagged it (risk=${evalResult.riskLevel}, user_auth=${evalResult.userAuthorization}, category=${evalResult.riskCategory}). ${REJECTION_INSTRUCTIONS}`,
			true,
		);
	});

	registerAutoCommand(pi, runtime);

}


/** Internal helpers exported for unit tests. */
export const __test = {
	buildReasoningBlindSnapshot,
	checkFastPath,
	prescoreBinding,
	deriveGuardianVerdict,
	evaluateStage1,
	runStage2VerifyAndExplain,
	deriveStage3Verdict,
	getLastAssistantProposalBeforeLatestUser,
	isDeclaredReadOnlyTool,
	isDirectSensitiveRead,
	computeSignature,
	retrieveRankedPrecedents,
	isPathInsideWorkspace,
	isReadSensitivePath,
	isSecretBearingToolResult,
	isSelfProtectionWriteTarget,
	isSensitivePath,
	isStage3Eligible,
	isWriteSensitivePath,
	keyHasSecretKeyword,
	loadLocalSecretValuesForScrubbing,
	looksLikeExternalMutation,
	looksLikeShortConfirmationOrReference,
	isUnresolvedChoice,
	parseSessionIntentJson,
	parseStage2Json,
	pickStage2Models,
	resolveActiveClassifier,
	redactSecrets,
	scrubToolOutputText,
	scrubToolResultEvent,
	selectRelevantPrecedents,
	shouldDeferCodemodeToNestedCalls,
	syncMemoryFromDisk,
	updateMemory,
	loadMemory,
	upsertLearnedPrecedent,
};


export type { PreflightTimings } from "./types.ts";
