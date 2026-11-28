import { basename, isAbsolute, relative, resolve, sep } from "node:path";
import type { IconGap } from "./types.ts";

export function withIcon(glyph: string, text: string, iconGap: IconGap): string {
	return `${glyph}${iconGap}${text}`;
}

export function formatTokensPerSec(tps: number): string {
	if (tps >= 100) return `${Math.round(tps)} tk/s`;
	if (tps >= 10) return `${tps.toFixed(0)} tk/s`;
	return `${tps.toFixed(1)} tk/s`;
}

export function formatTokens(count: number): string {
	if (count < 1000) return count.toString();
	if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
	if (count < 10_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
	return `${Math.round(count / 1_000_000)}M`;
}

export function formatCwd(cwd: string, maxLen = 34, home = process.env.HOME || process.env.USERPROFILE): string {
	let display = cwd;
	if (home) {
		const resolvedCwd = resolve(cwd);
		const resolvedHome = resolve(home);
		const rel = relative(resolvedHome, resolvedCwd);
		const inside = rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
		if (inside) {
			display = rel === "" ? "~" : `~${sep}${rel}`;
		}
	}
	if (display.length <= maxLen) return display;
	const parts = display.split(sep).filter(Boolean);
	if (parts.length <= 2) return `…${display.slice(-(maxLen - 1))}`;
	const head = display.startsWith(sep) ? sep : "";
	const shortened = parts.map((p, idx) =>
		idx === 0 && p === "~" ? "~" : idx === parts.length - 1 ? p : p[0],
	);
	const joined = head + shortened.join(sep);
	return joined.length <= maxLen ? joined : `…${joined.slice(-(maxLen - 1))}`;
}

export function sanitizeStatusText(text: string): string {
	return text.replace(/[\r\n\t]/g, " ").replace(/ +/g, " ").trim();
}

export function formatTerminalTitle(
	cwd: string,
	branch: string | null | undefined,
	sessionName: string | undefined,
	isAgentWorking: boolean,
): string {
	const project = basename(cwd) || cwd;
	const prefix = isAgentWorking ? "⠋ " : "";
	const parts = [`${prefix}π ${project}`];
	if (branch) parts.push(branch);
	if (sessionName) parts.push(sessionName);
	return parts.join(" · ");
}
