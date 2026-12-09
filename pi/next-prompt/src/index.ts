import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CustomEditor, getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { decorateEditor, supportsGhostText } from "./editor.ts";
import { conversationExcerpt, INSTRUCTIONS, parseSuggestion } from "./suggestion.ts";

type EditorFactory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;
const PREDICTION_DELAY_MS = 300;

function loadEnabled(path: string): boolean {
	try {
		return JSON.parse(readFileSync(path, "utf8"))?.enabled === true;
	} catch {
		return false;
	}
}

function saveEnabled(dir: string, path: string, enabled: boolean): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const scratch = join(dir, `.next-prompt-${randomUUID()}.tmp`);
	try {
		writeFileSync(scratch, `${JSON.stringify({ enabled })}\n`, { flag: "wx", mode: 0o600 });
		renameSync(scratch, path);
	} finally {
		rmSync(scratch, { force: true });
	}
}

export default function nextPrompt(pi: ExtensionAPI, agentDir = getAgentDir()) {
	const settingsPath = join(agentDir, "next-prompt.json");
	let enabled = loadEnabled(settingsPath);
	let suggestion: string | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let request: AbortController | undefined;
	let editorTui: TUI | undefined;
	let editorSupported = false;
	const ownFactories = new WeakSet<EditorFactory>();

	function cancelPrediction() {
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
		return enabled && ctx.mode === "tui" && ctx.isIdle() && ctx.ui.getEditorText() === "";
	}

	async function predict(ctx: ExtensionContext, model: NonNullable<ExtensionContext["model"]>, excerpt: string) {
		const controller = new AbortController();
		try {
			if (ctx.model !== model || !canPredict(ctx) || !ensureEditor(ctx)) return;
			request = controller;
			const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]);
			const reply = await ctx.modelRegistry.complete(model, {
				systemPrompt: INSTRUCTIONS,
				messages: [{ role: "user", content: excerpt, timestamp: Date.now() }],
			}, { signal, maxTokens: 140 });
			if (signal.aborted || request !== controller || ctx.model !== model || !canPredict(ctx) ||
				(reply.stopReason !== "stop" && reply.stopReason !== "length")) return;
			const result = parseSuggestion(reply.content.map((part) => part.type === "text" ? part.text : "").join(""));
			if (!result || !ensureEditor(ctx)) return;
			suggestion = result;
			editorTui?.requestRender();
		} catch {
			// Predictions are optional: timeouts and provider/UI failures must not affect the session.
		} finally {
			if (request === controller) request = undefined;
		}
	}

	pi.on("agent_settled", (event, ctx) => {
		clearSuggestion();
		const model = ctx.model;
		if (event.aborted || !model || !canPredict(ctx)) return;
		try {
			const excerpt = conversationExcerpt(ctx.sessionManager.getBranch());
			if (excerpt === undefined || !ensureEditor(ctx)) return;
			timer = setTimeout(() => {
				timer = undefined;
				void predict(ctx, model, excerpt);
			}, PREDICTION_DELAY_MS);
		} catch {
			// A failed editor setup should not affect the session either.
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
		description: "Show, enable or disable automatic next-prompt suggestions for this Pi profile",
		handler: async (args, ctx) => {
			const mode = args.trim();
			if (mode === "on" || mode === "off") {
				const next = mode === "on";
				// Stop immediately even if the stored preference cannot be updated.
				if (!next) enabled = false;
				clearSuggestion();
				try {
					saveEnabled(agentDir, settingsPath, next);
					enabled = next;
				} catch {
					ctx.ui.notify(next
						? "Could not save the Next Prompt preference; no opt-in was recorded."
						: "Next Prompt is off in this process, but the profile preference could not be updated.",
					"error");
					return;
				}
			} else if (mode !== "" && mode !== "status") {
				ctx.ui.notify("Usage: /next-prompt [on|off|status]", "warning");
				return;
			}
			ctx.ui.notify(`Next prompt: ${enabled ? "on" : "off"} for this Pi profile`, "info");
		},
	});
}
