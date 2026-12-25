import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { renderContextTrack } from "../context-track.ts";
import {
	formatCwd,
	formatTerminalTitle,
	formatTokens,
	formatTokensPerSec,
	sanitizeStatusText,
} from "../format.ts";
import { parseCopilotQuotaResponse } from "../providers/quota/copilot.ts";
import { parseGitPorcelainV2 } from "../providers/git.ts";
import { countEnabledMcpServers, getConnectedMcpCount } from "../providers/mcp.ts";
import { getModelGlyph, getThinkingColorToken, SYMBOLS } from "../symbols.ts";

const plainTheme: Theme = {
	fg: (_color, text) => text,
};

describe("symbols & formatting", () => {
	test("maps model ids and providers to vendor Nerd Font glyphs", () => {
		expect(getModelGlyph("claude-sonnet-4-5")).toBe(SYMBOLS.claude);
		expect(getModelGlyph("gpt-5.2")).toBe(SYMBOLS.openai);
		expect(getModelGlyph("o3-mini")).toBe(SYMBOLS.openai);
		expect(getModelGlyph("gemini-2.5-pro")).toBe(SYMBOLS.google);
		expect(getModelGlyph("grok-4")).toBe(SYMBOLS.grok);
		expect(getModelGlyph("kimi-k2")).toBe(SYMBOLS.moon);
		expect(getModelGlyph("phi-4")).toBe(SYMBOLS.microsoft);
		expect(getModelGlyph("llama-4-scout")).toBe(SYMBOLS.meta);
		expect(getModelGlyph("deepseek-r1")).toBe(SYMBOLS.sparkle);
		expect(getModelGlyph("custom-model", "github-copilot")).toBe(SYMBOLS.copilot);
		expect(getModelGlyph("unknown-model")).toBe(SYMBOLS.modelFallback);
	});

	test("maps thinking levels to theme color tokens", () => {
		expect(getThinkingColorToken("off")).toBe("dim");
		expect(getThinkingColorToken("low")).toBe("thinkingLow");
		expect(getThinkingColorToken("medium")).toBe("thinkingMedium");
		expect(getThinkingColorToken("high")).toBe("border");
		expect(getThinkingColorToken("xhigh")).toBe("warning");
		expect(getThinkingColorToken("max")).toBe("error");
		expect(getThinkingColorToken("other")).toBe("muted");
	});

	test("formats tokens and tk/s cleanly", () => {
		expect(formatTokens(42)).toBe("42");
		expect(formatTokens(1_500)).toBe("1.5k");
		expect(formatTokens(25_400)).toBe("25k");
		expect(formatTokens(1_250_000)).toBe("1.3M");
		expect(formatTokens(12_400_000)).toBe("12M");

		expect(formatTokensPerSec(4.26)).toBe("4.3 tk/s");
		expect(formatTokensPerSec(64.4)).toBe("64 tk/s");
		expect(formatTokensPerSec(142.8)).toBe("143 tk/s");
	});

	test("shortens cwd relative to home and abbreviates long intermediate segments", () => {
		const home = resolve("home", "user");
		expect(formatCwd(join(home, "projects", "app"), 34, home)).toBe(join("~", "projects", "app"));
		expect(formatCwd(home, 34, home)).toBe("~");
		const deep = join(home, "workspace", "very-long-directory", "sub", "my-app");
		expect(formatCwd(deep, 25, home)).toBe(join("~", "w", "v", "s", "my-app"));
	});

	test("keeps a sibling with the same prefix outside the home directory", () => {
		const home = resolve("home", "user");
		const sibling = join(home + "-other", "app");
		expect(formatCwd(sibling, sibling.length, home)).toBe(sibling);
	});

	test("sanitizes status text and formats terminal title", () => {
		const project = resolve("home", "user", "pi-nerd-footer");
		expect(sanitizeStatusText("  hello\n\tworld  foo  ")).toBe("hello world foo");
		expect(formatTerminalTitle(project, "main", "demo", true)).toBe(
			"⠋ π pi-nerd-footer · main · demo",
		);
		expect(formatTerminalTitle(project, null, undefined, false)).toBe(
			"π pi-nerd-footer",
		);
	});
});

