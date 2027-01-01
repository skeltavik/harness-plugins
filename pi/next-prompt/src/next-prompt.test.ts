import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionManager, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, Editor, visibleWidth, type TUI } from "@earendil-works/pi-tui";
import nextPrompt from "./index.ts";
import { decorateEditor } from "./editor.ts";
import { conversationExcerpt, matchingSuffix, parseSuggestion, sessionExcerpt } from "./suggestion.ts";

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

function indexedPath(getBranch: () => Parameters<typeof conversationExcerpt>[0]) {
	const getEntry = (id: string) => {
		const index = Number(id);
		return { ...getBranch()[index]!, id, parentId: index ? String(index - 1) : null };
	};
	return { getEntry, getLeafEntry: () => getEntry(String(getBranch().length - 1)) };
}

test("reads only the active branch suffix and preserves the exact bounded, redacted excerpt", () => {
	const session = SessionManager.inMemory();
	const root = session.appendMessage({ role: "user", content: "Startpunt", timestamp: 0 });
	for (let i = 0; i < 250; i++) session.appendCustomEntry("old", i);
	const fork = session.getLeafId()!;
	session.appendMessage({ role: "user", content: "Abandoned sibling", timestamp: 1 });
	session.branch(fork);
	const user = session.appendMessage({ role: "user", content: "Nieuw verzoek " + "x".repeat(2200) + " token=demoOnly", timestamp: 2 });
	const assistant = (content: string, stopReason: "stop" | "length" | "aborted") => {
		// Message metadata is irrelevant to the selector.
		session.appendMessage({ role: "assistant", content: [{ type: "text", text: content }], stopReason } as Parameters<SessionManager["appendMessage"]>[0]);
	};
	for (let i = 0; i < 4; i++) session.appendMessage({ role: "user", content: "Extra context " + i, timestamp: 3 + i });
	assistant("Wil je dat ik de tests draai?", "length");
	session.appendCustomEntry("not a message");
	let reads = 0;
	const path = {
		getLeafEntry: () => { reads++; return session.getLeafEntry(); },
		getEntry: (id: string) => { reads++; return session.getEntry(id); },
	};
	const excerpt = sessionExcerpt(path);
	expect(excerpt).toBe(conversationExcerpt(session.getBranch()));
	expect(excerpt).toContain("[redacted]");
	expect(excerpt).not.toContain("Abandoned sibling");
	expect(excerpt).not.toContain("demoOnly");
	expect(reads).toBe(7);
	session.branch(user);
	assistant("De tests zijn klaar.", "stop");
	reads = 0;
	expect(sessionExcerpt(path)).toContain("De tests zijn klaar.");
	expect(reads).toBeGreaterThan(1);
	assistant("Wil je dat ik de tests draai?", "aborted");
	expect(sessionExcerpt(path)).toBeUndefined();
	session.branch(root);
	expect(sessionExcerpt(path)).toBeUndefined();
	expect(sessionExcerpt(SessionManager.inMemory())).toBeUndefined();
});

// Pi 1.9 adds focus-cell markers around the cursor glyph. They are terminal metadata, not visible text.
function visibleEditorText(text: string): string {
	return text.replaceAll(CURSOR_MARKER, "").replace(/\x1b_pi:\/?fc\x07/g, "");
}

test("visible text ignores Pi cursor and focus-cell metadata without removing ordinary characters", () => {
	expect(visibleEditorText(CURSOR_MARKER + "\x1b_pi:fc\x07D\x1b_pi:/fc\x07raai de tests")).toBe("Draai de tests");
	expect(visibleEditorText("Different text")).toBe("Different text");
});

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

function dutchConversation(reply: string, request = "Kun je de trage zoekfunctie verbeteren?") {
	return [
		{ type: "message", message: { role: "user", content: request } },
		{ type: "message", message: { role: "assistant", stopReason: "stop", content: reply } },
	];
}

test.each([
	"De wijziging is klaar. Alle tests slagen.",
	"Wil je dat ik ook de index toevoeg?",
	"El informe contiene dos errores.",
	"検索結果に重複があります。",
])("leaves follow-up intent to the model: %s", (reply) => {
	expect(JSON.parse(conversationExcerpt(dutchConversation(reply))!).at(-1).text).toBe(reply);
});

