import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CustomEditor, getAgentDir, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { decorateEditor } from "./editor.ts";
import { conversationExcerpt, INSTRUCTIONS, parseSuggestion } from "./suggestion.ts";

type EditorFactory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;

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
	let request: AbortController | undefined;
	let editorTui: TUI | undefined;
	const ownFactories = new WeakSet<EditorFactory>();

	function clearSuggestion() {
		request?.abort();
		request = undefined;
		suggestion = undefined;
		editorTui?.requestRender();
	}

	function ensureEditor(ctx: ExtensionContext) {
		const previous = ctx.ui.getEditorComponent();
		if (previous && ownFactories.has(previous)) return;
		const factory: EditorFactory = (tui, theme, keys) => {
			editorTui = tui;
			const editor = previous ? previous(tui, theme, keys) : new CustomEditor(tui, theme, keys);
			return decorateEditor(editor, {
				getSuggestion: () => suggestion,
				clearSuggestion,
				dim: (text) => ctx.ui.theme.fg("dim", text),
			});
		};
		ownFactories.add(factory);
		ctx.ui.setEditorComponent(factory);
	}

	async function predict(ctx: ExtensionContext) {
		const model = ctx.model;
		if (!enabled || ctx.mode !== "tui" || !model || !ctx.isIdle() || ctx.ui.getEditorText() !== "") return;
		const excerpt = conversationExcerpt(ctx.sessionManager.getBranch());
		if (excerpt === undefined) return;
		const controller = new AbortController();
		request = controller;
		const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8_000)]);
		try {
			ensureEditor(ctx);
			const reply = await ctx.modelRegistry.complete(model, {
				systemPrompt: INSTRUCTIONS,
				messages: [{ role: "user", content: excerpt, timestamp: Date.now() }],
			}, { signal, maxTokens: 140 });
			if (signal.aborted || request !== controller || !ctx.isIdle() || ctx.model !== model ||
				(reply.stopReason !== "stop" && reply.stopReason !== "length")) return;
			const result = parseSuggestion(reply.content.map((part) => part.type === "text" ? part.text : "").join(""));
			if (!result) return;
			// Don't recreate an editor with a live draft if another extension replaced ours.
			const factory = ctx.ui.getEditorComponent();
			if (!factory || !ownFactories.has(factory)) {
				if (ctx.ui.getEditorText() !== "") return;
				ensureEditor(ctx);
			}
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
		if (!event.aborted) void predict(ctx); // Never block Pi's settled-event dispatch on model I/O.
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
