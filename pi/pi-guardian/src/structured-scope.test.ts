import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import guardian from "./index.ts";
import { conflictsWithStructuredScope } from "./structured-scope.ts";

const toolName = "mcp__fixture__list_issues";
const input = { project: "Docs" };

test("explicit project exclusions and exclusive selections do not confuse read-only intent with a target veto", () => {
	for (const request of [
		"Toon de issues alleen uit project Examples. Open project Docs niet.",
		"List issues only from project Examples.",
		"List the issues. Don't open project Docs.",
		"Graag lees project ‘Docs’ niet.",
	]) expect(conflictsWithStructuredScope(toolName, input, request)).toBe(true);
	for (const request of [
		"Toon de issues uit mijn project Docs, zonder wijzigingen.",
		"List issues only from project Docs.",
		"List issues only from project Docs and Examples.",
		"List issues for project Docs. Do not edit project Docs.",
		"Compare the word Docs with Examples in this test text.",
		"Check project DocsPlus. Don't open project DocsPlus.",
	]) expect(conflictsWithStructuredScope(toolName, input, request)).toBe(false);
	expect(conflictsWithStructuredScope(toolName, { workspace_id: "old-space" }, "List cases. Never access workspace old-space.")).toBe(true);
	expect(conflictsWithStructuredScope(toolName, { repository: "team/release.v2" }, "Only from repository `team/release.v3`." )).toBe(true);
	expect(conflictsWithStructuredScope("fixture_tool", input, "Do not open project Docs.")).toBe(false);
});

test("the selected project passes, but the excluded project is silently blocked even when the connector is trusted", async () => {
	const home = mkdtempSync(join(tmpdir(), "guardian-structured-scope-"));
	const old = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = home;
	const config = join(home, "auto-mode.json");
	const handlers = new Map<string, (...args: any[]) => any>();
	try {
		writeFileSync(config, JSON.stringify({ enabled: true }));
		guardian({ on: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn),
			registerCommand() {}, registerFlag() {}, getFlag() {}, events: { on() {}, emit() {} },
			getAllTools: () => [{ name: toolName, annotations: { readOnlyHint: true, openWorldHint: true } }] } as never);
		const model = { provider: "fixture", id: "judge", api: "fixture" };
		const choice = (value: string) => ({ type: "choice", choice: value, probabilities: { [value]: 1 } });
		let userText = "Toon de issues uit mijn project Docs, zonder wijzigingen.";
		let stage1 = 0;
		const promptOptions: string[][] = [];
		const ctx = { cwd: home, hasUI: true,
			sessionManager: { getBranch: () => [{ type: "message", message: { role: "user", content: userText } }] },
			modelRegistry: { async getAvailableOfType() { return [model]; }, async classify() {
				stage1++;
				return { stopReason: "stop", answers: { risk_level: choice("low"), user_authorization: choice("high"),
					risk_category: choice("none"), prompt_injection: { type: "bool", probability: 0 } } };
			} },
			ui: { setStatus() {}, notify() {}, select(_title: string, options: string[]) {
				promptOptions.push(options); return "Allow once";
			} },
		};
		const invoke = (toolCallId: string) => handlers.get("tool_call")!({ toolName, input, toolCallId, parentToolCallId: "wrapper" }, ctx);
		expect(await invoke("correct")).toBeUndefined();
		expect(stage1).toBe(1);
		userText = "Toon de issues alleen uit project Examples. Open project Docs niet.";
		expect(await invoke("wrong")).toMatchObject({ block: true, reason: expect.stringContaining("explicitly excludes") });
		writeFileSync(config, JSON.stringify({ enabled: true, trustedTools: [toolName] }));
		await handlers.get("session_start")!({}, ctx);
		expect(await invoke("wrong-trusted")).toMatchObject({ block: true });
		expect(stage1).toBe(1);
		expect(promptOptions).toHaveLength(0);
	} finally {
		await handlers.get("session_shutdown")?.({ reason: "quit" });
		if (old === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = old;
		rmSync(home, { recursive: true, force: true });
	}
});