describe("providers parsing", () => {
	test("parses git porcelain v2 output", () => {
		const sample = [
			"# branch.oid 0123456789",
			"# branch.head main",
			"# branch.ab +2 -1",
			"1 M. N... 100644 100644 100644 aaa bbb src/a.ts",
			"1 .M N... 100644 100644 100644 aaa bbb src/b.ts",
			"1 MM N... 100644 100644 100644 aaa bbb src/c.ts",
			"? untracked.txt",
		].join("\n");

		expect(parseGitPorcelainV2(sample)).toEqual({
			staged: 2,
			unstaged: 2,
			untracked: 1,
			ahead: 2,
			behind: 1,
		});
	});

	test("counts connected and configured MCP servers", () => {
		expect(
			getConnectedMcpCount([
				{ name: "bash" },
				{ name: "mcp__github__list_issues" },
				{ name: "mcp__github__get_pr" },
				{ name: "mcp__xwiki__search" },
			]),
		).toBe(2);

		expect(
			countEnabledMcpServers([
				{
					mcpServers: {
						github: { command: "gh-mcp" },
						xwiki: { url: "http://localhost:8000" },
						disabled: { command: "foo", enabled: false },
					},
				},
				{
					mcpServers: {
						xwiki: { enabled: false },
						local: { command: "local-mcp" },
					},
				},
			]),
		).toBe(2);
	});

	test("parses Copilot quota payload", () => {
		expect(
			parseCopilotQuotaResponse({
				quota_snapshots: {
					premium_interactions: {
						entitlement: 1500,
						remaining: 1200,
						percent_remaining: 80,
						unlimited: false,
						overage_permitted: true,
					},
				},
			}),
		).toEqual([{ kind: "count", used: 300, limit: 1500, overagePermitted: true }]);
	});
});

describe("context track", () => {
	test("renders embedded percentage and window labels inside exact gap width", () => {
		const out = renderContextTrack(plainTheme, 24, 25, 200_000, true);
		expect(out.length).toBe(24);
		expect(out).toContain("25%");
		expect(out).toContain("200k");
		expect(out).toContain(SYMBOLS.hline);
	});

	test("preserves exact colour runs at fill and label boundaries", () => {
		const calls: Array<[string, string]> = [];
		const theme: Theme = { fg: (color, text) => { calls.push([color, text]); return text; } };
		const line = SYMBOLS.hline;
		expect(renderContextTrack(theme, 24, 25, 200_000, true)).toBe(
			`  ${line.repeat(4)}25%${line.repeat(8)}200k${line}  `,
		);
		expect(calls).toEqual([
			["border", line.repeat(4) + "25%"], ["borderMuted", line.repeat(8)],
			["muted", "200k"], ["borderMuted", line],
		]);
		calls.length = 0;
		expect(renderContextTrack(theme, 24, 95, 200_000, true)).toBe(
			`  ${line.repeat(11)}95%${line}200k${line}  `,
		);
		expect(calls).toEqual([
			["error", line.repeat(11) + "95%"], ["borderMuted", line],
			["error", "200k"], ["borderMuted", line],
		]);
		calls.length = 0;
		expect(renderContextTrack(theme, 12, 50, 200_000, true)).toBe(`  ${line.repeat(8)}  `);
		expect(calls).toEqual([["border", line.repeat(4)], ["borderMuted", line.repeat(4)]]);
	});

	test("returns spaces when context is null or gap is too narrow", () => {
		expect(renderContextTrack(plainTheme, 20, null, 200_000, true)).toBe(" ".repeat(20));
		expect(renderContextTrack(plainTheme, 8, 50, 200_000, true)).toBe(" ".repeat(8));
	});
});