test("keeps both ends of a long request and reply within the excerpt budget", () => {
	const request = "Start request " + "x".repeat(2200) + " end request";
	const reply = "Start reply " + "y".repeat(2200) + " end reply";
	const excerpt = JSON.parse(conversationExcerpt(dutchConversation(reply, request))!);
	expect(excerpt[0].text).toMatch(/^Start request.*end request$/s);
	expect(excerpt[1].text).toMatch(/^Start reply.*end reply$/s);
	expect(excerpt.map((item: { text: string }) => item.text.length)).toEqual([1000, 1000]);
});

test("older messages only consume the remaining excerpt budget, with full redaction before clipping", () => {
	const messages = [
		{ role: "user", content: "Excluded oldest " + "old ".repeat(250_000) },
		{ role: "assistant", content: "Excluded second " + "old ".repeat(250_000) },
		{ role: "user", content: "Older selected " + "z".repeat(2000) + " token=syntheticCredential tail" },
		{ role: "assistant", content: "Middle " + "x".repeat(1200) },
		{ role: "user", content: "Newest request " + "y".repeat(1200) },
		{ role: "assistant", content: "Final reply " + "q".repeat(420) },
	].map(message => ({ type: "message", message: { ...message, stopReason: "stop" } }));
	const excerpt = conversationExcerpt(messages)!;
	const parsed = JSON.parse(excerpt) as { role: string; text: string }[];
	// The latest two and the next two older messages fit; the next older
	// message uses the remaining budget. The oldest message remains excluded.
	expect(parsed.map(({role}) => role)).toEqual(["assistant", "user", "assistant", "user", "assistant"]);
	expect(parsed.map(({text}) => text.length).reduce((a,b) => a+b,0)).toBe(4000);
	expect(parsed[0]!.text).toMatch(/^Excluded second/);
	expect(parsed[1]!.text).toContain("[redacted] tail");
	expect(excerpt).not.toContain("syntheticCredential");
	expect(excerpt).not.toContain("Excluded oldest");
	const linked = indexedPath(() => messages);
	expect(sessionExcerpt(linked)).toBe(excerpt);
	// At exactly 4000, neither unused older message appears at all.
	messages[5]!.message.content += "q".repeat(1200);
	const full = conversationExcerpt(messages)!;
	expect(JSON.parse(full).length).toBe(4);
	expect(full).not.toContain("Excluded second");
	expect(full).not.toContain("syntheticCredential");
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

test("calls the model only for nonempty replies in an idle TUI and ignores cancelled responses", async () => {
	type Factory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;
	const events = new Map<string, (event: unknown, ctx: unknown) => void>();
	const commands = new Map<string, { handler(args: string, ctx: unknown): Promise<void> }>();
	const reply = { stopReason: "stop", content: [{ type: "text", text: "Draai de tests" }] };
	let resolve: (value: typeof reply) => void = () => {};
	let calls = 0;
	let priorCreates = 0;
	let signal: AbortSignal | undefined;
	let sentExcerpt: string | undefined;
	let currentBranch: Parameters<typeof conversationExcerpt>[0] = branch;
	let editor = createEditor();
	let factory: Factory = () => { priorCreates++; return createEditor(); };
	const model = { provider: "local", id: "session", api: "openai-completions", reasoning: false };
	const ctx = {
		mode: "print", model, isIdle: () => true,
		sessionManager: indexedPath(() => currentBranch),
		modelRegistry: { getAvailable: () => [model], streamSimple: (_m: unknown, req: { messages: { content: string }[] }, options: { signal: AbortSignal }) => {
			calls++;
			signal = options.signal;
			sentExcerpt = req.messages[0].content;
			return { result: () => new Promise<typeof reply>((r) => { resolve = r; }) };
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
	currentBranch = dutchConversation("   ");
	settled();
	await Bun.sleep(350);
	expect(calls).toBe(0);
	expect(priorCreates).toBe(0);
	currentBranch = dutchConversation("Wil je dat ik de tests draai?\n" + "Extra toelichting. ".repeat(120), "Kun je de wijziging nakijken?");
	settled();
	expect(priorCreates).toBe(1);
	expect(calls).toBe(0); // give the user time to start typing
	editor.handleInput("Nee");
	editor.setText("");
	await Bun.sleep(350);
	expect(calls).toBe(0); // even if the draft was immediately cleared again
	settled();
	const scheduledBranch = currentBranch;
	// The debounce must use the excerpt captured at settlement, not re-read mutable history.
	currentBranch = dutchConversation("Wil je een andere optie kiezen?", "Ander verzoek");
	await Bun.sleep(350);
	expect(calls).toBe(1);
	expect(sentExcerpt).toContain("Wil je dat ik de tests draai?");
	expect(sentExcerpt).toContain("Kun je de wijziging nakijken?");
	expect(sentExcerpt).not.toContain("Ander verzoek");
	currentBranch = scheduledBranch;
	editor.handleInput("Nee");
	expect(signal?.aborted).toBe(true);
	resolve(reply);
	await Promise.resolve();
	editor.setText("");
	expect(editor.render(40)[1]).not.toContain("de tests");
	settled();
	await Bun.sleep(350);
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
	await Bun.sleep(350);
	expect(calls).toBe(2); // a malformed preference in another profile never opts in
	restart(agentDir);
	settled();
	await Bun.sleep(350);
	expect(calls).toBe(3); // opt-in survives an extension restart
	const replyAfterDisable = resolve;
	await commands.get("next-prompt")!.handler("off", ctx);
	expect(signal?.aborted).toBe(true);
	replyAfterDisable(reply);
	await Promise.resolve();
	expect(editor.render(40)[1]).not.toContain("de tests");
	restart(agentDir);
	settled();
	await Bun.sleep(350);
	expect(calls).toBe(3);
	expect(editor.render(40)[1]).not.toContain("de tests");
});


type TestModel = {
	provider: string; id: string; api: string; reasoning: boolean; maxTokens?: number;
	thinkingLevelMap?: { off?: string | null; minimal?: string | null; low?: string | null };
};
type TestOptions = {
	signal: AbortSignal; maxTokens: number; reasoning?: string; disableContinuation?: boolean;
	onPayload?: (payload: unknown) => unknown;
};
const sessionModel: TestModel = { provider: "local", id: "session", api: "openai-completions", reasoning: false };
const smallModel: TestModel = { provider: "hosted", id: "small", api: "openai-responses", reasoning: true, thinkingLevelMap: { off: "none" } };

function predictionFixture(active: TestModel, available: TestModel[], settings: object = { afterEachReply: true }, hostSettings: object = { smallModel: "hosted/small" }, stopReason = "stop") {
	type Factory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;
	const events = new Map<string, (event: unknown, ctx: unknown) => void>();
	const commands = new Map<string, { handler(args: string, ctx: unknown): Promise<void> }>();
	const calls: { model: TestModel; options: TestOptions; excerpt: string }[] = [];
	const decisions: { model: unknown; state: unknown; signal: AbortSignal }[] = [];
	const classifier = { provider: "judge", id: "decision" };
	const decision = {
		available: [classifier],
		result: async (): Promise<unknown> => ({ stopReason: "stop", answers: { useful: { type: "bool", probability: 0.5 } } }),
	};
	let currentBranch: Parameters<typeof conversationExcerpt>[0] = branch;
	let prediction = "Draai de tests";
	const notices: string[] = [];
	let editor = createEditor();
	let factory: Factory = () => createEditor();
	const ctx = {
		mode: "tui", model: active, isIdle: () => true,
		sessionManager: indexedPath(() => currentBranch),
		modelRegistry: {
			getAvailable: () => available,
			getAvailableOfType: async (type: string, provider: string) => type === "classifier" && provider === classifier.provider ? decision.available : [],
			classify: (model: unknown, context: { state: unknown }, options: { signal: AbortSignal }) => {
				decisions.push({ model, state: context.state, signal: options.signal });
				return decision.result();
			},
			streamSimple: (model: TestModel, context: { messages: { content: string }[] }, options: TestOptions) => {
				calls.push({ model, options, excerpt: context.messages[0].content });
				return { result: async () => ({ stopReason, content: [
					{ type: "thinking", text: "Not a suggestion" },
					{ type: "text", text: prediction },
				] }) };
			},
		},
		ui: {
			getEditorText: () => editor.getText(), getEditorComponent: () => factory,
			setEditorComponent: (next: Factory) => { factory = next; editor = next(tui, theme, {} as never) as Editor; },
			theme: { fg: (_token: string, value: string) => value }, notify: (message: string) => { notices.push(message); },
		},
	};
	const api = { on: events.set.bind(events), registerCommand: commands.set.bind(commands) } as unknown as ExtensionAPI;
	const agentDir = mkdtempSync(join(tmpdir(), "pi-next-prompt-"));
	agentDirs.push(agentDir);
	writeFileSync(join(agentDir, "next-prompt.json"), JSON.stringify(settings));
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify(hostSettings));
	nextPrompt(api, agentDir);
	return {
		calls, notices, agentDir, decisions, decision,
		type: (text: string) => editor.handleInput(text),
		command: (args: string) => commands.get("next-prompt")!.handler(args, ctx),
		run: async (reply?: string, output?: string) => {
			if (reply !== undefined) currentBranch = dutchConversation(reply);
			if (output !== undefined) prediction = output;
			events.get("agent_settled")!({ aborted: false }, ctx);
			await Bun.sleep(350);
		},
		// Assert visible text, not the Pi TUI cursor or focused-character markers.
		renderVisibleText: () => editor.render(40).join("\n")
			.replaceAll(CURSOR_MARKER, "")
			.replaceAll("\u001b_pi:fc\u0007", "")
			.replaceAll("\u001b_pi:/fc\u0007", ""),
	};
}

describe("prediction opt-in", () => {
	test("asks once per eligible reply without requiring an explicit invitation", async () => {
		const fixture = predictionFixture(sessionModel, [sessionModel], { enabled: false });
		await fixture.command("on");
		await fixture.run("La reconstruction a échoué pendant la migration.");
		expect(fixture.calls).toHaveLength(1);
		expect(fixture.renderVisibleText()).toContain("Draai de tests");
		await fixture.run("Er zijn twee mogelijke oorzaken.", "NONE");
		expect(fixture.calls).toHaveLength(2);
		expect(fixture.renderVisibleText()).not.toContain("Draai de tests");
		await fixture.command("status");
		expect(fixture.notices.at(-1)).toContain("last: no clear next step");
		await fixture.command("off");
		await fixture.run("Try again later.");
		expect(fixture.calls).toHaveLength(2);
		await fixture.command("on");
		const saved = JSON.parse(readFileSync(join(fixture.agentDir, "next-prompt.json"), "utf8"));
		expect(saved).toEqual({ afterEachReply: true, model: "session" });
		const restarted = predictionFixture(sessionModel, [sessionModel], saved);
		await restarted.run("完了しました。");
		expect(restarted.calls).toHaveLength(1);
		await restarted.run("Het rapport is klaar.");
		expect(restarted.calls).toHaveLength(2);
	});

	test("preserves explicit all-reply consent but never silently expands older opt-ins", async () => {
		const previous = predictionFixture(sessionModel, [sessionModel], { enabled: true, trigger: "all" });
		await previous.run("Het rapport is klaar.");
		expect(previous.calls).toHaveLength(1);
		await previous.command("off");
		expect(JSON.parse(readFileSync(join(previous.agentDir, "next-prompt.json"), "utf8"))).toEqual({ afterEachReply: false, model: "session" });
		for (const trigger of [undefined, "questions", true, "unknown"]) {
			const fixture = predictionFixture(sessionModel, [sessionModel], { enabled: true, trigger });
			await fixture.command("status");
			expect(fixture.notices.at(-1)).toContain("Next prompt: off");
			await fixture.command("on");
			expect(fixture.notices.at(-1)).toContain("Next prompt: on");
			expect(fixture.notices.at(-1)).not.toContain("trigger:");
		}
	});

	test("keeps the result and context without leaking tools, thinking, or credentials", () => {
		const reply = "Uitkomst: token=privateExample " + "x".repeat(3000) + " Fout tijdens migratie.";
		const entries = [...branch.slice(0, 2), { type: "message", message: { role: "assistant", stopReason: "stop",
			content: [{ type: "thinking", text: "Hidden" }, { type: "text", text: reply }] } }];
		const result = sessionExcerpt(indexedPath(() => entries) as Parameters<typeof sessionExcerpt>[0])!;
		expect(result).toBe(conversationExcerpt(entries)!);
		expect(result).toContain("Uitkomst: [redacted]");
		expect(result).toContain("Fout tijdens migratie.");
		expect(result).not.toMatch(/privateExample|Raw tool result|Hidden|exampleSecret/);
		expect(JSON.parse(result).at(-1).text.length).toBe(1000);
		expect(conversationExcerpt(dutchConversation("   "))).toBeUndefined();
		for (const stopReason of ["error", "aborted", "toolUse"]) {
			expect(conversationExcerpt([...entries, { type: "message", message: { role: "assistant", stopReason, content: "partial" } }])).toBeUndefined();
		}
	});
});

describe("reasoning-aware prediction requests", () => {
	test.each([
		{ name: "mandatory low", model: { ...sessionModel, reasoning: true, maxTokens: 4096, thinkingLevelMap: { off: null, minimal: null, low: "low" } }, effort: "low", budget: 1164 },
		{ name: "mandatory minimal", model: { ...sessionModel, reasoning: true, maxTokens: 4096, thinkingLevelMap: { off: null, minimal: "minimal" } }, effort: "minimal", budget: 1164 },
		{ name: "mandatory model limit", model: { ...sessionModel, reasoning: true, maxTokens: 600, thinkingLevelMap: { off: null } }, effort: "minimal", budget: 600 },
		{ name: "ordinary", model: sessionModel, effort: undefined, budget: 140 },
	])("$name", async ({ model, effort, budget }) => {
		const fixture = predictionFixture(model, [model]);
		await fixture.run();
		expect(fixture.calls).toHaveLength(1);
		const { options } = fixture.calls[0]!;
		expect(options.reasoning).toBe(effort);
		expect(options.maxTokens).toBe(budget);
		expect(options.disableContinuation).toBe(true);
		expect(options.onPayload).toBeUndefined();
		expect(fixture.renderVisibleText()).toContain("Draai de tests");
		expect(fixture.renderVisibleText()).not.toContain("Not a suggestion");
	});

	test.each(["openai-responses", "openai-codex-responses", "openai-completions"])("explicitly disables reasoning for %s", async (api) => {
		const model = { ...smallModel, api };
		const fixture = predictionFixture(model, [model]);
		await fixture.run();
		expect(fixture.calls).toHaveLength(1);
		const { options } = fixture.calls[0]!;
		expect(options.maxTokens).toBe(140);
		expect(options.reasoning).toBeUndefined();
		expect(options.disableContinuation).toBe(true);
		const payload = { model: "test", temperature: 0 };
		expect(options.onPayload!(payload)).toEqual(api !== "openai-completions"
			? { ...payload, reasoning: { effort: "none" } }
			: { ...payload, reasoning_effort: "none" });
		expect(options.onPayload!(null)).toBeNull();
		expect(fixture.renderVisibleText()).toContain("Draai de tests");
	});

	test("does not display truncated predictions", async () => {
		const fixture = predictionFixture(sessionModel, [sessionModel], { afterEachReply: true }, {}, "length");
		await fixture.run();
		expect(fixture.calls).toHaveLength(1);
		expect(fixture.renderVisibleText()).not.toContain("Draai de tests");
	});
});

describe("decision before generation", () => {
	const route = { afterEachReply: true, model: "hosted/small", decisionModel: "judge/decision" };
	const models = [sessionModel, { ...smallModel, provider: "wrong" }, smallModel];

	test("overlaps the decision with the typing delay and reuses only the redacted snapshot", async () => {
		const fixture = predictionFixture(sessionModel, models);
		await fixture.command("model hosted/small decision judge/decision");
		expect(JSON.parse(readFileSync(join(fixture.agentDir, "next-prompt.json"), "utf8"))).toEqual(route);
		const pending = fixture.run();
		await Bun.sleep(10);
		expect(fixture.decisions).toHaveLength(1);
		expect(fixture.decisions[0].state).toEqual({ messages: JSON.parse(conversationExcerpt(branch)!) });
		expect(fixture.calls).toHaveLength(0);
		await pending;
		expect(fixture.calls.map(c => c.model)).toEqual([smallModel]);
		expect(fixture.calls[0].excerpt).toBe(conversationExcerpt(branch)!);
		await fixture.command("status");
		expect(fixture.notices.at(-1)).toContain("decision: judge/decision");
		await fixture.command("model session");
		await fixture.run();
		expect(fixture.decisions).toHaveLength(1);
		expect(fixture.calls.at(-1)?.model).toBe(sessionModel);
	});

	test.each([
		{ stopReason: "stop", answers: { useful: { type: "bool", probability: 0.49 } } },
		{ stopReason: "error", answers: { useful: { type: "bool", probability: 1 } } },
		{ stopReason: "stop", answers: { useful: { type: "bool", probability: 2 } } },
		{ stopReason: "stop", answers: {} },
	])("does not generate on a negative, failed or malformed decision %j", async result => {
		const fixture = predictionFixture(sessionModel, models, route);
		fixture.decision.result = async () => result;
		await fixture.run();
		expect(fixture.decisions).toHaveLength(1);
		expect(fixture.calls).toHaveLength(0);
	});

	test("never reroutes or bypasses unavailable targets", async () => {
		const absent = predictionFixture(sessionModel, [sessionModel], route);
		const wrong = predictionFixture(sessionModel, models, route);
		wrong.decision.available = [{ provider: "judge", id: "wrong" }];
		const invalid = predictionFixture(sessionModel, models, { ...route, decisionModel: "incomplete" });
		await Promise.all([absent, wrong, invalid].map(f => f.run()));
		for (const fixture of [absent, wrong, invalid]) {
			expect(fixture.decisions).toHaveLength(0);
			expect(fixture.calls).toHaveLength(0);
		}
	});

	test("typing aborts a pending decision; a late yes cannot start generation", async () => {
		const fixture = predictionFixture(sessionModel, models, route);
		const pending = Promise.withResolvers<unknown>();
		fixture.decision.result = () => pending.promise;
		await fixture.run();
		expect(fixture.calls).toHaveLength(0);
		fixture.type("x");
		expect(fixture.decisions[0].signal.aborted).toBe(true);
		pending.resolve({ stopReason: "stop", answers: { useful: { type: "bool", probability: 1 } } });
		await Bun.sleep(10);
		expect(fixture.calls).toHaveLength(0);
		await fixture.command("status");
		expect(fixture.notices.at(-1)).toContain("last: cancelled");
	});
});

describe("prediction model privacy and availability", () => {
	test("the default model remains session-only even with a hosted smallModel", async () => {
		const fixture = predictionFixture(sessionModel, [sessionModel, smallModel]);
		await fixture.run();
		expect(fixture.calls.map((call) => call.model)).toEqual([sessionModel]);
		await fixture.command("status");
		expect(fixture.notices.at(-1)).toContain("model: local/session");
	});

	test.each(["hosted/small", { provider: "hosted", id: "small" }, { provider: "hosted", modelId: "small" }])("small mode resolves host setting %j", async (selector) => {
		const fixture = predictionFixture(sessionModel, [sessionModel, smallModel], { afterEachReply: true, model: "small" }, { smallModel: selector });
		await fixture.run();
		expect(fixture.calls.map((call) => call.model)).toEqual([smallModel]);
		await fixture.command("status");
		expect(fixture.notices.at(-1)).toContain("model: hosted/small");
	});

	test("small mode falls back only to an available session model", async () => {
		const fixture = predictionFixture(sessionModel, [sessionModel], { afterEachReply: true, model: "small" });
		await fixture.run();
		expect(fixture.calls.map((call) => call.model)).toEqual([sessionModel]);
		const unavailable = predictionFixture(sessionModel, [], { afterEachReply: true, model: "small" });
		await unavailable.run();
		expect(unavailable.calls).toHaveLength(0);
	});

	test("session mode never uses another model if the session model is unavailable", async () => {
		const fixture = predictionFixture(sessionModel, [smallModel]);
		await fixture.run();
		expect(fixture.calls).toHaveLength(0);
	});

	test("model preference is explicit, persistent and independent of enablement", async () => {
		const fixture = predictionFixture(sessionModel, [sessionModel, smallModel], { enabled: false });
		await fixture.command("model small");
		await fixture.run();
		expect(fixture.calls).toHaveLength(0);
		await fixture.command("on");
		await fixture.run();
		expect(fixture.calls.map((call) => call.model)).toEqual([smallModel]);
		await fixture.command("model session");
		await fixture.run();
		expect(fixture.calls.map((call) => call.model)).toEqual([smallModel, sessionModel]);
		expect(JSON.parse(readFileSync(join(fixture.agentDir, "next-prompt.json"), "utf8"))).toEqual({ afterEachReply: true, model: "session" });
	});
});
