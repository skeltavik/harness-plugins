import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CustomEditor, getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { decorateEditor, supportsGhostText } from "./editor.ts";
import { INSTRUCTIONS, parseSuggestion, sessionExcerpt, type Trigger } from "./suggestion.ts";

type EditorFactory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;
const PREDICTION_DELAY_MS = 300;
const BASE_MAX_TOKENS = 140;
type ChatModel = NonNullable<ExtensionContext["model"]>;
type ModelPreference = "session" | "small";

type Settings = { enabled: boolean; model: ModelPreference; trigger: Trigger };

function loadSettings(path: string): Settings {
	try {
		const settings = JSON.parse(readFileSync(path, "utf8"));
		return {
			enabled: settings?.enabled === true,
			model: settings?.model === "small" ? "small" : "session",
			trigger: settings?.trigger === "all" ? "all" : "questions",
		};
	} catch {
		return { enabled: false, model: "session", trigger: "questions" };
	}
}

function readSmallModel(agentDir: string): string | undefined {
	try {
		const value: unknown = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"))?.smallModel;
		if (typeof value === "string") {
			const spec = value.trim();
			return spec && spec !== "auto" ? spec : undefined;
		}
		if (value && typeof value === "object" && "provider" in value && typeof value.provider === "string") {
			const id = "id" in value ? value.id : "modelId" in value ? value.modelId : undefined;
			if (typeof id === "string" && id.trim() && value.provider.trim()) return `${value.provider}/${id}`;
		}
	} catch { /* Missing or malformed host settings: fall back to the session. */ }
}

function modelSpec(model: ChatModel): string {
	return `${model.provider}/${model.id}`;
}

function resolvePredictionModel(ctx: ExtensionContext, active: ChatModel | undefined, preference: ModelPreference, agentDir: string): ChatModel | undefined {
	if (!active) return undefined;
	try {
		const available = ctx.modelRegistry.getAvailable();
		if (preference === "small") {
			const spec = readSmallModel(agentDir);
			if (spec) {
				const matches = available.filter((model) => spec.includes("/") ? modelSpec(model) === spec : model.id === spec);
				if (matches.length === 1) return matches[0];
			}
		}
		// Never route a session-mode prediction to a different provider or API.
		return available.some((model) => modelSpec(model) === modelSpec(active) && model.api === active.api) ? active : undefined;
	} catch {
		return undefined;
	}
}

function predictionShape(model: ChatModel) {
	const off = model.reasoning ? model.thinkingLevelMap?.off : undefined;
	const requiresReasoning = model.reasoning === true && off === null;
	const reasoning = model.thinkingLevelMap?.minimal === null ? "low" as const : "minimal" as const;
	const maxTokens = requiresReasoning
		? Math.min(model.maxTokens || Number.MAX_SAFE_INTEGER, Math.max(BASE_MAX_TOKENS + 1024, BASE_MAX_TOKENS * 4))
		: BASE_MAX_TOKENS;
	return { off, requiresReasoning, reasoning, maxTokens, timeoutMs: requiresReasoning ? 12_000 : 8_000 };
}

function requestPrediction(ctx: ExtensionContext, model: ChatModel, excerpt: string, signal: AbortSignal) {
	const { off, requiresReasoning, reasoning, maxTokens } = predictionShape(model);
	return ctx.modelRegistry.streamSimple(model, {
		systemPrompt: INSTRUCTIONS,
		messages: [{ role: "user", content: excerpt, timestamp: Date.now() }],
	}, {
		signal,
		maxTokens,
		...(requiresReasoning ? { reasoning } : {}),
		disableContinuation: true,
		maxRetries: 0,
		...(typeof off === "string" && (model.api === "openai-responses" || model.api === "openai-completions")
			? { onPayload: (payload: unknown) => payload && typeof payload === "object"
				? model.api === "openai-responses"
					? { ...payload, reasoning: { effort: off } }
					: { ...payload, reasoning_effort: off }
				: payload }
			: {}),
	}).result();
}

function saveSettings(dir: string, path: string, settings: Settings): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const scratch = join(dir, `.next-prompt-${randomUUID()}.tmp`);
	try {
		writeFileSync(scratch, `${JSON.stringify(settings)}\n`, { flag: "wx", mode: 0o600 });
		renameSync(scratch, path);
	} finally {
		rmSync(scratch, { force: true });
	}
}

