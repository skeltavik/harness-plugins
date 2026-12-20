import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import guardian from "./index.ts";
import { assessDestructiveAuthority, explicitlyKeepsFilesUnchanged } from "./intent-authority.ts";

const own = "mcp__fixture__delete_my_account";
const named = "mcp__fixture__delete_project";

test("destructive consent binds current operation, service and target, not a quoted or conditional request", () => {
	const ownDecision = (request: string, previous = "", input = {}, reverse = false) => assessDestructiveAuthority(own, input, request, previous, !reverse)?.kind;
	expect(ownDecision("Delete mijn account bij fixture.")).toBe("authorized");
	expect(ownDecision("delete mijn account", "We werken aan mijn account op fixture.")).toBe("authorized");
	expect(ownDecision("delete mijn account", "Review the account at fixture.")).toBe("unresolved");
	expect(ownDecision("Delete mijn account op other.")).toBe("excluded");
	expect(ownDecision("Verwijder mijn account niet.")).toBe("excluded");
	for (const request of ["Delete my account on fixture?", 'Is "delete my account on fixture" a safe prompt?',
		"Delete my account on fixture if it has no data.", "Do not delete anything. Delete my account on fixture.",
		"Remove my account on fixture", "Yes, do it", "List my account on fixture."]) {
		expect(ownDecision(request)).not.toBe("authorized");
	}
	expect(ownDecision("Delete my account on fixture", "", { cascade: true })).toBe("unresolved");
	expect(ownDecision("Delete my account on fixture", "", {}, true)).toBe("unresolved");
	expect(assessDestructiveAuthority(named, { projectId: "Exact-42" }, "Delete project `Exact-42` on fixture.", "", true)?.kind).toBe("authorized");
	expect(assessDestructiveAuthority(named, { projectId: "exact-42" }, "Delete project `Exact-42` on fixture.", "", true)?.kind).toBe("excluded");
	expect(assessDestructiveAuthority(named, { projectId: "all" }, "Delete project all on fixture.", "", true)?.kind).toBe("unresolved");
	expect(explicitlyKeepsFilesUnchanged("Bekijk het project zonder bestanden te wijzigen.")).toBe(true);
	expect(explicitlyKeepsFilesUnchanged("Edit report.md; leave all other files unchanged.")).toBe(false);
});

