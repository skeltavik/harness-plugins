import { sep } from "node:path";
import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { renderContextTrack } from "./context-track.ts";
import { formatCwd, formatTokens, formatTokensPerSec, sanitizeStatusText, withIcon } from "./format.ts";
import { resolveModelDisplay } from "./providers/companions.ts";
import { getModelGlyph, getThinkingColorToken, SYMBOLS } from "./symbols.ts";
import type {
	AutoModeStatusState,
	DaybreakStatus,
	DisplayedTps,
	FooterSettings,
	GitStatusState,
	IconGap,
	ProviderUsageMeter,
	ProviderUsageSnapshot,
	TextMeasureOps,
	UsageStats,
	UsageWindow,
} from "./types.ts";

export interface StatusBarRenderInput {
	theme: Theme;
	width: number;
	barStyle: "clean" | "compact";
	settings: FooterSettings;
	measure: TextMeasureOps;
	cwd: string;
	branch: string | null;
	sessionName: string | undefined;
	modelId: string;
	modelProvider: string | undefined;
	modelReasoning: boolean;
	thinkingLevel: string | null;
	copilotRoute: string | undefined;
	daybreakStatus: DaybreakStatus | null;
	goalStatus: string | undefined;
	gitStatus: GitStatusState | null;
	autoModeState: AutoModeStatusState | null;
	mcpCounts: { connected: number; total: number };
	usage: UsageStats;
	tps: DisplayedTps | null;
	providerUsage: readonly ProviderUsageSnapshot[];
	contextPercent: number | null;
	contextWindow: number;
}

const USAGE_WINDOWS: Record<UsageWindow["unit"], { glyph: string; suffix?: string }> = {
	minute: { glyph: SYMBOLS.quotaHour },
	hour: { glyph: SYMBOLS.quotaHour },
	day: { glyph: SYMBOLS.quotaDay, suffix: "d" },
	week: { glyph: SYMBOLS.quotaWeek, suffix: "w" },
	month: { glyph: SYMBOLS.quotaMonth, suffix: "mo" },
};

function renderUsageMeter(theme: Theme, meter: ProviderUsageMeter, gap: IconGap): string {
	let text: string;
	let color: ThemeColor;
	if (meter.kind === "count") {
		text = `${formatTokens(meter.used)}/${formatTokens(meter.limit)}`;
		const usedRatio = meter.used / meter.limit;
		color = usedRatio >= 1 && !meter.overagePermitted ? "error" : usedRatio >= 0.8 ? "warning" : "border";
	} else if (meter.kind === "percent") {
		text = `${Math.round(meter.remaining)}%`;
		color = meter.remaining <= 10 ? "error" : meter.remaining <= 25 ? "warning" : "border";
	} else {
		text = "∞";
		color = "success";
	}
	let glyph: string = SYMBOLS.quota;
	let label = meter.label ? sanitizeStatusText(meter.label) : "";
	if (meter.window) {
		const { unit, count } = meter.window;
		const window = USAGE_WINDOWS[unit];
		glyph = window.glyph;
		// Calendar glyphs alone identify one-week and one-month windows.
		if (!label && window.suffix && !(count === 1 && (unit === "week" || unit === "month"))) {
			label = `${count}${window.suffix}`;
		}
	}
	const prefix = label ? theme.fg("dim", `${label}:`) : "";
	return withIcon(theme.fg("muted", glyph), prefix + theme.fg(color, text), gap);
}

