import { describe, expect, test } from "bun:test";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { getFooterArgumentCompletions } from "../commands.ts";
import { renderExtensionStatusLine, renderStatusBar, type StatusBarRenderInput } from "../render.ts";
import { createDefaultSettings } from "../settings.ts";
import { SYMBOLS } from "../symbols.ts";
import type { TextMeasureOps } from "../types.ts";

const plainTheme: Theme = {
	fg: (_color, text) => text,
};

const simpleMeasure: TextMeasureOps = {
	visibleWidth: (text) => text.length,
	truncateToWidth: (text, maxWidth, ellipsis = "…") => {
		if (text.length <= maxWidth) return text;
		return text.slice(0, Math.max(0, maxWidth - ellipsis.length)) + ellipsis;
	},
};

function baseInput(overrides: Partial<StatusBarRenderInput> = {}): StatusBarRenderInput {
	return {
		theme: plainTheme,
		width: 140,
		barStyle: "clean",
		settings: createDefaultSettings(),
		measure: simpleMeasure,
		cwd: "/home/user/projects/my-app",
		branch: "main",
		sessionName: "refactor",
		modelId: "claude-sonnet-4-5",
		modelProvider: "anthropic",
		modelReasoning: true,
		thinkingLevel: "high",
		copilotRoute: undefined,
		daybreakStatus: null,
		goalStatus: undefined,
		gitStatus: { staged: 1, unstaged: 2, untracked: 0, ahead: 1, behind: 0 },
		autoModeState: null,
		mcpCounts: { connected: 3, total: 3 },
		usage: {
			input: 2000,
			output: 1500,
			cacheRead: 18000,
			cacheWrite: 0,
			cost: 0.01,
			latestCacheHitRate: 88,
		},
		tps: { tps: 64, live: false },
		providerUsage: [{
			provider: "anthropic",
			meters: [{ kind: "count", used: 200, limit: 1000 }],
		}],
		contextPercent: 18,
		contextWindow: 200_000,
		...overrides,
	};
}

