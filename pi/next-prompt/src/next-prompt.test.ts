import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, Editor, visibleWidth, type TUI } from "@earendil-works/pi-tui";
import nextPrompt from "./index.ts";
import { decorateEditor } from "./editor.ts";
import { conversationExcerpt, matchingSuffix, parseSuggestion } from "./suggestion.ts";

const tui = { terminal: { rows: 30 }, requestRender() {} } as unknown as TUI;
const theme = { borderColor: (text: string) => text, selectList: {
	selectedPrefix: (s: string) => s, selectedText: (s: string) => s,
	description: (s: string) => s, scrollInfo: (s: string) => s, noMatch: (s: string) => s,
} };
const agentDirs: string[] = [];
afterEach(() => {
	for (const path of agentDirs.splice(0)) rmSync(path, { recursive: true, force: true });
});

const branch = [
	{ type: "message", message: { role: "user", content: "Kun je dit nakijken? token=exampleSecret" } },
	{ type: "message", message: { role: "toolResult", content: "Raw tool result" } },
	{ type: "message", message: { role: "assistant", stopReason: "stop", content: [
		{ type: "text", text: "Wil je dat ik de tests draai?" },
		{ type: "thinking", text: "Hidden thinking" },
		{ type: "toolCall", text: "Hidden tool call" },
	] } },
];

function createEditor() {
	const editor = new Editor(tui, theme, { paddingX: 1 });
	editor.focused = true;
	return editor;
}

describe("context and output", () => {
	test("only bounded, text-only conversation excerpts reach the suggestion model", () => {
		const context = conversationExcerpt(branch)!;
		expect(context).toContain("Kun je dit nakijken? [redacted]");
		expect(context).toContain("Wil je dat ik de tests draai?");
		for (const hidden of ["exampleSecret", "Raw tool result", "Hidden thinking", "Hidden tool call"]) {
			expect(context).not.toContain(hidden);
		}
		const many = Array.from({ length: 20 }, () => ({
			type: "message", message: { role: "user", content: "a".repeat(10_000) },
		}));
		const clipped = JSON.parse(conversationExcerpt([...many, branch[2]])!);
		expect(clipped.length).toBeLessThanOrEqual(6);
		expect(clipped.reduce((n: number, x: { text: string }) => n + x.text.length, 0)).toBe(4_000);
		expect(conversationExcerpt(branch.slice(0, 2))).toBeUndefined();
		for (const stopReason of ["error", "aborted", "toolUse"]) {
			expect(conversationExcerpt([...branch, { type: "message", message: { role: "assistant", stopReason, content: "dropped" } }])).toBeUndefined();
		}
	});

	test("redacts bare and prefixed PEM private-key blocks", () => {
		for (const label of ["PRIVATE KEY", "RSA PRIVATE KEY", "ENCRYPTED PRIVATE KEY"]) {
			const userMessage = { type: "message", message: {
				role: "user",
				content: `Before\n-----BEGIN ${label}-----\nSyntheticKeyMaterial\n-----END ${label}-----\nAfter`,
			} };
			const context = conversationExcerpt([userMessage, branch[2]])!;
			expect(JSON.parse(context)[0].text).toBe("Before\n[redacted]\nAfter");
		}
	});

	test("rejects commands, multiline suggestions, ANSI and obvious secrets", () => {
		for (const bad of ["NONE", "!git status", "/reload", "1. step", "Hi\nthere", "Run \x1b]52;c;abc\x07it", "Use git\u202estatus", "Try token=secret", "Voorstel: nee"]) {
			expect(parseSuggestion(bad)).toBeUndefined();
		}
		expect(parseSuggestion("  Draai ook de tests. \n")).toBe("Draai ook de tests.");
		expect(matchingSuffix("Draai de tests", "draai", 5)).toBe(" de tests");
		expect(matchingSuffix("Draai de tests", "Draai", 4)).toBeUndefined();
	});
});

test("a real Pi editor keeps its cursor and borders; accepting inserts without sending", () => {
	const editor = createEditor();
	const initial = editor.render(40);
	let suggestion: string | undefined = "Draai de tests";
	let sent: string | undefined;
	editor.onSubmit = (text) => { sent = text; };
	decorateEditor(editor, { getSuggestion: () => suggestion, clearSuggestion: () => { suggestion = undefined; }, dim: (s) => s });
	const rendered = editor.render(40);
	expect(rendered[0]).toBe(initial[0]!);
	expect(rendered[2]).toBe(initial[2]!);
	expect(rendered[1]).toContain(CURSOR_MARKER);
	expect(visibleWidth(rendered[1]!)).toBe(40);
	editor.handleInput("draai");
	expect(editor.render(40)[1]).toContain("de tests");
	editor.handleInput("\t");
	expect(editor.getText()).toBe("draai de tests");
	expect(sent).toBeUndefined();
	editor.handleInput("\r");
	expect(sent).toBe("draai de tests");
	editor.setText("");
	suggestion = "Bekijk 界 en 🙂";
	for (const width of [1, 5, 10, 20]) {
		expect(editor.render(width).every((line) => visibleWidth(line) <= width)).toBe(true);
	}
	editor.render(40);
	editor.handleInput("\x1b[C");
	expect(editor.getText()).toBe("Bekijk 界 en 🙂");
});

