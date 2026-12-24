/**
 * Pi Theme-Aware Clean 2-Line Editor + Modular Nerd Font Status Line Extension
 *
 * Keeps Pi's native 2-line editor layout (no enclosing box, no heavy powerline pills)
 * while removing clashing thinking-level borders and adding a modular, theme-aware
 * Nerd Font status line underneath with per-model vendor glyphs.
 *
 * Commands:
 * - /footer                           Cycle style: clean -> compact -> default
 * - /footer <clean|compact|default>   Set style
 * - /footer context                   Toggle embedded context bar vs right-side badge
 * - /footer spacing                   Toggle icon gap (wide 2-space vs compact 1-space)
 * - /footer modules                   Show enabled/disabled modules
 * - /footer toggle|enable|disable <m> Configure individual modules
 * - /footer reset                     Reset all settings and modules to defaults
 */

import type {
	ExtensionAPI,
	ExtensionContext,
	ReadonlyFooterDataProvider,
	Theme,
} from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { registerFooterCommand } from "./commands.ts";
import { createCleanTwoLineEditor } from "./editor.ts";
import { formatTerminalTitle } from "./format.ts";
import { AutoModeTracker } from "./providers/companions.ts";
import { GitStatusProvider } from "./providers/git.ts";
import { McpStatusProvider } from "./providers/mcp.ts";
import { USAGE_ADAPTERS } from "./providers/quota/adapters.ts";
import { ProviderUsageTracker } from "./providers/quota/tracker.ts";
import { UsageTracker } from "./providers/usage.ts";
import { renderExtensionStatusLine, renderStatusBar } from "./render.ts";
import { getSettingsPath, loadSettings, saveSettings } from "./settings.ts";
import type { DaybreakStatus, FooterSettings, TextMeasureOps } from "./types.ts";

export * from "./commands.ts";
export * from "./context-track.ts";
export * from "./format.ts";
export * from "./providers/companions.ts";
export * from "./providers/git.ts";
export * from "./providers/mcp.ts";
export * from "./providers/quota/tracker.ts";
export * from "./providers/usage.ts";
export * from "./render.ts";
export * from "./settings.ts";
export * from "./symbols.ts";
export * from "./types.ts";

const TUI_MEASURE: TextMeasureOps = {
	visibleWidth,
	truncateToWidth,
};

function getDaybreakStatus(value: string | undefined): DaybreakStatus | null {
	const state = value?.startsWith("Daybreak Blue · ") ? value.slice("Daybreak Blue · ".length) : undefined;
	switch (state) {
		case "checking catalog":
		case "ready":
		case "requested":
		case "confirmed":
		case "unconfirmed":
			return state;
		default:
			return null;
	}
}

