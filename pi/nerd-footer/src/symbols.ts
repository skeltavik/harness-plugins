import type { ThemeColor } from "@earendil-works/pi-coding-agent";

// Nerd Font glyphs (verified against Nerd Fonts v3.5.1 glyphnames.json)
export const SYMBOLS = {
	dot: " · ",
	hline: "─",

	// Generic icons
	modelFallback: "\uec19", //  cod-chip
	folder: "\uf115", //  fa-folder_open_o
	branch: "\uf126", //  fa-code_fork
	mcp: "\uf1e6", //  fa-plug (MCP servers)
	cache: "\uf0e7", //  fa-bolt (cache hit rate)
	context: "\ue70f", //  context gauge
	quota: "\uf0e4", //  fa-tachometer
	quotaHour: "\uf017", //  fa-clock_o
	quotaDay: "\uf073", //  fa-calendar
	quotaWeek: "\u{f0a33}", // 󰨳 md-calendar_week
	quotaMonth: "\u{f0e17}", // 󰸗 md-calendar_month
	session: "\uf02b", //  fa-tag
	shield: "\uf132", //  fa-shield (auto-mode guardian)
	goal: "\uf024", //  fa-flag

	// Model / vendor icons
	claude: "\uec82", //  cod-claude
	openai: "\uec81", //  cod-openai
	google: "\uf1a0", //  fa-google
	microsoft: "\ued04", //  fa-microsoft
	grok: "\udb83\udc31", // 󰰱 md-alpha_x_circle
	moon: "\uf186", //  fa-moon (Kimi / Moonshot)
	meta: "\uedfe", //  fa-infinity (Meta / Llama)
	copilot: "\uf4b8", //  oct-copilot
	sparkle: "\uec21", //  cod-sparkle_filled
} as const;

export function getModelGlyph(modelId: string, provider?: string): string {
	const id = modelId.toLowerCase();
	const prov = (provider ?? "").toLowerCase();

	if (id.includes("claude") || prov.includes("anthropic")) return SYMBOLS.claude;
	if (
		id.startsWith("gpt") ||
		id.includes("codex") ||
		/^o[1-9](?:[-.]|$)/.test(id) ||
		prov.includes("openai")
	) {
		return SYMBOLS.openai;
	}
	if (id.includes("gemini") || id.includes("gemma") || prov.includes("google") || prov.includes("vertex")) {
		return SYMBOLS.google;
	}
	if (id.includes("grok") || prov.includes("xai")) return SYMBOLS.grok;
	if (id.includes("kimi") || id.includes("moonshot") || prov.includes("moonshot")) return SYMBOLS.moon;
	if (id.startsWith("mai-") || id.includes("microsoft") || id.includes("phi-") || prov.includes("azure")) {
		return SYMBOLS.microsoft;
	}
	if (id.includes("llama") || prov.includes("meta")) return SYMBOLS.meta;
	if (id.includes("deepseek") || id.includes("qwen") || id.includes("mistral")) return SYMBOLS.sparkle;
	if (prov.includes("copilot")) return SYMBOLS.copilot;
	return SYMBOLS.modelFallback;
}

export function getThinkingColorToken(level: string): ThemeColor {
	switch (level) {
		case "off":
			return "dim";
		case "minimal":
			return "muted";
		case "low":
			return "thinkingLow";
		case "medium":
			return "thinkingMedium";
		case "high":
			return "border";
		case "xhigh":
			return "warning";
		case "max":
			return "error";
		default:
			return "muted";
	}
}
