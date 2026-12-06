export type FooterStyle = "clean" | "compact" | "default";

export type IconGap = " " | "  ";

export type FooterModuleKey =
	| "editor"
	| "terminalTitle"
	| "model"
	| "cwd"
	| "git"
	| "session"
	| "mcp"
	| "tokens"
	| "tps"
	| "cache"
	| "providerUsage"
	| "copilotQuota"
	| "context"
	| "autoMode"
	| "copilotRoute"
	| "goal";

export type FooterModulesConfig = Record<FooterModuleKey, boolean>;

export interface FooterSettings {
	style: FooterStyle;
	embeddedContextLine: boolean;
	iconGap: IconGap;
	modules: FooterModulesConfig;
}

export interface GitStatusState {
	staged: number;
	unstaged: number;
	untracked: number;
	ahead: number;
	behind: number;
}

export interface UsageStats {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	latestCacheHitRate: number | null;
}

export interface DisplayedTps {
	tps: number;
	live: boolean;
}

export interface UsageWindow {
	unit: "minute" | "hour" | "day" | "week" | "month";
	count: number;
}

export type ProviderUsageMeter = { label?: string; window?: UsageWindow } & (
	| { kind: "percent"; remaining: number }
	| { kind: "count"; used: number; limit: number; overagePermitted?: boolean }
	| { kind: "unlimited" }
);

export interface ProviderUsageSnapshot {
	provider: string;
	meters: readonly ProviderUsageMeter[];
}

export interface AutoModeStatusState {
	enabled: boolean;
	profile: "strict" | "balanced" | "relaxed";
	hardBlockDeny: boolean;
	classifier: string;
	activeModel: string | null;
	stats: {
		evaluated: number;
		fastPath: number;
		allowed: number;
		asked: number;
		denied: number;
		blocked: number;
		totalTokens: number;
	};
}

export type DaybreakStatus = "checking catalog" | "ready" | "requested" | "confirmed" | "unconfirmed";

export interface TextMeasureOps {
	visibleWidth(text: string): number;
	truncateToWidth(text: string, maxWidth: number, ellipsis?: string): string;
}