export function renderStatusBar(input: StatusBarRenderInput): string {
	const { theme, width, barStyle, settings, measure } = input;
	if (width <= 0) return "";

	const { modules, iconGap, embeddedContextLine } = settings;
	const icon = (glyph: string, text: string) => withIcon(glyph, text, iconGap);

	// Match the 1-col horizontal margin of the 2-line editor
	const outerPad = width >= 10 ? 1 : 0;
	const innerWidth = width - outerPad * 2;

	const leftSegments: string[] = [];

	// 1. Model (with vendor glyph) + thinking level + optional inline copilot route
	if (modules.model) {
		const { label: modelLabel, hideThinkingLevel } = resolveModelDisplay(
			input.modelId,
			input.modelProvider,
			modules.copilotRoute,
		);
		const thinking = input.modelReasoning && !hideThinkingLevel ? input.thinkingLevel : null;
		const daybreakActive = input.modelProvider === "openai-codex"
			&& input.daybreakStatus !== null && input.daybreakStatus !== "checking catalog";
		const modelGlyph = getModelGlyph(input.modelId, input.modelProvider);
		const displayLabel = daybreakActive ? "Daybreak Blue" : modelLabel;
		const modelColor: ThemeColor = !daybreakActive ? "border"
			: input.daybreakStatus === "confirmed" ? "success"
			: input.daybreakStatus === "unconfirmed" ? "warning" : "muted";
		let modelSeg = theme.fg(modelColor, icon(modelGlyph, displayLabel));
		if (thinking && thinking !== "off") {
			modelSeg += `${theme.fg("dim", SYMBOLS.dot)}${theme.fg(getThinkingColorToken(thinking), thinking)}`;
		}
		if (modules.copilotRoute && input.copilotRoute) {
			modelSeg += `${theme.fg("dim", SYMBOLS.dot)}${theme.fg("muted", sanitizeStatusText(input.copilotRoute))}`;
		}
		leftSegments.push(modelSeg);
	}

	// Keep goal status ahead of path and Git when space runs out.
	if (modules.goal && input.goalStatus) {
		const status = sanitizeStatusText(input.goalStatus).trim();
		if (status) leftSegments.push(theme.fg("accent", icon(SYMBOLS.goal, status)));
	}

	// 2. Path (muted parent, bright basename)
	if (modules.cwd) {
		const pwd = formatCwd(input.cwd);
		const lastSlash = pwd.lastIndexOf(sep);
		let pathText: string;
		if (lastSlash >= 0 && lastSlash + 1 < pwd.length) {
			pathText =
				theme.fg("muted", pwd.slice(0, lastSlash + 1)) +
				theme.fg("text", pwd.slice(lastSlash + 1));
		} else {
			pathText = theme.fg("text", pwd);
		}
		leftSegments.push(icon(theme.fg("muted", SYMBOLS.folder), pathText));
	}

	// 3. Git branch + ahead/behind + dirty counts
	if (modules.git && input.branch) {
		const gs = input.gitStatus;
		const isDirty = gs !== null && (gs.staged > 0 || gs.unstaged > 0 || gs.untracked > 0);
		const branchToken: ThemeColor = isDirty ? "warning" : "success";
		let gitSeg = theme.fg(branchToken, icon(SYMBOLS.branch, input.branch));
		if (gs) {
			const parts: string[] = [];
			if (gs.ahead > 0) parts.push(theme.fg("border", `⇡${gs.ahead}`));
			if (gs.behind > 0) parts.push(theme.fg("warning", `⇣${gs.behind}`));
			if (gs.unstaged > 0) parts.push(theme.fg("warning", `*${gs.unstaged}`));
			if (gs.staged > 0) parts.push(theme.fg("success", `+${gs.staged}`));
			if (gs.untracked > 0) parts.push(theme.fg("muted", `?${gs.untracked}`));
			if (parts.length > 0) {
				gitSeg += ` ${parts.join(" ")}`;
			}
		}
		leftSegments.push(gitSeg);
	}

	const rightSegments: string[] = [];

	// 4. Session name
	if (modules.session && input.sessionName) {
		rightSegments.push(theme.fg("muted", icon(SYMBOLS.session, input.sessionName)));
	}

	// 5. Companion: pi-guardian auto-mode shield
	if (modules.autoMode && input.autoModeState) {
		const auto = input.autoModeState;
		if (!auto.enabled) {
			rightSegments.push(theme.fg("dim", icon(SYMBOLS.shield, "off")));
		} else {
			const token: ThemeColor =
				auto.profile === "strict"
					? "warning"
					: auto.profile === "relaxed"
						? "muted"
						: "success";
			const label = auto.hardBlockDeny ? `${auto.profile}!` : auto.profile;
			let seg = theme.fg(token, icon(SYMBOLS.shield, label));
			const { asked, blocked } = auto.stats;
			if (asked > 0 || blocked > 0) {
				const counts: string[] = [];
				if (asked > 0) counts.push(`${asked}?`);
				if (blocked > 0) counts.push(`${blocked}✕`);
				seg += ` ${theme.fg("dim", counts.join(" "))}`;
			}
			rightSegments.push(seg);
		}
	}

	// 6. MCP servers
	if (modules.mcp && input.mcpCounts.total > 0) {
		const { connected, total } = input.mcpCounts;
		const allUp = connected >= total;
		const mcpLabel = allUp ? `${connected}` : `${connected}/${total}`;
		const mcpToken: ThemeColor = allUp ? "success" : connected > 0 ? "warning" : "muted";
		rightSegments.push(theme.fg(mcpToken, icon(SYMBOLS.mcp, mcpLabel)));
	}

	// 7. Session I/O tokens
	if (modules.tokens) {
		const ioParts: string[] = [];
		if (input.usage.input > 0) ioParts.push(`↑${formatTokens(input.usage.input)}`);
		if (input.usage.output > 0) ioParts.push(`↓${formatTokens(input.usage.output)}`);
		if (ioParts.length > 0) {
			rightSegments.push(theme.fg("muted", ioParts.join(" ")));
		}
	}

	// 8. Generation throughput (tk/s)
	if (modules.tps && input.tps) {
		const tpsToken: ThemeColor = input.tps.live ? "border" : "muted";
		const rate = formatTokensPerSec(input.tps.tps);
		rightSegments.push(theme.fg(tpsToken, input.tps.live ? `~${rate}` : `avg ${rate}`));
	}

	// 9. Prompt cache hit rate
	if (
		modules.cache &&
		(input.usage.cacheRead > 0 || input.usage.cacheWrite > 0) &&
		input.usage.latestCacheHitRate !== null
	) {
		const hitPct = Math.round(input.usage.latestCacheHitRate);
		const cacheToken: ThemeColor = hitPct >= 70 ? "success" : hitPct >= 30 ? "border" : "muted";
		let cacheSeg = theme.fg(cacheToken, icon(SYMBOLS.cache, `${hitPct}%`));
		if (input.usage.cacheRead > 0) {
			cacheSeg += ` ${theme.fg("dim", `R${formatTokens(input.usage.cacheRead)}`)}`;
		}
		rightSegments.push(cacheSeg);
	}

	// 10. Account usage for the active model's provider only.
	if (modules.providerUsage) {
		const snapshot = input.providerUsage.find(({ provider }) => provider === input.modelProvider);
		if (snapshot?.meters.length) {
			rightSegments.push(snapshot.meters.map(m => renderUsageMeter(theme, m, iconGap)).join(" "));
		}
	}

	// 11. Context window (either embedded track in gap, or right-side badge)
	const useTrack =
		modules.context && embeddedContextLine && barStyle === "clean" && input.contextWindow > 0;
	const showRightContextBadge =
		modules.context && !useTrack && (input.contextPercent !== null || input.contextWindow > 0);
	if (showRightContextBadge) {
		const pctVal = input.contextPercent ?? 0;
		const ctxToken: ThemeColor = pctVal > 90 ? "error" : pctVal > 70 ? "warning" : "muted";
		const pctStr =
			input.contextPercent !== null
				? `${pctVal.toFixed(1)}%/${formatTokens(input.contextWindow)}`
				: `?/${formatTokens(input.contextWindow)}`;
		rightSegments.push(theme.fg(ctxToken, icon(SYMBOLS.context, pctStr)));
	}

	const sepStr = theme.fg("dim", "  ·  ");
	// Measure the full rendered string (ANSI and grapheme widths need not be additive).
	// Only the side being shortened changes; retain the other measurement.
	let leftRendered = leftSegments.join(sepStr);
	let rightRendered = rightSegments.join(sepStr);
	let leftW = measure.visibleWidth(leftRendered);
	let rightW = measure.visibleWidth(rightRendered);
	const minGap = useTrack ? 10 : 2;

	while (leftW + minGap + rightW > innerWidth && rightSegments.length > 0) {
		rightSegments.shift();
		rightRendered = rightSegments.join(sepStr);
		rightW = measure.visibleWidth(rightRendered);
	}
	while (leftW + minGap + rightW > innerWidth && leftSegments.length > 1) {
		leftSegments.pop();
		leftRendered = leftSegments.join(sepStr);
		leftW = measure.visibleWidth(leftRendered);
	}
	const gap = Math.max(0, innerWidth - leftW - rightW);

	let content: string;
	if (gap === 0) {
		content = measure.truncateToWidth(leftRendered + rightRendered, innerWidth, "…");
	} else if (useTrack) {
		content = `${leftRendered}${renderContextTrack(theme, gap, input.contextPercent, input.contextWindow, rightSegments.length > 0)}${rightRendered}`;
	} else {
		content = `${leftRendered}${" ".repeat(gap)}${rightRendered}`;
	}

	const pad = " ".repeat(outerPad);
	return `${pad}${content}${pad}`;
}

export function renderExtensionStatusLine(
	extStatuses: ReadonlyMap<string, string>,
	theme: Theme,
	width: number,
	measure: TextMeasureOps,
	excludeKeys: ReadonlySet<string>,
): string | null {
	const otherStatuses = Array.from(extStatuses.entries()).filter(([key]) => !excludeKeys.has(key));
	if (otherStatuses.length === 0) return null;

	const sorted = otherStatuses
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([, text]) => sanitizeStatusText(text))
		.join("  ");
	const pad = width >= 10 ? " " : "";
	return measure.truncateToWidth(`${pad}${sorted}`, width, theme.fg("dim", "..."));
}
