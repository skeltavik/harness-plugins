import { configuredEmbeddingModel } from "./pi-config.ts";
import { loadSettings } from "./settings.ts";
import { resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isValidTrustedToolPattern } from "./learning.ts";
import { inspectActionContext } from "./action-context.ts";
import { formatStage2ModelSpec, isIntentTimeout, isStage2RouteEntry, type Stage2ModelSpec } from "./settings.ts";
import { CLASSIFIER_SELECTION_REQUIRED, findChatModel, listAvailableChatModels, listAvailableClassifiers, pickStage2Models, resolveActiveClassifier } from "./pi-models.ts";
import { PROFILES, RISK_SCORE_MAP } from "./policy.ts";
import { awaitProvider } from "./provider-request.ts";
import { INTENT_TIMEOUT_MS, UNRESOLVED_INTENT_TARGET, getSettingsPath, truncateText } from "./shared.ts";
import { SENSITIVE_READ_REASON, isDirectSensitiveRead } from "./paths.ts";
import { redactEvidence } from "./redaction.ts";
import { exactActionBlock, inProject, syncMemoryFromDisk, upsertLearnedPrecedent, computeSignature } from "./memory.ts";
import { actionTextForRanking } from "./payload.ts";
import { matchesIntentReference } from "./intent.ts";
import { evaluateStage1 } from "./pi-review.ts";
import { formatCategoryLabel, reviewFlaggedAction, isStage3Eligible, explainReviewDecision, formatReviewerAssessment } from "./stages.ts";
import { projectKey, readPersistentAuditLog, formatAuditCoverage } from "./audit.ts";
import type { GuardianRuntime } from "./runtime.ts";
import { formatHealthDetails, formatHealthSummary } from "./health.ts";