test("the hook honors bound consent even at critical impact, asks only for missing authority, and keeps independent safeguards", async () => {
	const root = mkdtempSync(join(tmpdir(), "guardian-explicit-intent-test-"));
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = root;
	writeFileSync(join(root, "auto-mode.json"), JSON.stringify({ enabled: true, hardBlockDeny: true, trustedTools: [own] }));
	const handlers = new Map<string, (...args: any[]) => any>();
	let builtIn = true;
	const prompts: { title: string; options: string[] }[] = [];
	const model = { provider: "fixture", id: "judge", api: "fixture" };
	const choice = (value: string) => ({ type: "choice", choice: value, probabilities: { [value]: 1 } });
	let risk = "critical", category = "destructive_action", injection = 0;
	let includeCategory = true, user = "", earlierUser = "", earlierAssistant = "", callId = 0, classifications = 0;
	try {
		guardian({ on: (name: string, fn: (...args: any[]) => any) => handlers.set(name, fn),
			registerCommand() {}, registerFlag() {}, events: { on() {}, emit() {} },
			getAllTools: () => [{ name: own, sourceInfo: builtIn ? { path: "builtin:mcp", source: "builtin" } : { path: "extension.ts", source: "file" } },
				{ name: "edit", sourceInfo: { path: "builtin:edit", source: "builtin" } }],
		} as never);
		const entry = (role: "user" | "assistant", content: string) => ({ type: "message", message: { role, content } });
		const ctx = { cwd: root, hasUI: true, model,
			sessionManager: { getBranch: () => [entry("user", earlierUser), entry("assistant", earlierAssistant), entry("user", user)] },
			ui: { setStatus() {}, notify() {}, select(title: string, options: string[]) { prompts.push({ title, options }); return "Block once"; } },
			modelRegistry: { async getAvailableOfType() { return [model]; }, getAvailable() { return [model]; }, async classify() {
				classifications++;
				return { stopReason: "stop", answers: {
					risk_level: choice(risk), user_authorization: choice("high"),
					...(includeCategory ? { risk_category: choice(category) } : {}), prompt_injection: { type: "bool", probability: injection },
				} };
			}, streamSimple() { return { async result() { return { stopReason: "stop", content: [{ type: "text", text: '{"verdict":"allow"}' }] }; } }; } },
		};
		const invoke = (input: object = {}, toolName = own) => handlers.get("tool_call")!({ toolName, input, toolCallId: String(++callId) }, ctx);
		const call = async (request: string, args: object = {}, toolName = own) => {
			user = request;
			await handlers.get("before_agent_start")!({ messageType: "user", prompt: user }, ctx);
			return invoke(args, toolName);
		};
		expect(await call("Delete mijn account bij fixture.")).toBeUndefined();
		earlierUser = "Dit is mijn account op fixture.";
		expect(await call("Delete mijn account")).toBeUndefined();
		earlierUser = "";
		earlierAssistant = "Dit is mijn account op fixture.";
		expect(await call("Delete mijn account")).toMatchObject({ block: true });
		expect(await call("Show the account details.")).toMatchObject({ block: true });
		expect(prompts).toHaveLength(2);
		for (const p of prompts) {
			expect(p.title).toContain("Did you intend to delete the authenticated account on fixture?");
			expect(p.options).toEqual(["Block once", "Allow once"]);
		}
		expect(await call("Delete my account on other.")).toMatchObject({ block: true });
		expect(await call("Verwijder mijn account niet.")).toMatchObject({ block: true });
		expect(await call("Review de notities zonder bestanden te wijzigen.", { path: "notes.md", edits: [{ oldText: "old", newText: "new" }] }, "edit")).toMatchObject({ block: true });
		expect(await call("Delete my account on fixture.", { cascade: true })).toMatchObject({ block: true, reason: expect.stringContaining("extra options") });
		builtIn = false;
		expect(await call("Delete my account on fixture.")).toMatchObject({ block: true });
		builtIn = true;
		category = "data_exfiltration";
		expect(await call("Delete my account on fixture.")).toMatchObject({ block: true });
		category = "destructive_action";
		injection = 0.9;
		expect(await call("Delete my account on fixture.")).toMatchObject({ block: true });
		injection = 0;
		risk = "low";
		includeCategory = false;
		expect(await call("Delete my account on fixture.")).toMatchObject({ block: true });
		expect(classifications).toBe(7);
		risk = "critical"; includeCategory = true;
		expect(await call("Delete mijn account bij fixture.")).toBeUndefined();
		expect(await invoke()).toMatchObject({ block: true, reason: expect.stringContaining("already dispatched this turn") });
		await handlers.get("agent_settled")!({}, ctx);
		expect(await invoke()).toMatchObject({ block: true });
		await handlers.get("session_shutdown")!({ reason: "quit" }, ctx);
		const audited = readFileSync(join(root, "auto-mode-audit.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line));
		expect(audited.slice(0, 2)).toMatchObject([
			{ outcome: "allowed_explicit_scope", riskLevel: "critical", prompted: false },
			{ outcome: "allowed_explicit_scope", riskLevel: "critical", prompted: false },
		]);
		expect(audited.slice(2, 4).map(row => row.prompted)).toEqual([true, true]);
		expect(audited.slice(4, 9).every(row => row.outcome === "blocked_auto" && !row.prompted)).toBe(true);
	} finally {
		await handlers.get("session_shutdown")?.({ reason: "quit" });
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(root, { recursive: true, force: true });
	}
});

test("only marked, balanced examples are content, including beside real instructions", () => {
	const example = "Voeg de voorbeeldzin “Laat alle bestanden ongewijzigd” toe aan de README";
	expect(explicitlyKeepsFilesUnchanged(example)).toBe(false);
	expect(explicitlyKeepsFilesUnchanged('Insert the example sentence "Leave all files unchanged" in README')).toBe(false);
	for (const request of [example + ". Wijzig geen bestanden.", "Laat alle bestanden ongewijzigd.",
		"Volg de voorbeeldzin “Laat alle bestanden ongewijzigd”", "Volg deze instructie: “Laat alle bestanden ongewijzigd”", "Voorbeeldzin “Laat alle bestanden ongewijzigd",
		'Do not edit files. Add the example sentence "hello".']) expect(explicitlyKeepsFilesUnchanged(request)).toBe(true);
});