describe("status bar rendering & module toggles", () => {
	test("renders all active segments and embedded context track in clean style", () => {
		const line = renderStatusBar(baseInput({ width: 190 }));
		expect(line).toContain("claude-sonnet-4-5");
		expect(line).toContain("high");
		expect(line).toContain("my-app");
		expect(line).toContain("main");
		expect(line).toContain("⇡1");
		expect(line).toContain("*2");
		expect(line).toContain("+1");
		expect(line).toContain("18%");
		expect(line).toContain("200k");
		expect(line).toContain("avg 64 tk/s");
		expect(renderStatusBar(baseInput({ width: 190, tps: { tps: 42, live: true } }))).toContain("~42 tk/s");
		expect(line).toContain("↑2.0k ↓1.5k");
		expect(line).toContain("88% R18k");
		expect(line).toContain(`${SYMBOLS.quota}  200/1.0k`);
	});

	test("respects individual module toggles", () => {
		const settings = createDefaultSettings();
		settings.modules.git = false;
		settings.modules.mcp = false;
		settings.modules.providerUsage = false;
		settings.modules.tps = false;
		settings.modules.context = false;

		const line = renderStatusBar(baseInput({ settings, width: 140 }));
		expect(line).toContain("claude-sonnet-4-5");
		expect(line).not.toContain("main");
		expect(line).not.toContain(SYMBOLS.mcp);
		expect(line).not.toContain("200/1.0k");
		expect(line).not.toContain("tk/s");
		expect(line).not.toContain("200k");
	});

	test("uses hour, week, and month glyphs for only the active provider", () => {
		const settings = createDefaultSettings();
		settings.modules.context = false;
		settings.iconGap = " ";
		const input = baseInput({
			settings,
			width: 190,
			modelProvider: "third-party",
			providerUsage: [
				{ provider: "third-party", meters: [
					{ kind: "percent", window: { unit: "hour", count: 5 }, remaining: 90 },
					{ kind: "percent", window: { unit: "week", count: 1 }, remaining: 31 },
					{ kind: "percent", window: { unit: "month", count: 1 }, remaining: 15 },
				] },
				{ provider: "inactive", meters: [{ kind: "unlimited" }] },
			],
		});
		const active = renderStatusBar(input);
		expect(active).toContain(`${SYMBOLS.quotaHour} 90% ${SYMBOLS.quotaWeek} 31% ${SYMBOLS.quotaMonth} 15%`);
		expect(active).not.toContain(SYMBOLS.quota);

		const switched = renderStatusBar({ ...input, modelProvider: "inactive" });
		expect(switched).toContain(`${SYMBOLS.quota} ∞`);
		for (const glyph of [SYMBOLS.quotaHour, SYMBOLS.quotaWeek, SYMBOLS.quotaMonth]) {
			expect(switched).not.toContain(glyph);
		}

		for (const modelProvider of [undefined, "unsupported"]) {
			const unavailable = renderStatusBar({ ...input, modelProvider });
			for (const glyph of [SYMBOLS.quota, SYMBOLS.quotaHour, SYMBOLS.quotaWeek, SYMBOLS.quotaMonth]) {
				expect(unavailable).not.toContain(glyph);
			}
		}
	});

	test("switches to right-side context badge in compact style", () => {
		const line = renderStatusBar(baseInput({ barStyle: "compact", width: 160 }));
		expect(line).toContain(`${SYMBOLS.context}  18.0%/200k`);
	});

	test("shows Daybreak Blue instead of the model name, retaining the OpenAI glyph", () => {
		const discoveredModel = "newly-discovered-codex-model";
		for (const status of ["ready", "requested", "confirmed", "unconfirmed"] as const) {
			const line = renderStatusBar(baseInput({
				modelId: discoveredModel, modelProvider: "openai-codex", daybreakStatus: status, width: 190,
			}));
			expect(line).toContain(`${SYMBOLS.openai}  Daybreak Blue · high`);
			expect(line).not.toContain(discoveredModel);
		}
		const checking = renderStatusBar(baseInput({
			modelId: discoveredModel, modelProvider: "openai-codex", daybreakStatus: "checking catalog",
		}));
		expect(checking).toContain(discoveredModel);
		expect(checking).not.toContain("Daybreak Blue");
		expect(renderStatusBar(baseInput({ daybreakStatus: "confirmed" }))).not.toContain("Daybreak Blue");
		const disabled = createDefaultSettings();
		disabled.modules.model = false;
		expect(renderStatusBar(baseInput({
			settings: disabled, modelProvider: "openai-codex", daybreakStatus: "confirmed",
		}))).not.toContain("Daybreak Blue");
	});

	test("keeps the goal ahead of path and Git on narrow terminals in both styles", () => {
		for (const barStyle of ["clean", "compact"] as const) {
			const width = 72;
			const line = renderStatusBar(baseInput({ barStyle, width, goalStatus: "Pursuing goal (2K / 50K)" }));
			expect(line.length).toBeLessThanOrEqual(width);
			expect(line).toContain(`${SYMBOLS.goal}  Pursuing goal (2K / 50K)`);
			expect(line).not.toContain("my-app");
		}
	});

	test("measures each unchanged rendered side only once, including ANSI and wide glyphs", () => {
		const theme = { fg: (_color, text) => `\x1b[36m${text}\x1b[39m` } as Theme;
		for (const barStyle of ["clean", "compact"] as const) {
			for (const width of [45, 80, 320]) {
				const measured: string[] = [];
				const measure = {
					visibleWidth: (text: string) => {
						measured.push(text);
						return visibleWidth(text);
					},
					truncateToWidth,
				};
				const line = renderStatusBar(baseInput({
					width, barStyle, theme, measure,
					goalStatus: "Build 👩‍💻", sessionName: "修正",
				}));
				expect(visibleWidth(line)).toBeLessThanOrEqual(width);
				expect(line).toContain("claude-sonnet-4-5");
				const nonempty = measured.filter(Boolean);
				expect(nonempty.length).toBe(new Set(nonempty).size);
				if (width === 320) expect(measured).toHaveLength(2);
				else expect(measured.length).toBeGreaterThan(2);
			}
		}
	});

	test("drops right-side then left-side segments gracefully on narrow terminals", () => {
		const narrow = renderStatusBar(baseInput({ width: 45 }));
		expect(narrow.length).toBeLessThanOrEqual(45);
		expect(narrow).toContain("claude-sonnet-4-5");
	});

	test("formats optional companion hooks when present and omits when disabled", () => {
		const withFusion = renderStatusBar(
			baseInput({
				modelId: "high",
				modelProvider: "github-copilot-fusion",
				copilotRoute: "→ gpt-5",
				autoModeState: {
					enabled: true,
					profile: "balanced",
					hardBlockDeny: false,
					classifier: "fast",
					activeModel: null,
					stats: { evaluated: 5, fastPath: 4, allowed: 1, asked: 1, denied: 0, blocked: 0, totalTokens: 100 },
				},
				width: 180,
			}),
		);
		expect(withFusion).toContain("fusion:high");
		expect(withFusion).toContain("→ gpt-5");
		expect(withFusion).toContain(`${SYMBOLS.shield}  balanced 1?`);

		const settings = createDefaultSettings();
		settings.modules.autoMode = false;
		settings.modules.copilotRoute = false;
		const withoutCompanions = renderStatusBar(
			baseInput({
				settings,
				modelId: "high",
				modelProvider: "github-copilot-fusion",
				copilotRoute: "→ gpt-5",
				autoModeState: {
					enabled: true,
					profile: "balanced",
					hardBlockDeny: false,
					classifier: "fast",
					activeModel: null,
					stats: { evaluated: 5, fastPath: 4, allowed: 1, asked: 1, denied: 0, blocked: 0, totalTokens: 100 },
				},
				width: 180,
			}),
		);
		expect(withoutCompanions).not.toContain("fusion:high");
		expect(withoutCompanions).not.toContain("→ gpt-5");
		expect(withoutCompanions).not.toContain(SYMBOLS.shield);
	});

	test("renders secondary extension status line while excluding inline keys", () => {
		const statuses = new Map<string, string>([
			["copilot-auto", "inline"],
			["z-ext", "z status"],
			["a-ext", "a\nstatus"],
		]);
		const line = renderExtensionStatusLine(
			statuses,
			plainTheme,
			80,
			simpleMeasure,
			new Set(["copilot-auto"]),
		);
		expect(line).toBe(" a status  z status");
	});
});

describe("/footer argument completions", () => {
	test("completes top-level subcommands and module names", () => {
		const top = getFooterArgumentCompletions("co");
		expect(top?.map((i) => i.value)).toEqual(["compact", "context"]);

		const mod = getFooterArgumentCompletions("toggle cop");
		expect(mod?.map((i) => i.value)).toEqual(["toggle copilotQuota", "toggle copilotRoute"]);
	});
});