test("unrelated drafts and autocomplete retain normal key behavior", () => {
	const editor = createEditor();
	let suggestion: string | undefined = "Draai de tests";
	let menuOpen = false;
	editor.isShowingAutocomplete = () => menuOpen;
	decorateEditor(editor, { getSuggestion: () => suggestion, clearSuggestion: () => { suggestion = undefined; }, dim: (s) => s });
	editor.render(40);
	menuOpen = true;
	editor.handleInput("\x1b[C");
	expect(editor.getText()).toBe("");
	menuOpen = false;
	editor.handleInput("Andere vraag");
	expect(editor.render(40)[1]).not.toContain("de tests");
	editor.setText("");
	editor.render(40);
	editor.handleInput("\x1b");
	expect(suggestion).toBeUndefined();
});

test("wraps the existing editor, stays TUI-only and ignores cancelled responses", async () => {
	type Factory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;
	const events = new Map<string, (event: unknown, ctx: unknown) => void>();
	const commands = new Map<string, { handler(args: string, ctx: unknown): Promise<void> }>();
	const reply = { stopReason: "stop", content: [{ type: "text", text: "Draai de tests" }] };
	let resolve: (value: typeof reply) => void = () => {};
	let calls = 0;
	let priorCreates = 0;
	let signal: AbortSignal | undefined;
	let editor = createEditor();
	let factory: Factory = () => { priorCreates++; return createEditor(); };
	const ctx = {
		mode: "print", model: {}, isIdle: () => true,
		sessionManager: { getBranch: () => branch },
		modelRegistry: { complete: (_m: unknown, _req: unknown, options: { signal: AbortSignal }) => {
			calls++;
			signal = options.signal;
			return new Promise<typeof reply>((r) => { resolve = r; });
		} },
		ui: {
			getEditorText: () => editor.getText(), getEditorComponent: () => factory,
			setEditorComponent: (next: Factory) => { factory = next; editor = next(tui, theme, {} as never) as Editor; },
			theme: { fg: (_token: string, value: string) => value }, notify() {},
		},
	};
	const api = { on: events.set.bind(events), registerCommand: commands.set.bind(commands) } as unknown as ExtensionAPI;
	const agentDir = mkdtempSync(join(tmpdir(), "pi-next-prompt-"));
	const otherDir = mkdtempSync(join(tmpdir(), "pi-next-prompt-"));
	agentDirs.push(agentDir, otherDir);
	writeFileSync(join(otherDir, "next-prompt.json"), '{"enabled":"true"}');
	nextPrompt(api, agentDir);
	const settled = (aborted = false) => events.get("agent_settled")!({ aborted }, ctx);
	settled();
	ctx.mode = "tui";
	settled(true);
	expect(calls).toBe(0);
	settled();
	expect(calls).toBe(0);
	await commands.get("next-prompt")!.handler("on", ctx);
	ctx.mode = "print";
	settled();
	expect(calls).toBe(0);
	ctx.mode = "tui";
	settled();
	expect(priorCreates).toBe(1);
	events.get("agent_start")!({}, ctx);
	expect(signal?.aborted).toBe(true);
	resolve(reply);
	await Promise.resolve();
	expect(editor.render(40)[1]).not.toContain("de tests");
	settled();
	resolve(reply);
	await Promise.resolve();
	expect(editor.render(40)[1]).toContain("de tests");
	expect(priorCreates).toBe(1);
	const restart = (dir: string) => {
		events.get("session_shutdown")!({}, ctx);
		editor = createEditor();
		factory = () => createEditor();
		nextPrompt(api, dir);
	};
	restart(otherDir);
	settled();
	expect(calls).toBe(2); // a malformed preference in another profile never opts in
	restart(agentDir);
	settled();
	expect(calls).toBe(3); // opt-in survives an extension restart
	const replyAfterDisable = resolve;
	await commands.get("next-prompt")!.handler("off", ctx);
	expect(signal?.aborted).toBe(true);
	replyAfterDisable(reply);
	await Promise.resolve();
	restart(agentDir);
	settled();
	expect(calls).toBe(3);
	expect(editor.render(40)[1]).not.toContain("de tests");
});
