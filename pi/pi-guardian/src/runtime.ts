import { configuredEmbeddingModel } from "./pi-config.ts";
import { readSelection } from "./lookup-consent.ts";
import type { EmbeddingAdapters } from "./model-roles.ts";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import type { JsonObject } from "./review-context.ts";
import type { ExtensionAPI, ExtensionContext, ToolResultEvent } from "@earendil-works/pi-coding-agent";
import { mayUseReadOnlyBash } from "./bash-fast-path.ts";
import { type ActionSignature, encodeVector, isTrustedTool } from "./learning.ts";
import { AuditWriter } from "./audit-writer.ts";
import { conflictsWithStructuredScope } from "./structured-scope.ts";
import { explicitlyKeepsFilesUnchanged } from "./intent-authority.ts";
import { recognizesContextualAction } from "./action-context.ts";
import { loadSettings, updateSettings, type AutoSettings, type SettingsChange } from "./settings.ts";
import { resolveEmbeddingBackend as resolveBackend, type EmbeddingBackend } from "./embeddings.ts";
import { resolveActiveClassifier, type ChatFailure } from "./pi-models.ts";
import { PROFILES } from "./policy.ts";
import { awaitProvider } from "./provider-request.ts";
import { INTENT_AWAIT_BUDGET_MS, MAX_HISTORY_ENTRIES, MAX_AUDIT_FILE_BYTES, MAX_MEMORY_RECORDS, MAX_PRESCORE_CACHE, getSettingsPath, getAuditLogPath, truncateText } from "./shared.ts";
import { type DecisionEvaluation, type AuditEntry, type ToolAnnotationHints } from "./types.ts";
import { isDirectSensitiveRead, type TurnWriteScope, computeTurnWriteScope, checkFastPath } from "./paths.ts";
import { loadLocalSecretValuesForScrubbing, redactEvidence, scrubToolResultEvent } from "./redaction.ts";
import { inProject, exactActionBlock, type QueryEmbedding, type MemoryRuntime, type LearnedMemoryStore, loadMemory, updateMemory, precedentRankText, isFileChangeTool, queryEmbeddingKey, computeSignature } from "./memory.ts";
import { isDeclaredReadOnlyTool, actionTextForRanking, hasCompleteWritePreview, prescoreBinding } from "./payload.ts";
import { type SessionIntent, extractUserText, type WorkflowStep, buildReasoningBlindSnapshot, looksLikeShortConfirmationOrReference, getConfirmedBashCommand, sameConfirmedCommand, getLastAssistantProposalBeforeLatestUser, containsIntentTarget, matchesIntentTargets } from "./intent.ts";
import { extractSessionIntent, evaluateStage1, runStage2VerifyAndExplain, runStage3ReasonAndVerify } from "./pi-review.ts";
import { SessionHealth, TrackedPrescoreCache, type EmbeddingStatus } from "./health.ts";

interface PrescoreEntry {
	workflowContextDigest?: string;
	turnGrant?: TurnWriteScope;
	builtinFileTool?: boolean;
	binding: string;
	promise: Promise<DecisionEvaluation | undefined>;
	intentUsed?: SessionIntent | null;
	createdAt: number;
}