export default function nerdFooterExtension(pi: ExtensionAPI) {
	let settings: FooterSettings = loadSettings();
	let pendingSave = Promise.resolve();
	let isAgentWorking = false;

	let activeTui: TUI | null = null;
	let activeFooterData: ReadonlyFooterDataProvider | null = null;
	let activeCtx: ExtensionContext | null = null;
	let currentCwd = process.cwd();

	const requestRender = () => {
		activeTui?.requestRender();
	};

	const gitProvider = new GitStatusProvider(requestRender);
	const mcpProvider = new McpStatusProvider(requestRender, () => pi.getAllTools());
	const providerUsage = new ProviderUsageTracker(USAGE_ADAPTERS, requestRender);
	const usageTracker = new UsageTracker(requestRender);
	const autoModeTracker = new AutoModeTracker(pi, requestRender);

	const updateTerminalTitle = (ctx: ExtensionContext | null = activeCtx) => {
		if (!ctx?.hasUI || !settings.modules.terminalTitle) return;
		const title = formatTerminalTitle(
			ctx.sessionManager.getCwd(),
			activeFooterData?.getGitBranch(),
			ctx.sessionManager.getSessionName(),
			isAgentWorking,
		);
		ctx.ui.setTitle(title);
	};

	const syncProviders = (ctx: ExtensionContext) => {
		const cwd = ctx.sessionManager.getCwd();
		currentCwd = cwd;
		const active = settings.style !== "default";

		if (active && settings.modules.git) {
			gitProvider.start(cwd);
		} else {
			gitProvider.clear();
		}

		if (active && settings.modules.mcp) {
			mcpProvider.start(cwd);
		} else {
			mcpProvider.stop();
		}

		void providerUsage.configure(ctx, settings);

		if (active && settings.modules.autoMode) {
			autoModeTracker.query();
		}
	};

	const applyLayout = (ctx: ExtensionContext) => {
		if (!ctx.hasUI) return;

		if (settings.style === "default") {
			activeFooterData = null;
			ctx.ui.setEditorComponent(undefined);
			ctx.ui.setFooter(undefined);
			return;
		}

		if (settings.modules.editor) {
			ctx.ui.setEditorComponent((tui, editorTheme, keybindings) => {
				activeTui = tui;
				return createCleanTwoLineEditor(ctx, tui, editorTheme, keybindings);
			});
		} else {
			ctx.ui.setEditorComponent(undefined);
		}

		const barStyle = settings.style;
		ctx.ui.setFooter((tui, theme: Theme, footerData) => {
			activeTui = tui;
			activeFooterData = footerData;

			const unsubBranch = footerData.onBranchChange(() => {
				if (settings.modules.git) {
					gitProvider.refresh(ctx.sessionManager.getCwd());
				}
				updateTerminalTitle(ctx);
				tui.requestRender();
			});

			return {
				dispose() {
					unsubBranch();
					activeFooterData = null;
				},
				invalidate() {},
				render(width: number): string[] {
					const extStatuses = footerData.getExtensionStatuses();
					const daybreakStatus = getDaybreakStatus(extStatuses.get("daybreak"));
					const autoModeState = autoModeTracker.getState();
					const contextUsage = ctx.getContextUsage();
					const contextWindow = contextUsage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
					const contextPercent = contextUsage?.percent ?? null;

					const lines = [
						renderStatusBar({
							theme,
							width,
							barStyle,
							settings,
							measure: TUI_MEASURE,
							cwd: ctx.sessionManager.getCwd(),
							branch: footerData.getGitBranch(),
							sessionName: ctx.sessionManager.getSessionName(),
							modelId: ctx.model?.id ?? "no-model",
							modelProvider: ctx.model?.provider,
							modelReasoning: Boolean(ctx.model?.reasoning),
							thinkingLevel: pi.getThinkingLevel(),
							copilotRoute: extStatuses.get("copilot-auto"),
							daybreakStatus,
							goalStatus: extStatuses.get("pi-goal"),
							gitStatus: gitProvider.getState(),
							autoModeState,
							mcpCounts: mcpProvider.getCounts(),
							usage: usageTracker.computeUsageStats(ctx),
							tps: usageTracker.getDisplayedTps(),
							providerUsage: providerUsage.getSnapshots(),
							contextPercent,
							contextWindow,
						}),
					];

					// The goal module owns this status, even when toggled off.
					const exclude = new Set(["pi-goal"]);
					if (settings.modules.model && settings.modules.copilotRoute) {
						exclude.add("copilot-auto");
					}
					if (settings.modules.autoMode && autoModeState) {
						exclude.add("auto-mode");
					}
					if (settings.modules.model && daybreakStatus) {
						exclude.add("daybreak");
					}
					const extLine = renderExtensionStatusLine(
						extStatuses,
						theme,
						width,
						TUI_MEASURE,
						exclude,
					);
					if (extLine !== null) {
						lines.push(extLine);
					}
					return lines;
				},
			};
		});
	};

	// Lifecycle events
	pi.on("session_start", async (_event, ctx) => {
		activeCtx = ctx;
		usageTracker.reset();
		syncProviders(ctx);
		applyLayout(ctx);
		updateTerminalTitle(ctx);
	});

	pi.on("session_shutdown", async () => {
		const gitStopped = gitProvider.stop();
		mcpProvider.stop();
		activeTui = null;
		providerUsage.stop();
		activeFooterData = null;
		activeCtx = null;
		usageTracker.invalidateCache();
		await Promise.all([gitStopped, pendingSave]);
	});

	pi.on("agent_start", async (_event, ctx) => {
		activeCtx = ctx;
		isAgentWorking = true;
		updateTerminalTitle(ctx);
	});

	pi.on("message_start", async (event) => {
		const { message } = event;
		usageTracker.onMessageStart(message.role, message.role === "assistant" ? message.timestamp : undefined);
	});

	pi.on("message_update", async (event) => {
		usageTracker.onMessageUpdate(event.message.role, event.assistantMessageEvent);
	});

	pi.on("message_end", async (event) => {
		usageTracker.onMessageEnd(event.message);
	});

	pi.on("tool_execution_end", async () => {
		if (settings.style !== "default" && settings.modules.git) {
			gitProvider.refresh(currentCwd);
		}
	});

	pi.on("agent_settled", async (_event, ctx) => {
		activeCtx = ctx;
		isAgentWorking = false;
		usageTracker.onAgentSettled();
		if (settings.style !== "default") {
			if (settings.modules.git) gitProvider.refresh(currentCwd);
			void providerUsage.refresh();
		}
		updateTerminalTitle(ctx);
		requestRender();
	});

	pi.on("model_select", async (_event, ctx) => {
		if (ctx.model?.provider) void providerUsage.refresh(ctx.model.provider);
		requestRender();
	});

	pi.on("thinking_level_select", async () => {
		requestRender();
	});

	pi.on("session_info_changed", async (_event, ctx) => {
		activeCtx = ctx;
		updateTerminalTitle(ctx);
		requestRender();
	});

	registerFooterCommand(pi, {
		getSettings: () => settings,
		updateSettings: (next, ctx) => {
			settings = next;
			// Capture the profile now and serialize writes without delaying the UI.
			const path = getSettingsPath();
			pendingSave = pendingSave.then(() => saveSettings(next, path));
			syncProviders(ctx);
			applyLayout(ctx);
			updateTerminalTitle(ctx);
			requestRender();
		},
	});
}
