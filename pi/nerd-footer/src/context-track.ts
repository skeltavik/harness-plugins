import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { formatTokens } from "./format.ts";
import { SYMBOLS } from "./symbols.ts";

export function renderContextTrack(
	theme: Theme,
	gapWidth: number,
	contextPercent: number | null,
	contextWindow: number,
	rightSegmentsPresent: boolean,
): string {
	if (gapWidth <= 0) return "";
	if (contextPercent === null || contextWindow <= 0) {
		return " ".repeat(gapWidth);
	}

	const leftSpace = "  ";
	const rightSpace = rightSegmentsPresent ? "  " : "";
	const innerWidth = gapWidth - leftSpace.length - rightSpace.length;
	if (innerWidth < 6) {
		return " ".repeat(gapWidth);
	}

	const pct = Math.max(0, contextPercent);
	const clamped = Math.min(100, pct);
	const accentToken: ThemeColor = pct > 90 ? "error" : pct > 70 ? "warning" : "border";
	const labelDimToken: ThemeColor = pct > 90 ? "error" : pct > 70 ? "warning" : "muted";

	const pctLabel = `${Math.round(pct)}%`;
	const winLabel = formatTokens(contextWindow);
	const minWidthForLabels = pctLabel.length + winLabel.length + 4;

	let showLabels = innerWidth >= minWidthForLabels;
	let winStart = -1;
	let trackLen = innerWidth;
	if (showLabels) {
		winStart = innerWidth - winLabel.length - 1;
		trackLen = winStart;
	}

	const filledLen = Math.min(trackLen, Math.max(1, Math.round((clamped / 100) * trackLen)));

	let pctStart = -1;
	if (showLabels) {
		const maxStart = trackLen - pctLabel.length - 1;
		if (maxStart >= 1) {
			pctStart = Math.min(maxStart, Math.max(1, filledLen));
		} else {
			showLabels = false;
			winStart = -1;
			trackLen = innerWidth;
		}
	}

	let out = "";
	let currentToken: ThemeColor | null = null;
	let buffer = "";

	const flush = () => {
		if (!buffer || !currentToken) return;
		out += theme.fg(currentToken, buffer);
		buffer = "";
	};

	const emit = (token: ThemeColor, text: string) => {
		if (token !== currentToken) {
			flush();
			currentToken = token;
		}
		buffer += text;
	};

	let i = 0;
	while (i < innerWidth) {
		if (showLabels && i === pctStart) {
			emit(accentToken, pctLabel);
			i += pctLabel.length;
		} else if (showLabels && i === winStart) {
			emit(labelDimToken, winLabel);
			i += winLabel.length;
		} else {
			const filled = i < filledLen;
			let end = filled ? Math.min(Math.ceil(innerWidth), Math.ceil(filledLen)) : Math.ceil(innerWidth);
			// Emit one run of identical glyphs, stopping at a label or colour boundary.
			// Labels are only reached at integer columns, just as in the original loop.
			if (showLabels && Number.isInteger(pctStart) && pctStart > i) end = Math.min(end, pctStart);
			if (showLabels && Number.isInteger(winStart) && winStart > i) end = Math.min(end, winStart);
			emit(filled ? accentToken : "borderMuted", SYMBOLS.hline.repeat(end - i));
			i = end;
		}
	}
	flush();

	return `${leftSpace}${out}${rightSpace}`;
}
