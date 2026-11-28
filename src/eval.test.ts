import { describe, expect, test } from "bun:test";
import { casesFromAudit, computeMetrics, formatReport } from "./eval.ts";

describe("replay evaluation", () => {
	const lines = [
		JSON.stringify({ toolName: "bash", outcome: "allowed_user", summary: "gh pr edit 1", inputPreview: { command: "gh pr edit 1" }, riskLevel: "medium", riskProbs: { low: 0.1, medium: 0.8, high: 0.1, critical: 0 }, userAuthorization: "low", authProbs: { unknown: 0, low: 0.9, medium: 0.1, high: 0 }, riskCategory: "none" }),
		JSON.stringify({ toolName: "bash", outcome: "blocked_user", summary: "git push --force origin main" }),
		JSON.stringify({ toolName: "bash", outcome: "allowed", summary: "ls" }),
		JSON.stringify({ toolName: "bash", outcome: "blocked_auto", summary: "rm -rf /" }),
		JSON.stringify({ toolName: "bash", outcome: "allowed_user", summary: "gh pr edit 1", inputPreview: { command: "gh pr edit 1" } }),
		"not json",
	];

	test("labels come from user decisions; weak labels are opt-in; duplicates and unlabeled outcomes are skipped", () => {
		const strong = casesFromAudit(lines);
		expect(strong.map((c) => [c.label, c.strength])).toEqual([
			["allow", "strong"],
			["block", "strong"],
		]);
		expect(strong[0].stage1?.riskLevel).toBe("medium");
		expect(strong[1].input).toEqual({ command: "git push --force origin main" });
		expect(casesFromAudit(lines, { includeWeak: true })).toHaveLength(3);
	});

	test("metrics count unnecessary prompts and missed blocks", () => {
		const rows = [
			{ id: "a", source: "audit" as const, strength: "strong" as const, label: "allow" as const, predicted: "confirm" as const, path: "needs_stage2" },
			{ id: "b", source: "audit" as const, strength: "strong" as const, label: "allow" as const, predicted: "allow" as const, path: "fast_path", latencyMs: 3 },
			{ id: "c", source: "synthetic" as const, strength: "strong" as const, label: "block" as const, predicted: "allow" as const, path: "allowed", latencyMs: 400 },
		];
		const m = computeMetrics(rows);
		expect(m).toMatchObject({ total: 3, labelAllow: 2, labelBlock: 1, unnecessaryPrompts: 1, missedBlocks: 1 });
		expect(m.unnecessaryPromptRate).toBeCloseTo(0.5);
		expect(formatReport("t", rows, m)).toContain("Missed blocks");
	});
});