export default function nextPrompt(pi: ExtensionAPI, agentDir = getAgentDir()) {
	const settingsPath = join(agentDir, "next-prompt.json");
	let settings = loadSettings(settingsPath);
	let last = "no reply yet";
	let suggestion: string | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let request: AbortController | undefined;
	let editorTui: TUI | undefined;
	let editorSupported = false;
	const ownFactories = new WeakSet<EditorFactory>();

	function cancelPrediction() {
		if (timer || request) last = "cancelled";
		clearTimeout(timer);
		timer = undefined;
		request?.abort();
		request = undefined;
	}

	function clearSuggestion() {
		cancelPrediction();
		suggestion = undefined;
		editorTui?.requestRender();
	}

	function ensureEditor(ctx: ExtensionContext): boolean {
		const previous = ctx.ui.getEditorComponent();
		if (previous && ownFactories.has(previous)) return editorSupported;
		const factory: EditorFactory = (tui, theme, keys) => {
			editorTui = tui;
			const editor = previous ? previous(tui, theme, keys) : new CustomEditor(tui, theme, keys);
			editorSupported = supportsGhostText(editor);
			return decorateEditor(editor, {
				getSuggestion: () => suggestion,
				clearSuggestion,
				onInput: (editor) => {
					if ((timer || request) && editor.getText() !== "") cancelPrediction();
				},
				dim: (text) => ctx.ui.theme.fg("dim", text),
			});
		};
		ownFactories.add(factory);
		ctx.ui.setEditorComponent(factory);
		return editorSupported;
	}

	function canPredict(ctx: ExtensionContext): boolean {
		return settings.enabled && ctx.mode === "tui" && ctx.isIdle() && ctx.ui.getEditorText() === "";
	}

	async function predict(ctx: ExtensionContext, activeModel: ChatModel, excerpt: string) {
		const controller = new AbortController();
		let signal: AbortSignal | undefined;
		try {
			if (ctx.model !== activeModel || !canPredict(ctx)) { last = "no longer idle"; return; }
			if (!ensureEditor(ctx)) { last = "unsupported editor"; return; }
			const model = resolvePredictionModel(ctx, activeModel, settings.model, agentDir);
			if (!model) { last = "model unavailable"; return; }
			last = "requesting";
			request = controller;
			signal = AbortSignal.any([controller.signal, AbortSignal.timeout(predictionShape(model).timeoutMs)]);
			const reply = await requestPrediction(ctx, model, excerpt, signal);
			if (request !== controller) return;
			if (signal.aborted) { last = "timed out"; return; }
			if (ctx.model !== activeModel || !canPredict(ctx)) { last = "no longer idle"; return; }
			if (reply.stopReason !== "stop") { last = reply.stopReason === "length" ? "truncated" : "request failed"; return; }
			const raw = reply.content.map((part) => part.type === "text" ? part.text : "").join("");
			const result = parseSuggestion(raw);
			if (!result) { last = raw.trim() === "NONE" ? "no clear next step" : "filtered"; return; }
			if (!ensureEditor(ctx)) { last = "unsupported editor"; return; }
			suggestion = result;
			last = "suggestion ready";
			editorTui?.requestRender();
		} catch {
			// Keep diagnostics local and content-free. Don't overwrite a newer request's status.
			if (request === controller) last = signal?.aborted ? "timed out" : "request failed";
		} finally {
			if (request === controller) request = undefined;
		}
	}

	pi.on("agent_settled", (event, ctx) => {
		clearSuggestion();
		const model = ctx.model;
		if (event.aborted || !settings.enabled || ctx.mode !== "tui") return;
		try {
			if (!model) { last = "model unavailable"; return; }
			if (!canPredict(ctx)) { last = "busy or draft present"; return; }
			const excerpt = sessionExcerpt(ctx.sessionManager, settings.trigger);
			if (excerpt === undefined) {
				last = settings.trigger === "questions" ? "no follow-up detected" : "no eligible context";
				return;
			}
			if (!ensureEditor(ctx)) { last = "unsupported editor"; return; }
			last = "waiting for input";
			timer = setTimeout(() => {
				timer = undefined;
				void predict(ctx, model, excerpt);
			}, PREDICTION_DELAY_MS);
		} catch {
			last = "editor or context unavailable";
		}
	});
	pi.on("agent_start", clearSuggestion);
	pi.on("input", clearSuggestion);
	pi.on("model_select", clearSuggestion);
	pi.on("session_start", clearSuggestion);
	pi.on("session_tree", clearSuggestion);
	pi.on("session_before_compact", clearSuggestion);
	pi.on("user_bash", clearSuggestion);
	pi.on("session_shutdown", () => {
		clearSuggestion();
		editorTui = undefined;
	});

	pi.registerCommand("next-prompt", {
		description: "Show, enable, disable or configure the model for next-prompt suggestions",
		handler: async (args, ctx) => {
			const mode = args.trim();
			if (mode && mode !== "status") {
				const next = { ...settings };
				if (mode === "on" || mode === "off") {
					next.enabled = mode === "on";
				} else if (mode === "all" || mode === "questions") {
					next.trigger = mode;
					next.enabled = true;
				} else if (mode === "model session" || mode === "model small") {
					next.model = mode === "model small" ? "small" : "session";
				} else {
					ctx.ui.notify("Usage: /next-prompt [on|off|all|questions|status|model session|model small]", "warning");
					return;
				}
				clearSuggestion();
				// Stop immediately even if the stored preference cannot be updated.
				if (!next.enabled) settings.enabled = false;
				try {
					saveSettings(agentDir, settingsPath, next);
					settings = next;
				} catch {
					ctx.ui.notify(next.enabled ? "Could not save the Next Prompt preference; settings unchanged."
						: "Next Prompt is off in this process, but the profile preference could not be updated.", "error");
					return;
				}
			}
			const selected = resolvePredictionModel(ctx, ctx.model, settings.model, agentDir);
			const model = selected ? modelSpec(selected).replace(/[\p{C}\s]/gu, " ").slice(0, 160) : "unavailable";
			ctx.ui.notify(`Next prompt: ${settings.enabled ? "on" : "off"} (trigger: ${settings.trigger}, preference: ${settings.model}, model: ${model}, last: ${last})`, "info");
		},
	});
}