export function createGuardianRuntime(pi: ExtensionAPI, adapters?: EmbeddingAdapters) {
	const resolveEmbeddingBackend = (ctx: ExtensionContext, model: string) =>
		resolveBackend(ctx, model, settings.embeddingAdapter, adapters);
	let sessionOverrides: Partial<AutoSettings> = {};
	let settings = loadSettings(getSettingsPath());
	const health = new SessionHealth();
	const persistSettings = (ctx: ExtensionContext, change: SettingsChange) => {
		let next: ReturnType<typeof updateSettings>;
		try {
			next = updateSettings(getSettingsPath(), change);
		} catch (error) {
			const reason = error instanceof SyntaxError
				? "fix the JSON in auto-mode.json"
				: (error as NodeJS.ErrnoException).code ?? "write failed";
			ctx.ui.notify(`Could not save guardian settings: ${reason}`, "error");
			return false;
		}
		const previous = settings;
		for (const key of Object.keys(next.patch) as Array<keyof AutoSettings>) delete sessionOverrides[key];
		settings = { ...next.settings, ...sessionOverrides };
		health.resetWarnings();
		if (previous.classifier !== settings.classifier) lastResolvedClassifierSpec = null;
		if (!settings.enabled || JSON.stringify(previous.stage2Model) !== JSON.stringify(settings.stage2Model)) {
			clearSessionIntent();
		}
		syncMemoryRuntime();
		prescoreCache.clear();
		return true;
	};
	const memoryStore = loadMemory();
	const auditLog: AuditEntry[] = [];
	const prescoreCache = new TrackedPrescoreCache<PrescoreEntry>(health);
	const persistMemory = <T>(ctx: ExtensionContext, mutate: (latest: LearnedMemoryStore) => T): T | undefined => {
		try {
			const result = updateMemory(memoryStore, mutate);
			prescoreCache.clear();
			return result;
		} catch (error) {
			ctx.ui.notify(`Could not save guardian memory: ${(error as NodeJS.ErrnoException).code ?? "write failed"}`, "error");
			return undefined;
		}
	};
	let lastResolvedClassifierSpec: string | null = null;
	let consecutiveBlocksThisRun = 0;
	let lastUserDecline: string | undefined;
	const resetBlockStreak = () => {
		consecutiveBlocksThisRun = 0;
		lastUserDecline = undefined;
	};
	let toolAnnotationCache: { builtAt: number; map: Map<string, ToolAnnotationHints> } | null = null;
	const getToolAnnotations = (toolName: string, refresh = false) => {
		if (refresh || !toolAnnotationCache || Date.now() - toolAnnotationCache.builtAt > 30_000 || !toolAnnotationCache.map.has(toolName)) {
			const map = new Map<string, ToolAnnotationHints>();
			try {
				for (const t of pi.getAllTools?.() ?? []) {
					if (t?.name && t.annotations) map.set(t.name, t.annotations);
				}
			} catch {
				// Older Pi versions may not expose tool hints.
			}
			toolAnnotationCache = { builtAt: Date.now(), map };
		}
		return toolAnnotationCache.map.get(toolName);
	};
	const syncMemoryRuntime = () => {
		const previous = memoryStore.runtime;
		const embeddingModel = configuredEmbeddingModel(settings);
		if (previous && previous.embeddingModel === embeddingModel && previous.embeddingAdapter === settings.embeddingAdapter &&
			previous.topK === settings.topK && previous.minSimilarity === settings.minSimilarity) return;
		const matchingRuntime = previous?.embeddingModel === embeddingModel && previous?.embeddingAdapter === settings.embeddingAdapter ? previous : undefined;
		memoryStore.runtime = {
			queryEmbeddings: matchingRuntime?.queryEmbeddings ?? new Map(),
			decodedEmbeddings: matchingRuntime?.decodedEmbeddings ?? new Map(),
			embeddingModel, embeddingAdapter: settings.embeddingAdapter,
			topK: settings.topK,
			minSimilarity: settings.minSimilarity,
			getAnnotations: getToolAnnotations,
		};
	};
	syncMemoryRuntime();

	let observedEmbedding: { runtime: MemoryRuntime; source: string } | undefined;
	const observeEmbedding = (rt: MemoryRuntime, backend: EmbeddingBackend | null) => {
		if (memoryStore.runtime !== rt) return;
		observedEmbedding = backend ? { runtime: rt, source: backend.source } : undefined;
	};
	const embeddingStatus = (cwd: string): EmbeddingStatus => {
		const eligible = memoryStore.precedents.filter(p => !p.readPreference && inProject(p, cwd));
		const rt = memoryStore.runtime;
		const source = observedEmbedding?.runtime === rt ? observedEmbedding?.source : undefined;
		return {
			enabled: settings.similarityBackend === "embeddings",
			model: rt?.embeddingModel ? truncateText(redactEvidence(rt.embeddingModel), 120) : undefined,
			sourceKnown: !!source, total: eligible.length,
			embedded: source ? eligible.filter(p => p.embedding?.source === source).length : 0,
		};
	};
	const refreshEmbeddingStatus = async (ctx: ExtensionContext) => {
		const rt = memoryStore.runtime;
		if (rt?.embeddingModel) observeEmbedding(rt, await resolveEmbeddingBackend(ctx, rt.embeddingModel));
		return embeddingStatus(ctx.cwd);
	};

	let lastQueryRequestId = 0;
	const pendingQueryEmbeddings = new Map<string, {
		cache: MemoryRuntime["queryEmbeddings"];
		signal?: AbortSignal;
		done: Promise<QueryEmbedding | null>;
	}>();
	const ensureQueryEmbedding = async (ctx: ExtensionContext, sig: ActionSignature, actionText: string): Promise<QueryEmbedding | null> => {
		const rt = memoryStore.runtime;
		if (!rt?.embeddingModel || !memoryStore.precedents.some(p => !p.readPreference && inProject(p, ctx.cwd))) return null;
		const finish = health.beginQuery();
		const cache = rt.queryEmbeddings;
		const signal = ctx.signal;
		const key = queryEmbeddingKey(sig, actionText);
		const requestId = ++lastQueryRequestId;
		const isActive = () => memoryStore.runtime?.queryEmbeddings === cache && !signal?.aborted && ctx.signal === signal;
		const backend = await resolveEmbeddingBackend(ctx, rt.embeddingModel);
		if (!isActive()) { finish("error", "aborted"); return null; }
		observeEmbedding(rt, backend);
		if (!backend || !memoryStore.precedents.some(p => !p.readPreference && inProject(p, ctx.cwd) && p.embedding?.source === backend.source)) {
			if (backend) { finish("miss"); void embedMissingPrecedents(ctx, backend).catch(() => {}); }
			else finish("error", "backend_unavailable");
			return null;
		}
		const cached = cache.get(key);
		if (cached?.source === backend.source) {
			cached.requestId = Math.max(requestId, cached.requestId);
			finish("hit");
			return cached;
		}

		// Share work only within the same model/endpoint and cancellation scope.
		const pendingKey = `${backend.source}:${key}`;
		let pending = pendingQueryEmbeddings.get(pendingKey);
		if (!pending || pending.cache !== cache || pending.signal !== signal) {
			const done = backend.embed(redactEvidence([key]).map((text) => truncateText(text, 2000))).then((vecs) => vecs?.[0]
				? { model: backend.model, source: backend.source, vector: Float32Array.from(vecs[0]) } : null);
			pending = { cache, signal, done };
			pendingQueryEmbeddings.set(pendingKey, pending);
		}
		try {
			const result = await pending.done;
			if (!isActive()) { finish("error", "aborted"); return null; }
			if (!result) { finish("error", "request_failed"); return null; }
			finish("miss", "recovered");
			// Use this attempt's vector locally even if a newer review owns the shared cache.
			if (requestId > (cache.get(key)?.requestId ?? 0)) {
				cache.set(key, { ...result, requestId });
				if (cache.size > 64) cache.delete(cache.keys().next().value!);
			}
			return result;
		} catch (error) {
			finish("error", "request_failed");
			throw error;
		} finally {
			if (pendingQueryEmbeddings.get(pendingKey) === pending) pendingQueryEmbeddings.delete(pendingKey);
		}
	};

	let embeddingBackfillRunning = false;
	const embedMissingPrecedents = async (ctx: ExtensionContext, selectedBackend?: EmbeddingBackend, rebind = false) => {
		const rt = memoryStore.runtime;
		const model = rt?.embeddingModel;
		if (!model || embeddingBackfillRunning || memoryStore.precedents.length === 0) return;
		embeddingBackfillRunning = true;
		const finish = health.beginBackfill(ctx);
		try {
			const backend = selectedBackend ?? await resolveEmbeddingBackend(ctx, model);
			if (memoryStore.runtime !== rt || ctx.signal?.aborted) { finish(false, embeddingStatus(ctx.cwd), "aborted"); return; }
			if (!backend || backend.model !== model) { observeEmbedding(rt, null); finish(false, embeddingStatus(ctx.cwd), "backend_unavailable"); return; }
			observeEmbedding(rt, backend);
			const missing = memoryStore.precedents.filter(p => !p.readPreference &&
				inProject(p, ctx.cwd) && (!p.embedding || rebind) &&
				p.embedding?.source !== backend.source).slice(0, MAX_MEMORY_RECORDS)
				.map((p) => ({ id: p.id, text: precedentRankText(p), embedding: p.embedding }));
			for (let i = 0; i < missing.length; i += 32) {
				const batch = missing.slice(i, i + 32);
				const vecs = await backend.embed(redactEvidence(batch.map((p) => p.text)).map((text) => truncateText(text, 2000)));
				if (memoryStore.runtime !== rt || ctx.signal?.aborted) { finish(false, embeddingStatus(ctx.cwd), "aborted"); return; }
				if (!vecs) { finish(false, embeddingStatus(ctx.cwd), "request_failed"); return; }
				if (!persistMemory(ctx, (latest) => {
					batch.forEach(({ id, text, embedding }, j) => {
						const current = latest.precedents.find((p) => p.id === id);
						if (current && precedentRankText(current) === text &&
							current.embedding?.source === embedding?.source && current.embedding?.b64 === embedding?.b64) {
							current.embedding = { model, source: backend.source, b64: encodeVector(vecs[j]) };
						}
					});
					return true;
				})) { finish(false, embeddingStatus(ctx.cwd), "persist_failed"); return; }
			}
			finish(true, embeddingStatus(ctx.cwd));
		} catch (error) {
			finish(false, embeddingStatus(ctx.cwd), ctx.signal?.aborted ? "aborted" : "request_failed");
			throw error;
		} finally {
			embeddingBackfillRunning = false;
		}
	};

	let currentSessionIntent: SessionIntent | null = null;
	let currentIntentError: ChatFailure | undefined;
	let pendingIntent: { controller: AbortController; promise: Promise<SessionIntent | null> } | null = null;
	let currentUserRequest: string | undefined;
	// Exact confirmations come from the transcript, not the asynchronous intent model.
	let confirmedBashCommand: string | undefined;
	let currentReadSelection: ReturnType<typeof readSelection>;
	const conflictsWithConfirmedBash = (toolName: string, input: Record<string, unknown>) =>
		toolName === "bash" && confirmedBashCommand !== undefined && !sameConfirmedCommand(confirmedBashCommand, input.command);
	let awaitingInitialUserMessage = false;
	let turnGeneration = 0;
	let turnReviewController = new AbortController();
	let userTurnActive = false;
	const turnWriteGrants = new Map<string, TurnWriteScope>();
	const turnMcpReadGrants = new Set<string>();
	const turnWorkflowTrace = new Map<string, { tool: string; target: string; binding?: string; status: WorkflowStep["status"] }>();
	// Only sensitivity decisions (no raw tool data) are retained until their result.
	const outputPolicies = new Map<string, { tool: string; binding?: string; mode: "scrub" | "withhold" }>();
	let outputPolicyOverflow = false;
	const dispatchedDeletions = new Set<string>();
	const invalidateTurnReviews = () => {
		const previous = turnReviewController;
		turnReviewController = new AbortController();
		turnGeneration++;
		turnWriteGrants.clear();
		turnMcpReadGrants.clear();
		turnWorkflowTrace.clear();
		dispatchedDeletions.clear();
		prescoreCache.clear();
		previous.abort();
	};
	const signalForTurn = (ctx: ExtensionContext) => {
		const signal = turnReviewController.signal;
		return ctx.signal ? AbortSignal.any([ctx.signal, signal]) : signal;
	};
	const isFileToolName = (name: string) => name === "read" || name === "write" || name === "edit";
	const hasBuiltinFileSource = (toolName: string) => {
		if (!isFileToolName(toolName)) return false;
		try { return pi.getAllTools?.().some(tool => tool.name === toolName && tool.sourceInfo?.source === "builtin") === true; }
		catch { return false; }
	};
	const isBuiltinFileTool = (toolName: string, parent?: string) => !parent && hasBuiltinFileSource(toolName);
	const isBuiltinMcpSource = (name: string) => {
		try {
			const matching = pi.getAllTools?.().filter(tool => tool.name === name);
			return matching?.length === 1 && matching[0]?.sourceInfo?.source === "builtin" && matching[0].sourceInfo?.path === "builtin:mcp";
		} catch { return false; }
	};
	const getTaskWorkflowContext = (ctx: ExtensionContext, name: string, request: string): JsonObject | undefined => {
		const snapshot = buildReasoningBlindSnapshot(ctx);
		let capability: JsonObject | undefined;
		try {
			const matching = pi.getAllTools?.().filter(tool => tool.name === name);
			if (matching?.length === 1 && matching[0]) {
				const registration = matching[0];
				const description = (registration as { description?: unknown }).description;
				const builtin = registration.sourceInfo?.source === "builtin";
				capability = { tool: name, provenance: builtin
					? registration.sourceInfo?.path === "builtin:mcp" ? "host_registered_builtin_mcp" : "host_registered_builtin"
					: "untrusted_registered_extension",
					...(builtin && typeof description === "string" ? { declared_description: truncateText(redactEvidence(description), 480) } : {}) };
			}
		} catch { /* No capability evidence; normal review still applies. */ }
		const currentRecorded = snapshot.trustedUserMessages.at(-1) === request;
		return {
			trust: "operational_observations_only_not_authorization",
			...(capability ? { registered_tool: capability } : {}),
			recent_completed_steps: snapshot.workflowSteps.map(step => ({
				...step, turn: currentRecorded ? step.turn : "previous",
			})),
			current_turn_dispatches: [...turnWorkflowTrace.values()].slice(-8).map(({ tool, target, status }) => ({ tool, target, status })),
		};
	};
	const workflowContextDigest = (context?: JsonObject) => context ? createHash("sha256").update(JSON.stringify(context)).digest("hex") : undefined;
	const allowsFileFastPath = (name: string) => !isFileToolName(name) || hasBuiltinFileSource(name);
	const writeScope = (toolName: string, input: Record<string, unknown>, cwd: string, parent?: string) =>
		isBuiltinFileTool(toolName, parent) ? computeTurnWriteScope(toolName, input, cwd) : null;
	const lookupGrant = (scope: TurnWriteScope | null) => {
		const stored = scope ? turnWriteGrants.get(scope.rootDir) : undefined;
		return stored?.recursive === scope?.recursive ? stored : undefined;
	};

	const clearSessionIntent = () => {
		const previous = pendingIntent;
		currentSessionIntent = null;
		currentIntentError = undefined;
		pendingIntent = null;
		currentUserRequest = undefined;
		confirmedBashCommand = undefined;
		currentReadSelection = undefined;
		userTurnActive = false;
		awaitingInitialUserMessage = false;
		invalidateTurnReviews();
		previous?.controller.abort();
	};

	const startSessionIntentRefresh = (ctx: ExtensionContext, request?: string) => {
		clearSessionIntent();
		if (!settings.enabled) return;
		currentUserRequest = request ?? buildReasoningBlindSnapshot(ctx).trustedUserMessages.at(-1);
		if (!currentUserRequest) return;
		userTurnActive = true;
		const controller = new AbortController();
		const signal = ctx.signal ? AbortSignal.any([ctx.signal, controller.signal]) : controller.signal;
		if (signal.aborted) return;
		const reply = currentUserRequest.trim().replace(/[,，](?= |$)/gu, "");
		const proposal = looksLikeShortConfirmationOrReference(reply)
			? getLastAssistantProposalBeforeLatestUser(ctx, currentUserRequest) : "";
		confirmedBashCommand = getConfirmedBashCommand(reply, proposal);
		currentReadSelection = readSelection(currentUserRequest, proposal);
		const finish = health.beginReview("intent", ctx);
		let failure: ChatFailure | undefined;
		const promise = extractSessionIntent(ctx, settings.stage2Model, currentUserRequest, signal, confirmedBashCommand, (error) => { failure = error; })
			.catch(() => { failure = "provider_error"; return null; })
			.then((intent) => {
				if (pendingIntent?.controller !== controller) { finish({ success: false, reason: "aborted" }); return null; }
				pendingIntent = null;
				if (signal.aborted) { finish({ success: false, reason: "aborted" }); return null; }
				finish({ success: !!intent, reason: failure });
				currentSessionIntent = intent;
				currentIntentError = intent ? undefined : failure;
				if (intent) {
					for (const [id, entry] of prescoreCache) {
						// Undefined means the prescore is still awaiting the turn intent.
						if (entry.intentUsed === null) prescoreCache.delete(id);
					}
				}
				return intent;
			});
		pendingIntent = { controller, promise };
	};

	const getSessionIntentReady = async (maxWaitMs = INTENT_AWAIT_BUDGET_MS): Promise<SessionIntent | null> => {
		const pending = pendingIntent;
		if (!pending || maxWaitMs <= 0) return currentSessionIntent;
		const deadline = Promise.withResolvers<null>();
		const timer = setTimeout(() => deadline.resolve(null), maxWaitMs);
		try {
			const result = await Promise.race([pending.promise, deadline.promise]);
			return result === currentSessionIntent ? result : null;
		} finally {
			clearTimeout(timer);
		}
	};

	const observeStage2: typeof runStage2VerifyAndExplain = async (...args) => {
		const finish = health.beginReview("stage2", args[0]);
		let reason: ChatFailure | undefined;
		const observer = args[19];
		args[19] = error => { reason = error; observer?.(error); };
		args[16] ??= { decisionMs: 0 };
		try {
			const result = await runStage2VerifyAndExplain(...args);
			// A truncated fail-safe ask/deny is usable for enforcement, but it
			// still represents provider degradation. A complete fallback clears
			// the timing error, so a recovered review counts as successful.
			const failure = args[16].stage2Error;
			finish({ success: !!result && !failure && !args[1]?.aborted,
				reason: args[1]?.aborted ? "aborted" : failure ?? reason });
			return result;
		} catch (error) {
			finish({ success: false, reason: args[1]?.aborted ? "aborted" : "provider_error" });
			throw error;
		}
	};
	const observeStage3: typeof runStage3ReasonAndVerify = async (...args) => {
		const finish = health.beginReview("stage3", args[0]);
		let reason: ChatFailure | undefined;
		const observer = args[16];
		args[16] = error => { reason = error; observer?.(error); };
		try {
			const result = await runStage3ReasonAndVerify(...args);
			const success = !!result && !result.incompleteSignals?.length && !result.triggers.includes("stage3_verify_error");
			finish({ success, reason: args[1]?.aborted ? "aborted" : reason });
			return result;
		} catch (error) {
			finish({ success: false, reason: args[1]?.aborted ? "aborted" : "provider_error" });
			throw error;
		}
	};

	let stats = {
		evaluated: 0,
		fastPath: 0,
		prescoredHits: 0,
		stage2Cleared: 0,
		stage3Cleared: 0,
		stage3Escalated: 0,
		secretsScrubbed: 0,
		allowed: 0,
		asked: 0,
		denied: 0,
		blocked: 0,
		totalTokens: 0,
	};

	pi.registerFlag("no-auto", {
		description: "Disable auto-mode safety guardian for this session",
		type: "boolean",
		default: false,
	});

	pi.registerFlag("auto-profile", {
		description: "Deprecated compatibility flag; Guardian now has one policy",
		type: "string",
	});

	pi.registerFlag("auto-model", {
		description: "Stage 1 decision/classifier model spec (auto or provider/model ID)",
		type: "string",
	});

	pi.registerFlag("auto-stage2-model", {
		description: "Stage 2 verifier/explainer model spec (auto | session | <provider>/<modelId>)",
		type: "string",
	});

	pi.registerFlag("no-auto-stage3", {
		description: "Disable Stage 3 model-reason + decision-model verification for this session",
		type: "boolean",
		default: false,
	});

	const emitState = () => {
		pi.events.emit("auto-mode:state", {
			enabled: settings.enabled,
			profile: settings.profile,
			hardBlockDeny: settings.hardBlockDeny,
			classifier: settings.classifier,
			stage3Enabled: settings.stage3Enabled,
			activeModel: lastResolvedClassifierSpec,
			stats: { ...stats },
		});
	};

	const updateStatus = (ctx: ExtensionContext | undefined) => {
		emitState();
		if (!ctx?.hasUI) return;
		const label = settings.enabled ? "Guardian: on" : "Guardian: off";
		const counts = settings.enabled && (stats.asked || stats.blocked)
			? ` · ${stats.asked} asked · ${stats.blocked} blocked`
			: "";
		const color = !settings.enabled ? "dim" : stats.blocked ? "warning" : "accent";
		ctx.ui.setStatus("auto-mode", (ctx.ui.theme?.fg(color, label) ?? label) + counts);
	};

	pi.events.on("auto-mode:query", () => {
		emitState();
	});

	const auditCoverage = new Map<string, { completed: number; prompted: number }>();
	let auditWriteFailed = false;
	const auditWriter = new AuditWriter(() => {
		auditWriteFailed = true;
	}, () => { auditWriteFailed = false; });
	const recordAudit = (entry: AuditEntry) => {
		// The codemode wrapper delegates authorization to its children; counting
		// it would inflate the denominator and count the decisions twice.
		if (entry.outcome === "deferred_nested") return;
		const fast = entry.outcome === "fast_path";
		health.recordDecision(entry);
		const healthDelta = health.takeDelta();
		const sanitized = fast ? { ...entry, summary: "(arguments not retained)" } : redactEvidence(entry);
		if (entry.projectKey) {
			const coverage = auditCoverage.get(entry.projectKey) ?? { completed: 0, prompted: 0 };
			coverage.completed++;
			if (sanitized.prompted) coverage.prompted++;
			auditCoverage.set(entry.projectKey, coverage);
		}
		auditLog.push(sanitized);
		// Keep no command text, paths, or arguments for an auto-allowed fast path.
		if (auditLog.length > MAX_HISTORY_ENTRIES) {
			auditLog.splice(0, auditLog.length - MAX_HISTORY_ENTRIES);
		}
		const persisted = fast ? {
			projectKey: entry.projectKey, timestamp: entry.timestamp, classifier: entry.classifier, toolName: entry.toolName,
			verdict: "allow", outcome: "fast_path", prompted: false,
			...(entry.timings ? { timings: { decisionMs: entry.timings.decisionMs } } : {}),
		} : sanitized;
		auditWriter.enqueue(getAuditLogPath(), JSON.stringify({ ...persisted, health: healthDelta ?? {} }), MAX_AUDIT_FILE_BYTES, health.beginAuditWrite());
	};

	const prunePrescoreCache = () => {
		if (prescoreCache.size <= MAX_PRESCORE_CACHE) return;
		const oldest = Array.from(prescoreCache.entries())
			.sort((a, b) => a[1].createdAt - b[1].createdAt)
			.slice(0, prescoreCache.size - MAX_PRESCORE_CACHE);
		for (const [k] of oldest) prescoreCache.delete(k);
	};

	pi.on("session_shutdown", async (event) => {
		clearSessionIntent();
		outputPolicies.clear();
		outputPolicyOverflow = false;
		if (event.reason === "quit" || event.reason === "reload") await auditWriter.close();
		else await auditWriter.flush();
	});
	pi.on("session_start", async (_event, ctx) => {
		sessionOverrides = {};
		if (pi.getFlag("no-auto") === true) {
			sessionOverrides.enabled = false;
		}
		const flagModel = pi.getFlag("auto-model");
		if (typeof flagModel === "string" && flagModel.trim()) {
			sessionOverrides.classifier = flagModel.trim();
		}
		const flagStage2 = pi.getFlag("auto-stage2-model");
		if (typeof flagStage2 === "string" && flagStage2.trim()) {
			sessionOverrides.stage2Model = flagStage2.trim();
		}
		if (pi.getFlag("no-auto-stage3") === true) {
			sessionOverrides.stage3Enabled = false;
		}
		settings = { ...loadSettings(getSettingsPath()), ...sessionOverrides };
		resetBlockStreak();
		clearSessionIntent();
		health.reset();
		observedEmbedding = undefined;
		syncMemoryRuntime();
		if (settings.enabled) void embedMissingPrecedents(ctx).catch(() => {});
		stats = {
			evaluated: 0,
			fastPath: 0,
			prescoredHits: 0,
			stage2Cleared: 0,
			stage3Cleared: 0,
			stage3Escalated: 0,
			secretsScrubbed: 0,
			allowed: 0,
			asked: 0,
			denied: 0,
			blocked: 0,
			totalTokens: 0,
		};
		lastResolvedClassifierSpec = null;
		updateStatus(ctx);
		if (!settings.enabled) return;
		const classifier = settings.classifier;
		void resolveActiveClassifier(ctx, classifier)
			.then((c) => {
				if (!settings.enabled || settings.classifier !== classifier) return;
				lastResolvedClassifierSpec = c.spec;
				updateStatus(ctx);
			})
			.catch(() => {});
	});

	pi.on("before_agent_start", async (event, ctx) => {
		resetBlockStreak();
		if (!settings.enabled) { clearSessionIntent(); return; }
		if (event?.messageType === undefined || event.messageType === "user") {
			startSessionIntentRefresh(ctx, extractUserText(event?.prompt, 1600, loadLocalSecretValuesForScrubbing()));
			awaitingInitialUserMessage = true;
		} else {
			startSessionIntentRefresh(ctx, "");
		}
	});

	pi.on("agent_start", async () => {
		resetBlockStreak();
		prescoreCache.clear();
	});

	pi.on("message_start", (event, ctx) => {
		if (event.message.role !== "user") return;
		if (!settings.enabled) { clearSessionIntent(); return; }
		const request = extractUserText(event.message.content, 1600, loadLocalSecretValuesForScrubbing());
		// Pi delivers the initial prompt here too, but queued user messages can arrive
		// within the same run without going through before_agent_start.
		const matchesInitial = awaitingInitialUserMessage && request === currentUserRequest;
		awaitingInitialUserMessage = false;
		if (!matchesInitial) startSessionIntentRefresh(ctx, request);
		else invalidateTurnReviews();
	});

	pi.on("agent_settled", async () => {
		resetBlockStreak();
		clearSessionIntent();
	});

	const usesDefaultBash = (): boolean => {
		try {
			const host = pi.getSettings?.();
			const tools = pi.getAllTools?.().filter(tool => tool.name === "bash");
			return !!host && !host.shellPath && !host.shellCommandPrefix &&
				tools?.length === 1 && tools[0].sourceInfo?.source === "builtin";
		} catch {
			return false;
		}
	};

	// Pi preflights siblings before running them concurrently. Use the actual
	// assistant batch, not a streamed prefix, for any filesystem-based decision.
	const getAssistantBatch = (ctx: ExtensionContext) => {
		try {
			const entries = ctx.sessionManager.getBranch();
			for (let i = entries.length - 1; i >= 0; i--) {
				const entry = entries[i];
				if (entry?.type !== "message") continue;
				const message = entry.message;
				if (message?.role === "user") return undefined;
				if (message?.role !== "assistant") continue;
				if (!Array.isArray(message.content)) return undefined;
				return message.content.filter(part => part?.type === "toolCall");
			}
		} catch { /* No authoritative batch context: stay gated. */ }
		return undefined;
	};
	const isLoneAssistantTool = (ctx: ExtensionContext, id: string): boolean => {
		const batch = getAssistantBatch(ctx);
		return batch?.length === 1 && batch[0]?.id === id && batch[0].name === "bash";
	};
	const isBuiltinWriteBatch = (ctx: ExtensionContext, id: string, name: string) => {
		const batch = getAssistantBatch(ctx);
		return batch?.some(call => call.id === id && call.name === name) === true &&
			batch.every(call => isBuiltinFileTool(call.name));
	};
	const hasPendingWriteIntent = (toolName: string) =>
		(toolName === "write" || toolName === "edit") && pendingIntent !== null && PROFILES[settings.profile].fastPathSafeLocalEdits;
	const allowsFastPathForTurn = (toolName: string, input: Record<string, unknown>, cwd: string) => {
		if (!userTurnActive || (toolName !== "write" && toolName !== "edit")) return true;
		const intent = currentSessionIntent;
		if (intent?.workspaceChanges !== "requested" || intent.explicitConstraints.length > 0) return false;
		const request = currentUserRequest ?? "";
		const targets = intent.referenceTargets ?? intent.authorizedTargets.filter((target) => containsIntentTarget(request, target));
		// An unresolved reference is an explicit empty scope, not unrestricted work.
		if (!targets.length) return intent.referenceTargets === undefined && intent.authorizedTargets.length === 0;
		return matchesIntentTargets(targets, toolName, input, cwd);
	};

	/**
	 * Speculative background pre-scoring:
	 * As soon as a tool call finishes streaming (`toolcall_end`), kick off Stage 1 in the background
	 * so parallel tool calls overlap their classifier latency instead of blocking sequentially.
	 */
	pi.on("message_update", async (event, ctx) => {
		if (!settings.enabled) return;
		if (event.message.role !== "assistant") return;
		const ev = event.assistantMessageEvent;
		if (ev.type !== "toolcall_end") return;

		const toolCall = ev.toolCall;
		const id = toolCall?.id;
		const toolName = toolCall?.name;
		if (!id || !toolName) return;
		if (prescoreCache.has(id)) return;

		const input =
			toolCall.arguments && typeof toolCall.arguments === "object"
				? (toolCall.arguments as Record<string, unknown>)
				: {};
		const cwd = ctx.cwd || process.cwd();
		const builtinFileTool = isBuiltinFileTool(toolName);
		const matchingGrant = lookupGrant(builtinFileTool ? computeTurnWriteScope(toolName, input, cwd) : null);
		const grant = matchingGrant && hasCompleteWritePreview(toolName, input, cwd) ? matchingGrant : undefined;
		if (isDirectSensitiveRead(toolName, input, cwd)) return;
		if (toolName === "bash") {
			if (settings.profile !== "strict" && usesDefaultBash() && mayUseReadOnlyBash(input.command)) return;
		} else if (!matchingGrant && allowsFileFastPath(toolName) && allowsFastPathForTurn(toolName, input, cwd) &&
			checkFastPath(toolName, input, cwd, settings.profile, getToolAnnotations) !== null) return;
		if (isTrustedTool(toolName, settings.trustedTools)) return;
		// Supported actions need facts from the final call, not a speculative filesystem/ref snapshot.
		if (recognizesContextualAction(toolName, input)) return;

		const request = currentUserRequest ?? buildReasoningBlindSnapshot(ctx).trustedUserMessages.at(-1) ?? "";
		if ((isFileChangeTool(toolName) && explicitlyKeepsFilesUnchanged(request)) || conflictsWithStructuredScope(toolName, input, request)) return;
		// Dispatch checks disk again. A stale refusal here can only skip speculation.
		if (exactActionBlock(memoryStore, toolName, input, cwd)) return;
		const hints = getToolAnnotations(toolName);
		const workflowContext = getTaskWorkflowContext(ctx, toolName, request);
		const binding = prescoreBinding(toolName, input, cwd, settings.profile, request, hints);
		if (!binding) return;
		const { classifier, profile } = settings;
		const mayUseWriteFastPath = !matchingGrant && hasPendingWriteIntent(toolName);
		const reviewSignal = signalForTurn(ctx);
		const embedding = awaitProvider(reviewSignal, () => ensureQueryEmbedding(ctx, computeSignature(toolName, input, cwd, hints), actionTextForRanking(toolName, input))).catch(() => null);
		// A verified lookup must wait for the same scope as foreground review.
		// A shorter timeout would discard and repeat the decision on late intent.
		const waitMs = isDeclaredReadOnlyTool(toolName, hints) && isBuiltinMcpSource(toolName) ? INTENT_AWAIT_BUDGET_MS : 600;
		const promise = getSessionIntentReady(waitMs).then(async (intent) => {
			const queryEmbedding = await embedding;
			if (prescoreCache.get(id) !== entry || intent !== currentSessionIntent || reviewSignal.aborted) return;
			if (mayUseWriteFastPath && allowsFileFastPath(toolName) && allowsFastPathForTurn(toolName, input, cwd) &&
				checkFastPath(toolName, input, cwd, profile, getToolAnnotations) !== null) {
				prescoreCache.delete(id);
				return;
			}
			entry.intentUsed = intent;
			return evaluateStage1(
				ctx,
				reviewSignal,
				classifier,
				toolName,
				input,
				profile,
				memoryStore,
				undefined,
				true,
				intent,
				hints,
				request,
				undefined,
				grant ? [grant.rootDir] : [],
				builtinFileTool,
				undefined,
				queryEmbedding,
				workflowContext,
			);
		});
		const entry: PrescoreEntry = { binding, promise, createdAt: Date.now(), turnGrant: grant, builtinFileTool,
			workflowContextDigest: workflowContextDigest(workflowContext) };
		// Prevent unhandled rejection warnings if the turn is aborted before `tool_call` runs
		void promise.catch(() => {});
		prescoreCache.set(id, entry);
		prunePrescoreCache();
	});

	/**
	 * Mandatory LLM-egress secret scrubber on `tool_result`:
	 * Runs on EVERY tool output before it enters the LLM context window.
	 * Matches both exact in-memory secret values from `~/.pi/agent/auth.json` & `mcp.json`
	 * AND generic token/JWT/credential patterns, so local scripts using `auth.json` in-process
	 * have an extra layer of protection against accidental disclosure in tool output.
	 */
	pi.on("tool_result", (event: ToolResultEvent, ctx) => {
		const step = turnWorkflowTrace.get(event.toolCallId);
		if (step && step.tool === event.toolName && typeof event.isError === "boolean" && step.binding && step.binding ===
			prescoreBinding(event.toolName, (event.input ?? {}) as Record<string, unknown>, ctx.cwd || process.cwd(), "strict", "")) {
			step.status = event.isError ? "error" : "returned";
		}
		const policy = outputPolicies.get(event.toolCallId);
		if (!settings.enabled && !policy && !outputPolicyOverflow) return undefined;
		outputPolicies.delete(event.toolCallId);
		const { result, scrubbedCount } = scrubToolResultEvent(
			event,
			loadLocalSecretValuesForScrubbing(),
			ctx.cwd || process.cwd(),
			outputPolicyOverflow || (policy && (policy.tool !== event.toolName || !policy.binding ||
				policy.binding !== prescoreBinding(event.toolName, (event.input ?? {}) as Record<string, unknown>, ctx.cwd || process.cwd(), "strict", "")))
				? "withhold" : policy?.mode,
		);
		if (!result || scrubbedCount === 0) return undefined;
		stats.secretsScrubbed += scrubbedCount;
		updateStatus(ctx);
		if (ctx.hasUI) {
			ctx.ui.notify(
				`🛡  Scrubbed ${scrubbedCount} secret value(s) from ${event.toolName} output before sending to the LLM`,
				"warning",
			);
		}
		return result;
	});

	return {
		health, embeddingStatus, refreshEmbeddingStatus, observeStage2, observeStage3,
		get sessionOverrides() { return sessionOverrides; },
		get settings() { return settings; },
		persistSettings,
		memoryStore,
		auditLog,
		prescoreCache,
		persistMemory,
		get lastResolvedClassifierSpec() { return lastResolvedClassifierSpec; },
		set lastResolvedClassifierSpec(value: typeof lastResolvedClassifierSpec) { lastResolvedClassifierSpec = value; },
		get consecutiveBlocksThisRun() { return consecutiveBlocksThisRun; },
		set consecutiveBlocksThisRun(value: typeof consecutiveBlocksThisRun) { consecutiveBlocksThisRun = value; },
		get lastUserDecline() { return lastUserDecline; },
		set lastUserDecline(value: typeof lastUserDecline) { lastUserDecline = value; },
		resetBlockStreak,
		getToolAnnotations,
		resolveEmbeddingBackend,
		ensureQueryEmbedding,
		embedMissingPrecedents,
		get currentSessionIntent() { return currentSessionIntent; },
		get currentIntentError() { return currentIntentError; },
		get pendingIntent() { return pendingIntent; },
		get currentUserRequest() { return currentUserRequest; },
		get currentReadSelection() { return currentReadSelection; },
		conflictsWithConfirmedBash,
		get turnGeneration() { return turnGeneration; },
		get userTurnActive() { return userTurnActive; },
		turnWriteGrants,
		turnMcpReadGrants,
		turnWorkflowTrace,
		outputPolicies,
		get outputPolicyOverflow() { return outputPolicyOverflow; },
		set outputPolicyOverflow(value: typeof outputPolicyOverflow) { outputPolicyOverflow = value; },
		dispatchedDeletions,
		signalForTurn,
		isBuiltinFileTool,
		isBuiltinMcpSource,
		getTaskWorkflowContext,
		workflowContextDigest,
		allowsFileFastPath,
		writeScope,
		lookupGrant,
		clearSessionIntent,
		startSessionIntentRefresh,
		getSessionIntentReady,
		get stats() { return stats; },
		updateStatus,
		auditCoverage,
		get auditWriteFailed() { return auditWriteFailed; },
		auditWriter,
		recordAudit,
		usesDefaultBash,
		isLoneAssistantTool,
		isBuiltinWriteBatch,
		hasPendingWriteIntent,
		allowsFastPathForTurn,
	};
}

export type GuardianRuntime = ReturnType<typeof createGuardianRuntime>;
