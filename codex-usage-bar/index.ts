import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { settings } from "@oh-my-pi/pi-coding-agent";
import {
	cfgStatusLineLeftSegments,
	cfgStatusLinePreset,
	cfgStatusLineRightSegments,
	cfgStatusLineSegmentOptions,
} from "@oh-my-pi/pi-coding-agent/modes/settings";
import { truncateToWidth } from "@oh-my-pi/pi-tui";
import { sanitizeStatusText } from "@oh-my-pi/pi-tui/chrome";
import {
	getPreset,
	SEGMENTS,
	type SegmentContext,
	type StatusLinePreset,
	type StatusLineSegmentId,
} from "@oh-my-pi/pi-tui/status-line";
import { theme } from "@oh-my-pi/pi-tui/theme";

const STARTUP_PLACEHOLDER = "…";
const USAGE_SEGMENT: StatusLineSegmentId = "usage";
const SESSION_NAME_SEGMENT: StatusLineSegmentId = "session_name";

type SegmentOptions = Record<string, unknown>;

export interface UsageBarLayout {
	preset: "custom";
	leftSegments: StatusLineSegmentId[];
	rightSegments: StatusLineSegmentId[];
}

/**
 * Add OMP's quota segment without replacing the user's segment order.
 * The segment renderer is replaced below so percentages count down.
 * The session name remains the outermost right-hand segment when present.
 */
export function withUsageSegment(
	preset: StatusLinePreset,
	configuredLeft: readonly StatusLineSegmentId[],
	configuredRight: readonly StatusLineSegmentId[],
): UsageBarLayout {
	const presetDefinition = getPreset(preset);
	const leftSegments = [
		...(preset === "custom" ? configuredLeft : presetDefinition.leftSegments),
	];
	const rightSegments = [
		...(preset === "custom" ? configuredRight : presetDefinition.rightSegments),
	];

	if (!rightSegments.includes(USAGE_SEGMENT)) {
		const sessionNameIndex = rightSegments.indexOf(SESSION_NAME_SEGMENT);
		rightSegments.splice(
			sessionNameIndex === -1 ? rightSegments.length : sessionNameIndex,
			0,
			USAGE_SEGMENT,
		);
	}

	return { preset: "custom", leftSegments, rightSegments };
}

export function remainingUsagePercent(usedPercent: number): number {
	const boundedUsed = Math.min(Math.max(usedPercent, 0), 100);
	const remaining = 100 - boundedUsed;
	return Math.round(remaining);
}

function formatRemainingReset(value: number, unit: "m" | "h"): string {
	if (unit === "m") {
		if (value < 60) return `${value}m`;
		const hours = Math.floor(value / 60);
		const minutes = value % 60;
		return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
	}

	if (value < 24) return `${value}h`;
	const days = Math.floor(value / 24);
	const hours = value % 24;
	return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}

function formatRemainingQuotaWindow(
	ctx: SegmentContext,
	label: string,
	usedPercent: number,
	reset: number | undefined,
	resetUnit: "m" | "h",
): string {
	const remaining = remainingUsagePercent(usedPercent);
	const color = remaining <= 20 ? "error" : remaining <= 50 ? "warning" : "muted";
	const percentText = theme.fg(
		color,
		`${ctx.startupPlaceholder ? STARTUP_PLACEHOLDER : remaining}%`,
	);
	const resetText =
		reset !== undefined
			? theme.fg("muted", ctx.startupPlaceholder ? " (…)" : ` (${formatRemainingReset(reset, resetUnit)})`)
			: "";
	return `${label} ${percentText}${resetText}`;
}

function renderRemainingUsage(ctx: SegmentContext) {
	const usage = ctx.usage;
	if (!usage || (!usage.fiveHour && !usage.daily && !usage.sevenDay && !usage.monthly)) {
		return { content: "", visible: false };
	}

	const parts: string[] = [];
	if (usage.tier) {
		const tier = ctx.startupPlaceholder
			? STARTUP_PLACEHOLDER
			: truncateToWidth(sanitizeStatusText(usage.tier), 40);
		if (tier) parts.push(theme.fg("accent", tier));
	}
	if (usage.fiveHour) {
		parts.push(formatRemainingQuotaWindow(ctx, "5h", usage.fiveHour.percent, usage.fiveHour.resetMinutes, "m"));
	}
	if (usage.daily) {
		parts.push(formatRemainingQuotaWindow(ctx, "1d", usage.daily.percent, usage.daily.resetMinutes, "m"));
	}
	if (usage.sevenDay) {
		parts.push(formatRemainingQuotaWindow(ctx, "7d", usage.sevenDay.percent, usage.sevenDay.resetHours, "h"));
	}
	if (usage.monthly) {
		parts.push(formatRemainingQuotaWindow(ctx, "mo", usage.monthly.percent, usage.monthly.resetHours, "h"));
	}

	const text = parts.join(theme.sep.dot);
	return {
		content: theme.icon.time ? `${theme.icon.time} ${text}` : text,
		visible: true,
	};
}

let remainingUsageSegmentInstalled = false;

function installRemainingUsageSegment(): void {
	if (remainingUsageSegmentInstalled) return;
	SEGMENTS.usage.render = renderRemainingUsage;
	remainingUsageSegmentInstalled = true;
}

function mergeSegmentOptions(base: SegmentOptions, overrides: SegmentOptions): SegmentOptions {
	const merged: SegmentOptions = { ...base };
	for (const [key, value] of Object.entries(overrides)) {
		const current = merged[key];
		const currentIsObject = typeof current === "object" && current !== null && !Array.isArray(current);
		const valueIsObject = typeof value === "object" && value !== null && !Array.isArray(value);
		merged[key] =
			currentIsObject && valueIsObject
				? { ...(current as SegmentOptions), ...(value as SegmentOptions) }
				: value;
	}
	return merged;
}

function enableUsageSegment(): void {
	const preset = cfgStatusLinePreset.get(settings);
	const configuredLeft = cfgStatusLineLeftSegments.get(settings);
	const configuredRight = cfgStatusLineRightSegments.get(settings);
	const layout = withUsageSegment(preset, configuredLeft, configuredRight);
	const leftChanged =
		configuredLeft.length !== layout.leftSegments.length ||
		configuredLeft.some((segment, index) => segment !== layout.leftSegments[index]);
	const rightChanged =
		configuredRight.length !== layout.rightSegments.length ||
		configuredRight.some((segment, index) => segment !== layout.rightSegments[index]);
	const layoutChanged = preset !== layout.preset || leftChanged || rightChanged;

	if (!layoutChanged) return;

	// Switching a preset to custom would otherwise drop its built-in segment
	// options (path truncation, git details, thinking-level display, …).
	if (preset !== "custom") {
		const presetOptions = getPreset(preset).segmentOptions as SegmentOptions;
		const configuredOptions = cfgStatusLineSegmentOptions.get(settings);
		cfgStatusLineSegmentOptions.set(settings, mergeSegmentOptions(presetOptions, configuredOptions));
	}

	cfgStatusLinePreset.set(settings, layout.preset);
	cfgStatusLineLeftSegments.set(settings, layout.leftSegments);
	cfgStatusLineRightSegments.set(settings, layout.rightSegments);
}

export default function codexUsageBar(pi: ExtensionAPI): void {
	pi.setLabel("Codex Remaining Usage Bar");

	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI || ctx.mode !== "tui") return;
		installRemainingUsageSegment();
		enableUsageSegment();
	});
}
