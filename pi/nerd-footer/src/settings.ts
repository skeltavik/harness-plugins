import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { FooterModuleKey, FooterModulesConfig, FooterSettings } from "./types.ts";

export const MODULE_KEYS: readonly FooterModuleKey[] = [
	"editor",
	"terminalTitle",
	"model",
	"cwd",
	"git",
	"session",
	"mcp",
	"tokens",
	"tps",
	"cache",
	"providerUsage",
	"copilotQuota",
	"context",
	"autoMode",
	"copilotRoute",
	"goal",
] as const;

export const MODULE_DESCRIPTIONS: Record<FooterModuleKey, string> = {
	editor: "Clean 2-line theme-aware editor (replaces violet/pink thinking borders)",
	terminalTitle: "Terminal window/tab title with spinner, project, branch, and session",
	model: "Model name with vendor Nerd Font glyph and thinking level",
	cwd: "Shortened current working directory path",
	git: "Git branch, ahead/behind arrows, and staged/unstaged/untracked counts",
	session: "Active Pi session name tag",
	mcp: "Connected/configured MCP server counter",
	tokens: "Session input/output token counts (↑ / ↓)",
	tps: "Live and finalized generation throughput (tk/s)",
	cache: "Latest prompt cache hit rate and cached read tokens",
	providerUsage: "Account usage and quota for configured providers",
	copilotQuota: "Include GitHub Copilot in provider usage",
	context: "Context window progress track or right-side badge",
	autoMode: "Companion badge for pi-guardian (auto-mode:state event)",
	copilotRoute: "Companion label/status for copilot-auto & fusion routing",
	goal: "Companion badge for pi-goal status and usage",
};

export function createDefaultModules(): FooterModulesConfig {
	return {
		editor: true,
		terminalTitle: true,
		model: true,
		cwd: true,
		git: true,
		session: true,
		mcp: true,
		tokens: true,
		tps: true,
		cache: true,
		providerUsage: true,
		copilotQuota: true,
		context: true,
		autoMode: true,
		copilotRoute: true,
		goal: true,
	};
}

export function createDefaultSettings(): FooterSettings {
	return {
		style: "clean",
		embeddedContextLine: true,
		iconGap: "  ",
		modules: createDefaultModules(),
	};
}

export function isModuleKey(value: string): value is FooterModuleKey {
	return (MODULE_KEYS as readonly string[]).includes(value);
}

export function resolveModuleKey(input: string): FooterModuleKey | null {
	const normalized = input.trim().toLowerCase().replace(/[-_]/g, "");
	for (const key of MODULE_KEYS) {
		if (key.toLowerCase() === normalized) return key;
	}
	return null;
}

export function getAgentDir(): string {
	return process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

export function getSettingsPath(agentDir = getAgentDir()): string {
	return join(agentDir, "nerd-footer.json");
}

export function loadSettings(settingsPath = getSettingsPath()): FooterSettings {
	const settings = createDefaultSettings();
	try {
		const raw = readFileSync(settingsPath, "utf8");
		const parsed = JSON.parse(raw) as Partial<FooterSettings> & {
			modules?: Partial<Record<string, unknown>>;
		};
		if (parsed.style === "clean" || parsed.style === "compact" || parsed.style === "default") {
			settings.style = parsed.style;
		}
		if (typeof parsed.embeddedContextLine === "boolean") {
			settings.embeddedContextLine = parsed.embeddedContextLine;
		}
		if (parsed.iconGap === " " || parsed.iconGap === "  ") {
			settings.iconGap = parsed.iconGap;
		}
		if (parsed.modules && typeof parsed.modules === "object") {
			for (const key of MODULE_KEYS) {
				if (typeof parsed.modules[key] === "boolean") {
					settings.modules[key] = parsed.modules[key];
				}
			}
		}
	} catch {
		// Use defaults when no settings file exists yet or file is invalid
	}
	return settings;
}

export async function saveSettings(
	settings: FooterSettings,
	settingsPath = getSettingsPath(),
): Promise<void> {
	try {
		await mkdir(dirname(settingsPath), { recursive: true });
		await writeFile(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
	} catch {
		// Best-effort persistence
	}
}