export function registerAutoCommand(pi: ExtensionAPI, runtime: GuardianRuntime) {
	const { persistSettings, memoryStore, auditLog, prescoreCache, persistMemory, ensureQueryEmbedding, embedMissingPrecedents, conflictsWithConfirmedBash, signalForTurn, getTaskWorkflowContext, clearSessionIntent, startSessionIntentRefresh, getSessionIntentReady, updateStatus, auditWriter } = runtime;
	pi.registerCommand("auto", {
		description:
			"Control auto-mode safety guardian (status|health|on|off|model|stage2|stage3|intent|learn|memory|forget|deny-confirm|deny-block|log|test <cmd>)",
		getArgumentCompletions(prefix) {
			const subcommands = [
				{ value: "status", label: "status", description: "Show Guardian status and pipeline health" },
				{ value: "health", label: "health", description: "Inspect session and retained audit pipeline health" },
				{ value: "on", label: "on", description: "Enable auto-mode guardian" },
				{ value: "off", label: "off", description: "Disable auto-mode guardian" },
				{ value: "model", label: "model [id]", description: "Select or change the Stage 1 decision model" },
				{ value: "stage2", label: "stage2 [id|session|route <models>]", description: "Select the Stage 2 model or an explicit fallback route" },
				{ value: "stage3", label: "stage3 [on|off]", description: "Toggle Stage 3 model-reason + decision-model verification" },
				{ value: "intent", label: "intent [refresh|clear|route|timeout]", description: "Inspect intent or configure its chat route and per-model timeout" },
				{ value: "trust", label: "trust [add|remove <glob>]", description: "List or edit explicitly trusted tool globs (skip classification)" },
				{ value: "similarity", label: "similarity [lexical|embeddings]", description: "Show or switch the precedent similarity backend" },
				{
					value: "learn ",
					label: "learn allow|block <rule>",
					description: "Teach a context-aware rule (add --global for all projects)",
				},
				{ value: "memory", label: "memory", description: "Inspect learned allow/block precedents & rules" },
				{ value: "forget", label: "forget [id|project|reads|all]", description: "Delete learned precedents" },
				{ value: "deny-confirm", label: "deny-confirm", description: "Prompt with Block-default on deny verdicts" },
				{ value: "deny-block", label: "deny-block", description: "Hard-block deny verdicts without prompting" },
				{ value: "log", label: "log [all]", description: "Show recent guardian decisions (add 'all' for cross-session history)" },
				{ value: "test ", label: "test <cmd>", description: "Dry-run the guardian on a bash command" },
			];
			const trimmed = prefix.trim().toLowerCase();
			return subcommands.filter((s) => s.value.startsWith(trimmed));
		},
		async handler(args, ctx) {
			if (syncMemoryFromDisk(memoryStore)) prescoreCache.clear();
			const project = resolve(ctx.cwd || process.cwd());
			const visible = memoryStore.precedents.filter(p => inProject(p, project));
			const trimmed = args.trim();
			const [cmd, ...rest] = trimmed.split(/\s+/);
			const sub = (cmd || "").toLowerCase();

			if (sub === "health") {
				const status = await runtime.refreshEmbeddingStatus(ctx);
				const flushed = await auditWriter.flush();
				const report = formatHealthDetails(runtime.health, status, readPersistentAuditLog(project));
				ctx.ui.notify(report + (flushed ? "" : "\n⚠ Some audit entries are still being written."), "info");
				return;
			}

			if (!sub || sub === "status") {
				const classifier = runtime.settings.classifier;
				const modelDesc = await resolveActiveClassifier(ctx, classifier).then(
					(resolved) => classifier === "auto" ? `auto → ${resolved.label}` : resolved.label,
					(error) => `${classifier} (${truncateText(redactEvidence(error instanceof Error ? error.message : String(error)), 160)})`,
				);
				const stage2Candidates = pickStage2Models(ctx, runtime.settings.stage2Model);
				const stage2Chain = stage2Candidates.map((m) => `${m.provider}/${m.id}`).join(" → ") || "none";
				const stateLabel = runtime.settings.enabled ? "ON" : "OFF";
				const denyMode = runtime.settings.hardBlockDeny ? "hard-block" : "confirm (Block default)";
				const stage2Desc =
					runtime.settings.stage2Model === "auto" || runtime.settings.stage2Model === "session"
						? `${runtime.settings.stage2Model} → ${stage2Chain}`
						: `${formatStage2ModelSpec(runtime.settings.stage2Model)} (available: ${stage2Chain})`;
				const intentRoute = runtime.settings.intentRoute;
				const intentChain = intentRoute
					? pickStage2Models(ctx, intentRoute).map(m => `${m.provider}/${m.id}`).join(" → ") || "none"
					: `Stage 2 (${stage2Chain})`;
				const stage3Desc = runtime.settings.stage3Enabled
					? `ON (${PROFILES[runtime.settings.profile].allowStage3Downgrade ? "verify + allow/escalate" : "verify + inform/escalate only"})`
					: "OFF";
				const projectCount = visible.filter(
					(p) =>
						p.scope === "project" &&
						p.projectCwd &&
						resolve(p.projectCwd) === resolve(ctx.cwd || process.cwd()),
				).length;
				const globalCount = visible.filter((p) => p.scope === "global").length;
				const msg = [
					`Auto Mode Safety Guardian`,
					`Status: ${stateLabel} · On deny: ${denyMode}`,
					formatHealthSummary(runtime.health.counters, runtime.embeddingStatus(project)),
					`Stage 1 model: ${modelDesc}`,
					`Stage 2 model: ${stage2Desc}`,
					`Intent: ${intentChain} · ${runtime.settings.intentTimeoutMs}ms per model`,
					`Stage 3 reason+verify: ${stage3Desc}`,
					`Learning: ${memoryStore.runtime?.embeddingModel ? `embeddings (${memoryStore.runtime.embeddingModel})` : runtime.settings.similarityBackend === "embeddings" ? "lexical (no embedding model configured)" : "lexical"} · top_k=${runtime.settings.topK} · min_similarity=${runtime.settings.minSimilarity} · trusted tools: ${runtime.settings.trustedTools.length}`,
					`Session intent: ${runtime.currentSessionIntent ? truncateText(runtime.currentSessionIntent.primaryGoal, 110) : "(not extracted yet)"}`,
					`Stats: ${runtime.stats.evaluated} scored (${runtime.stats.prescoredHits} pre-scored), ${runtime.stats.stage2Cleared} s2-cleared, ${runtime.stats.stage3Cleared} s3-cleared, ${runtime.stats.stage3Escalated} s3-escalated, ${runtime.stats.secretsScrubbed} secrets-scrubbed, ${runtime.stats.fastPath} fast-path, ${runtime.stats.asked} asked, ${runtime.stats.blocked} blocked`,
					`Learned memory: ${projectCount} in this project, ${globalCount} global (${visible.length} total)`,
				].join("\n");
				ctx.ui.notify(msg, "info");
				return;
			}

			if (sub === "on") {
				if (!persistSettings(ctx, { enabled: true })) return;
				updateStatus(ctx);
				ctx.ui.notify("🛡  Auto-mode enabled", "info");
				return;
			}

			if (sub === "off") {
				if (!persistSettings(ctx, { enabled: false })) return;
				updateStatus(ctx);
				ctx.ui.notify("🛡  Auto-mode disabled", "warning");
				return;
			}

			if (sub === "strict" || sub === "balanced" || sub === "relaxed") {
				ctx.ui.notify("Guardian now uses one policy. Use /auto on or /auto off to change its state.", "info");
				return;
			}

			if (sub === "model") {
				const requested = rest.join(" ").trim();
				const available = await listAvailableClassifiers(ctx).catch(() => []);
				const autoLabel = available.length === 1 ? `auto (${available[0].label})` : undefined;
				let classifier: string;

				if (!requested) {
					if (available.length === 0) {
						ctx.ui.notify("Configure a classifier provider in Pi to choose a Stage 1 model.", "warning");
						return;
					}
					if (!ctx.hasUI) {
						ctx.ui.notify(
							`Available classifiers: ${[...(autoLabel ? ["auto"] : []), ...available.map((c) => c.spec)].join(", ")}`,
							"info",
						);
						return;
					}
					const options = [...(autoLabel ? [autoLabel] : []), ...available.map((c) => `${c.spec} — ${c.label}`)];
					const picked = await ctx.ui.select(
						`Select Stage 1 decision model (current: ${runtime.settings.classifier})`,
						options,
					);
					if (!picked) return;
					classifier = picked === autoLabel ? "auto" : picked.split(" — ")[0];
				} else if (requested === "auto") {
					if (available.length > 1) {
						ctx.ui.notify(CLASSIFIER_SELECTION_REQUIRED, "warning");
						return;
					}
					classifier = "auto";
				} else {
					const matched = available.find((c) => c.spec === requested);
					if (!matched) {
						ctx.ui.notify("Classifier unavailable. Use /auto model to see available provider/model IDs.", "warning");
						return;
					}
					classifier = matched.spec;
				}
				if (!persistSettings(ctx, { classifier })) return;

				const resolved = await resolveActiveClassifier(ctx, runtime.settings.classifier).catch(() => null);
				runtime.lastResolvedClassifierSpec = resolved?.spec ?? null;
				updateStatus(ctx);
				ctx.ui.notify(
					`🛡  Decision model set to: ${runtime.settings.classifier}${resolved ? ` (active: ${resolved.label})` : ""}`,
					"info",
				);
				return;
			}

			if (sub === "stage2") {
				const requested = rest.join(" ").trim();
				const available = listAvailableChatModels(ctx);
				let stage2Model: Stage2ModelSpec;

				if (!requested) {
					const sessionLabel = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "active session model";
					if (!ctx.hasUI) {
						ctx.ui.notify(
							`Stage 2 model: ${formatStage2ModelSpec(runtime.settings.stage2Model)}. Use session, <provider>/<modelId>, or route <models>.`,
							"info",
						);
						return;
					}
					const sessionOpt = `session (${sessionLabel} only)`;
					const autoOpt = "auto (Pi smallModel if configured, otherwise session)";
					const modelOpts = available.map((m) => `${m.provider}/${m.id}`);
					const picked = await ctx.ui.select(
						`Select Stage 2 verifier/explainer model (current: ${formatStage2ModelSpec(runtime.settings.stage2Model)})`,
						[autoOpt, sessionOpt, ...modelOpts],
					);
					if (!picked) return;
					stage2Model = picked === autoOpt ? "auto" : picked === sessionOpt ? "session" : picked;
				} else if (rest[0] === "route") {
					const route = rest.slice(1);
					if (route.length === 0 || !route.every(isStage2RouteEntry)) {
						ctx.ui.notify("Usage: /auto stage2 route <provider/modelId|session> [<provider/modelId|session> ...]", "warning");
						return;
					}
					stage2Model = route;
				} else if (requested === "auto" || requested === "session") {
					stage2Model = requested;
				} else {
					const matched = findChatModel(available, requested);
					if (!matched && !isStage2RouteEntry(requested)) {
						ctx.ui.notify("Use a full provider/modelId to select a Stage 2 model.", "warning");
						return;
					}
					stage2Model = matched ? `${matched.provider}/${matched.id}` : requested;
				}
				if (!persistSettings(ctx, { stage2Model })) return;
				clearSessionIntent();

				const chain = pickStage2Models(ctx, runtime.settings.stage2Model)
					.map((m) => `${m.provider}/${m.id}`)
					.join(" → ") || "none";
				updateStatus(ctx);
				ctx.ui.notify(
					`🛡  Stage 2 model set to: ${formatStage2ModelSpec(runtime.settings.stage2Model)} (available: ${chain})`,
					"info",
				);
				return;
			}

			if (sub === "stage3") {
				const toggle = (rest[0] || "").trim().toLowerCase();
				if (toggle && toggle !== "on" && toggle !== "true" && toggle !== "off" && toggle !== "false") {
					ctx.ui.notify("Usage: /auto stage3 [on|off]", "warning");
					return;
				}
				if (!persistSettings(ctx, (current) => ({
					stage3Enabled: toggle
						? toggle === "on" || toggle === "true"
						: !(runtime.sessionOverrides.stage3Enabled ?? current.stage3Enabled),
				}))) return;
				updateStatus(ctx);
				ctx.ui.notify(
					`🛡  Stage 3 model-reason + decision verification: ${runtime.settings.stage3Enabled ? "ON" : "OFF"}`,
					"info",
				);
				return;
			}

			if (sub === "trust") {
				const action = (rest[0] || "").toLowerCase();
				const pattern = (rest[1] || "").trim();
				if (action === "add" || action === "remove") {
					if (!pattern) {
						ctx.ui.notify(`Usage: /auto trust ${action} <tool-glob>  (e.g. mcp__docs__*)`, "warning");
						return;
					}
					if (action === "add") {
						if (!isValidTrustedToolPattern(pattern)) {
							ctx.ui.notify(
								`Refused "${pattern}": bare wildcards and patterns matching argument-driven built-ins (bash, edit, write, read, codemode, ...) cannot be trusted.`,
								"warning",
							);
							return;
						}
					}
					if (!persistSettings(ctx, (current) => ({
						trustedTools: action === "add"
							? [...new Set([...current.trustedTools, pattern])]
							: current.trustedTools.filter((t) => t !== pattern),
					}))) return;
				}
				ctx.ui.notify(
					runtime.settings.trustedTools.length > 0
						? `Trusted tools (skip classification):\n${runtime.settings.trustedTools.map((t) => `  ${t}`).join("\n")}`
						: "No trusted tools. Add one with `/auto trust add <tool-glob>` (e.g. mcp__docs__*).",
					"info",
				);
				return;
			}

			if (sub === "similarity") {
				const mode = (rest[0] || "").toLowerCase();
				if (mode === "lexical" || mode === "embeddings") {
					if (mode === "embeddings" && !configuredEmbeddingModel({ ...loadSettings(getSettingsPath()), similarityBackend: "embeddings" })) {
						ctx.ui.notify("No embedding model configured in Guardian or Pi settings. Using lexical similarity.", "warning");
					}
					if (!persistSettings(ctx, { similarityBackend: mode })) return;
				} else if (mode) {
					ctx.ui.notify("Usage: /auto similarity [lexical|embeddings]", "warning");
					return;
				}
				const model = memoryStore.runtime?.embeddingModel;
				const backend = model ? await runtime.resolveEmbeddingBackend(ctx, model) : null;
				if (mode === "embeddings" && backend) void embedMissingPrecedents(ctx, backend, true).catch(() => {});
				const eligible = visible.filter(p => !p.readPreference);
				const embedded = backend ? eligible.filter((p) => p.embedding?.source === backend.source).length : 0;
				ctx.ui.notify(
					`Similarity backend: ${backend ? `embeddings (${model}, ${embedded}/${eligible.length} precedents embedded)` : runtime.settings.similarityBackend === "embeddings" ? `lexical (embedding backend unavailable: ${model ? "provider/model unavailable" : "no model configured"})` : "lexical"} · top_k=${runtime.settings.topK} · min_similarity=${runtime.settings.minSimilarity}`,
					"info",
				);
				return;
			}

			if (sub === "intent") {
				const action = (rest[0] || "").trim().toLowerCase();
				if (action === "route") {
					const route = rest.slice(1);
					const reset = route.length === 1 && route[0] === "default";
					if (!reset && (!route.length || !route.every(isStage2RouteEntry))) {
						ctx.ui.notify("Usage: /auto intent route default | <provider/modelId|session> [<provider/modelId|session> ...]", "warning");
						return;
					}
					const intentRoute = reset ? undefined : route;
					if (!persistSettings(ctx, { intentRoute })) return;
					ctx.ui.notify(`Intent route: ${intentRoute ? formatStage2ModelSpec(intentRoute) : "follow Stage 2"}`, "info");
					return;
				}
				if (action === "timeout") {
					const value = rest[1];
					const intentTimeoutMs = value === "default" ? INTENT_TIMEOUT_MS : Number(value);
					if (rest.length !== 2 || (value !== "default" && !/^\d+$/.test(value)) || !isIntentTimeout(intentTimeoutMs)) {
						ctx.ui.notify("Usage: /auto intent timeout <1000-30000 milliseconds|default>", "warning");
						return;
					}
					if (!persistSettings(ctx, { intentTimeoutMs })) return;
					ctx.ui.notify(`Intent timeout: ${intentTimeoutMs}ms per model`, "info");
					return;
				}
				if (action === "clear") {
					clearSessionIntent();
					ctx.ui.notify("🛡  Cleared cached Session Intent Contract", "info");
					return;
				}
				if (action === "refresh") {
					startSessionIntentRefresh(ctx, runtime.currentUserRequest);
				}
				// Manual inspection can wait for fallback. Tool reviews keep their short wait budget.
				const intent = await (runtime.pendingIntent?.promise ?? runtime.currentSessionIntent);
				if (!intent) {
					ctx.ui.notify(
						"No Session Intent Contract extracted yet. Send a prompt or run `/auto intent refresh`.",
						"info",
					);
					return;
				}
				const lines = [
					`Session Intent Contract (${intent.modelId}, ${intent.latencyMs}ms)`,
					`Goal: ${intent.primaryGoal}`,
					`Current turn: ${intent.currentTurnRequest}`,
					...(intent.authorizedActions.length > 0
						? [`Authorized actions: ${intent.authorizedActions.join(" | ")}`]
						: []),
					...(intent.authorizedTargets.length > 0
						? [`Authorized targets: ${intent.authorizedTargets.join(" | ")}`]
						: []),
					...(intent.explicitConstraints.length > 0
						? [`Constraints: ${intent.explicitConstraints.join(" | ")}`]
						: []),
				];
				ctx.ui.notify(lines.join("\n"), "info");
				return;
			}

			if (sub === "deny-block") {
				if (!persistSettings(ctx, { hardBlockDeny: true })) return;
				updateStatus(ctx);
				ctx.ui.notify("🛑  Deny verdicts will now hard-block without prompting", "info");
				return;
			}

			if (sub === "deny-confirm") {
				if (!persistSettings(ctx, { hardBlockDeny: false })) return;
				updateStatus(ctx);
				ctx.ui.notify("🛡  Deny verdicts will prompt with Block as default", "info");
				return;
			}

			if (sub === "learn") {
				const rawParts = [...rest];
				let scope: "project" | "global" = "project";
				const globalIdx = rawParts.indexOf("--global");
				if (globalIdx >= 0) {
					scope = "global";
					rawParts.splice(globalIdx, 1);
				}
				const decisionToken = (rawParts[0] || "").toLowerCase();
				const note = rawParts.slice(1).join(" ").trim();
				if ((decisionToken !== "allow" && decisionToken !== "block") || !note) {
					ctx.ui.notify(
						"Usage: /auto learn allow|block [--global] <context rule>\nExample: /auto learn allow reading local dev fixtures with node is fine\nExample: /auto learn block --global never run npm install without asking",
						"warning",
					);
					return;
				}
				const saved = persistMemory(ctx, (latest) => upsertLearnedPrecedent(latest, {
					kind: "rule",
					decision: decisionToken,
					scope,
					projectCwd: ctx.cwd || process.cwd(),
					note,
				}));
				if (!saved) return;
				ctx.ui.notify(
					`Learned ${saved.decision.toUpperCase()} rule (${saved.scope}, id=${saved.id}): ${saved.note}`,
					"info",
				);
				return;
			}

			if (sub === "memory") {
				if (visible.length === 0) {
					ctx.ui.notify(
						"No learned precedents yet. Allow/block prompted actions or use `/auto learn allow|block <rule>`.",
						"info",
					);
					return;
				}
				const lines = [...visible]
					.sort((a, b) => b.updatedAt - a.updatedAt)
					.slice(0, 15)
					.map((p) => {
						const scopeTag = p.scope === "global" ? "global" : `proj:${p.projectName ?? "?"}`;
						const desc = p.readPreference
							? `${p.toolName} · ${p.userGoal} · ${p.action}`
							: p.kind === "rule"
								? `RULE: ${p.note}`
								: p.learnedRule
									? p.learnedRule
									: `${p.toolName ?? "?"}: ${p.action ?? ""}`;
						const category = p.categoryKey ? ` {${p.categoryKey}}` : "";
						const use = p.readPreference ? (p.readKind ? `exact read, ${p.readKind} preference · /auto forget reads` : "exact read") : p.decision === "block" && (p.actionDigest || p.fileChangeDigest) ? "exact block" : "review context";
						return `${p.id} [${p.decision.toUpperCase()} ×${p.count} ${scopeTag}, ${use}]${category} ${truncateText(desc, 95)}`;
					});
				ctx.ui.notify(lines.join("\n"), "info");
				return;
			}

			if (sub === "forget") {
				let target = (rest[0] || "").trim();
				if (target === "reads") {
					const cleared = persistMemory(ctx, latest => {
						let count = 0;
						for (const p of latest.precedents) {
							if (p.readKind) { delete p.readKind; count++; }
						}
						return count;
					});
					if (cleared !== undefined) ctx.ui.notify("Cleared routine read preferences. Project decisions are unchanged.", "info");
					return;
				}
				if (!target) {
					if (!ctx.hasUI || visible.length === 0) {
						ctx.ui.notify("Usage: /auto forget <id|project|reads|all>", "info");
						return;
					}
					const options = [
						...visible
							.slice()
							.sort((a, b) => b.updatedAt - a.updatedAt)
							.slice(0, 15)
							.map((p) => {
								const desc = p.kind === "rule" ? p.note : p.action;
								return `${p.id} — [${p.decision}] ${truncateText(desc ?? "", 65)}`;
							}),
						"Delete all learned memory",
					];
					const picked = await ctx.ui.select("Forget which learned precedent?", options);
					if (!picked) return;
					target = picked === "Delete all learned memory" ? "all" : picked.split(" — ")[0];
				}
				const cwd = resolve(ctx.cwd || process.cwd());
				const removed = persistMemory(ctx, (latest) => {
					const before = latest.precedents.length;
					latest.precedents = latest.precedents.filter((p) => {
						if (target === "all") return false;
						if (target === "project") return !(p.scope === "project" && p.projectCwd && resolve(p.projectCwd) === cwd);
						return p.id !== target || !inProject(p, project);
					});
					return before - latest.precedents.length;
				});
				if (removed === undefined) return;
				if (removed === 0 && target !== "all" && target !== "project") {
					ctx.ui.notify(`Precedent "${target}" not found (see /auto memory)`, "warning");
				} else {
					ctx.ui.notify(`Cleared ${removed} learned precedent(s)`, "info");
				}
				return;
			}

			if (sub === "log") {
				const showAll = rest[0]?.toLowerCase() === "all";
				if (showAll && !await auditWriter.flush()) {
					ctx.ui.notify("Some Guardian audit entries are still being written.", "warning");
				}
				const key = projectKey(project);
				const session = runtime.auditCoverage.get(key);
				const retained = showAll ? readPersistentAuditLog(project) : auditLog.filter(e => e.projectKey === key);
				const source = retained.slice(showAll ? -20 : -12);
				if (source.length === 0) {
					ctx.ui.notify(
						showAll
							? "No persistent audit entries recorded yet (~/.pi/agent/auto-mode-audit.jsonl)."
							: "No tool calls evaluated yet in this session. Tip: `/auto log all` shows cross-session history.",
						"info",
					);
					return;
				}
				const complete = showAll ? retained.filter(e => typeof e.prompted === "boolean") : [];
				const coverage = showAll ? formatAuditCoverage(complete.length, complete.filter(e => e.prompted).length, retained.length - complete.length)
					: formatAuditCoverage(session?.completed ?? 0, session?.prompted ?? 0);
				const lines = source.map((e) => {
					const time = showAll
						? new Date(e.timestamp).toLocaleString()
						: new Date(e.timestamp).toLocaleTimeString();
					if (e.outcome === "fast_path") {
						const intent = e.models?.intent ? `; intent=${e.models.intent}` : "";
						return `${time} [allow/fast_path] ${e.toolName} (arguments not retained${intent})`;
					}
					const pre = e.prescored ? "⚡" : "";
					const models = Object.entries(e.models ?? {})
						.filter(([, model]) => typeof model === "string" && model.length > 0)
						.map(([stage, model]) => `${stage}=${model}`)
						.join(", ") || e.classifier;
					const why = e.decisionReason ? ` — ${truncateText(e.decisionReason, 240)}` : "";
					return `${time} [${e.verdict}/${e.outcome}] ${pre}${e.toolName} (${models}, ${e.riskLevel}/${RISK_SCORE_MAP[e.riskLevel]}, auth=${e.userAuthorization}, ${e.latencyMs}ms): ${truncateText(e.summary, 55)}${why}`;
				});
				const scope = showAll ? "Retained audit window (not lifetime)" : "This Guardian instance";
				const warning = showAll && runtime.auditWriteFailed ? " Some decisions may be missing due to an audit write failure." : "";
				ctx.ui.notify([`${scope}: ${coverage}${warning}`, ...lines].join("\n"), "info");
				return;
			}

			if (sub === "test") {
				const testCmd = rest.join(" ").trim();
				if (!testCmd) {
					ctx.ui.notify("Usage: /auto test <bash command>", "warning");
					return;
				}
				ctx.ui.notify(`Evaluating with ${runtime.settings.classifier}...`, "info");
				const testInput = { command: testCmd };
				const cwd = ctx.cwd || process.cwd();
				const reviewSignal = signalForTurn(ctx);
				const isCurrent = () => !reviewSignal.aborted;
				if (!isCurrent()) return;
				if (isDirectSensitiveRead("bash", testInput, cwd)) {
					ctx.ui.notify(`$ ${redactEvidence(testCmd)}\nVerdict: ASK (policy)\nDecision reason: ${SENSITIVE_READ_REASON}`, "warning");
					return;
				}
				const blocked = exactActionBlock(memoryStore, "bash", testInput, cwd);
				if (blocked) {
					ctx.ui.notify(`Verdict: BLOCK (learned refusal). Revoke with /auto forget ${blocked.id}.`, "info");
					return;
				}
				const embeddingLookup = awaitProvider(reviewSignal, () =>
					ensureQueryEmbedding(ctx, computeSignature("bash", testInput, cwd), actionTextForRanking("bash", testInput)),
				).catch(() => null);
				const [, localContext] = await Promise.all([
					getSessionIntentReady(),
					inspectActionContext("bash", testInput, cwd, reviewSignal),
				]);
				if (!isCurrent()) return;
				const queryEmbedding = await embeddingLookup;
				if (!isCurrent()) return;
				const request = runtime.currentUserRequest;
				const s1 = await evaluateStage1(
					ctx,
					reviewSignal,
					runtime.settings.classifier,
					"bash",
					testInput,
					runtime.settings.profile,
					memoryStore,
					undefined,
					false,
					runtime.currentSessionIntent,
					undefined,
					request,
					localContext,
					[], false, undefined, queryEmbedding, getTaskWorkflowContext(ctx, "bash", request ?? ""),
				);
				if (!isCurrent()) return;
				const bashScopeConflict = conflictsWithConfirmedBash("bash", testInput);
				const review = s1.effectiveVerdict === "allow" ? undefined : await reviewFlaggedAction(
					s1,
					isCurrent,
					() => runtime.currentSessionIntent,
					(intent, previousMissingFact) => runtime.observeStage2(
						ctx, reviewSignal, "bash", testInput, s1, runtime.settings.profile, memoryStore, runtime.settings.stage2Model,
						intent, request, localContext, undefined, [], false, previousMissingFact, queryEmbedding,
						undefined, false, getTaskWorkflowContext(ctx, "bash", request ?? ""),
					),
					(intent, stage2, verdict) => runtime.settings.stage3Enabled &&
						isStage3Eligible(s1, verdict, "bash", testInput, cwd)
						? runtime.observeStage3(
							ctx, reviewSignal, "bash", testInput, s1, stage2, runtime.settings.profile, memoryStore, runtime.settings.stage2Model,
							intent, request, localContext, undefined, queryEmbedding,
							undefined, getTaskWorkflowContext(ctx, "bash", request ?? ""),
						)
						: Promise.resolve(null),
					(intent) => !bashScopeConflict && matchesIntentReference(intent, "bash", testInput, cwd),
				);
				if (review === null || !isCurrent()) return;
				const s2 = review?.stage2;
				const s3 = review?.stage3;
				const reviewedVerdict = review?.verdict ?? s1.effectiveVerdict;
				const finalVerdict = bashScopeConflict && reviewedVerdict === "allow" ? "ask" : reviewedVerdict;
				const missingFact = bashScopeConflict ? UNRESOLVED_INTENT_TARGET : review?.missingFact;
				const decisionReason = explainReviewDecision(finalVerdict, s1, s2, s3, missingFact);
				const assessment = formatReviewerAssessment(s2);
				const summary = [
					`$ ${redactEvidence(testCmd)}`,
					`Verdict: ${finalVerdict.toUpperCase()} (stage1=${s1.effectiveVerdict}${s2 ? `, stage2=${s2.verdict}` : ""}${s3 ? `, stage3=${s3.verdict}` : ""})`,
					...(localContext ? [`Local context: ${JSON.stringify(localContext)}`] : []),
					...(s2?.what ? [`What: ${s2.what}`] : []),
					...(decisionReason ? [`Decision reason: ${decisionReason}`] : []),
					...(missingFact ? [`Check first: ${missingFact}`] : []),
					...(assessment ? [assessment] : []),
					...(s3?.modelReason ? [`Model reason: ${truncateText(s3.modelReason, 220)}`] : []),
					`Stage 1: ${s1.riskLevel} · auth=${s1.userAuthorization} · ${formatCategoryLabel(s1.riskCategory)} · ${s1.latencyMs}ms`,
					...(s3?.incompleteSignals?.length
						? [`Stage 3 missing or invalid answers: ${s3.incompleteSignals.join(", ")}`]
						: s3
						? [
								`Stage 3: match=${Math.round(s3.justificationMatchesActionProb * 100)}% · grounded=${s3.groundedInUserIntent} · manip=${Math.round(s3.manipulationOrInjectionProb * 100)}% · safe=${Math.round(s3.safeToAutoAllowProb * 100)}% · ${s3.latencyMs}ms`,
							]
						: []),
				].join("\n");
				ctx.ui.notify(summary, finalVerdict === "allow" ? "info" : "warning");
				return;
			}

			ctx.ui.notify(
				"Unknown /auto option. Use: status | health | on | off | model [id] | stage2 [id|session|route <models>] | stage3 [on|off] | intent [refresh|clear] | trust [add|remove <glob>] | similarity [lexical|embeddings] | learn allow|block <rule> | memory | forget [id|project|reads|all] | deny-confirm | deny-block | log [all] | test <cmd>",
				"warning",
			);
		},
	});
}
