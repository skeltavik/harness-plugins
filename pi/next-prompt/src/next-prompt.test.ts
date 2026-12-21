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
	expect(sessionExcerpt(path)).toBeUndefined();
	expect(reads).toBe(1);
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

describe("Nederlandstalige vervolggesprekken", () => {
	test.each([
		"De wijziging is klaar. Alle tests slagen.",
		"De wijziging is klaar. Heb je nog vragen?",
		"De FAQ bevat de volgende vraag:\n> Wil je dat ik de tests draai?\nDe FAQ is opgeslagen.",
		"Het voorbeeld staat in README.md:\n```md\nWil je zelf kiezen?\n```",
		"Gebruik de waarde `Wil je dit verwijderen?`",
		"De documentatie staat op https://example.test/zoeken?",
		"## Waarom?\nDe extra index voorkomt een volledige scan.",
	])("slaat een afgerond antwoord zonder echte vervolgvraag over: %s", (reply) => {
		expect(conversationExcerpt(dutchConversation(reply))).toBeUndefined();
	});

	test.each([
		"Ik heb de trage query gevonden. Wil je dat ik ook de index toevoeg?",
		"Komt dat overeen met je verwachtingen?",
		"### Welke aanpak heeft je voorkeur?\n- Een index\n- Een andere query",
		"Kies uit deze twee opties:\n- Alleen een index toevoegen.\n- De query herschrijven.",
		"Laat me weten welke aanpak je voorkeur heeft.\n- Snelste oplossing\n- Grootste winst op termijn",
	])("herkent een open vraag of keuze: %s", (reply) => {
		expect(conversationExcerpt(dutchConversation(reply))).toContain("trage zoekfunctie");
	});

	test("behoudt de vraag en opties vóór een lange uitleg en de nieuwste gebruikersvraag", () => {
		const request = "Verbeter zoeken op artikelnummer. " + "Achtergrond. ".repeat(150) + "Gebruik geen extra afhankelijkheden.";
		const followUp = "Welke aanpak wil je?\n1. Voeg een index toe.\n2. Herschrijf de query.";
		const reply = "Ik zie twee mogelijkheden.\n" + followUp + "\n\n" + "Technische toelichting. ".repeat(100) + "Einde toelichting.";
		const olderTurns = [
			...dutchConversation("Ik heb de stijlen aangepast.", "Pas eerst de kleuren aan."),
			...dutchConversation("Alle componenten zijn gecontroleerd.", "Controleer daarna de formulieren."),
		];
		const excerpt = JSON.parse(conversationExcerpt([...olderTurns, ...dutchConversation(reply, request)])!);
		expect(excerpt.at(-2).text).toContain("Verbeter zoeken op artikelnummer.");
		expect(excerpt.at(-2).text).toContain("Gebruik geen extra afhankelijkheden.");
		expect(excerpt.at(-1).text).toContain(followUp);
		expect(excerpt.at(-1).text).not.toContain("Einde toelichting.");
		const middle = JSON.parse(conversationExcerpt(dutchConversation("Vooraf. ".repeat(300) + "\n" + reply))!);
		expect(middle.at(-1).text).toContain(followUp);
		const late = JSON.parse(conversationExcerpt(dutchConversation("Vooraf. ".repeat(300) + "\n" + followUp))!);
		expect(late.at(-1).text).toContain(followUp);
		const singleLine = "Geschiedenis. ".repeat(100) + "Welke optie wil je? " + "Daarna volgt een toelichting. ".repeat(80);
		const inline = JSON.parse(conversationExcerpt(dutchConversation(singleLine))!);
		expect(inline.at(-1).text).toContain("Welke optie wil je?");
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

test("calls the model only for an unresolved Dutch follow-up in an idle TUI and ignores cancelled responses", async () => {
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
	currentBranch = dutchConversation("De tests zijn gedraaid. Alles is geslaagd.");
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

function predictionFixture(active: TestModel, available: TestModel[], settings: object = { enabled: true }, hostSettings: object = { smallModel: "hosted/small" }, stopReason = "stop") {
	type Factory = NonNullable<ReturnType<ExtensionContext["ui"]["getEditorComponent"]>>;
	const events = new Map<string, (event: unknown, ctx: unknown) => void>();
	const commands = new Map<string, { handler(args: string, ctx: unknown): Promise<void> }>();
	const calls: { model: TestModel; options: TestOptions }[] = [];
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
			streamSimple: (model: TestModel, _context: unknown, options: TestOptions) => {
				calls.push({ model, options });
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
		calls, notices, agentDir,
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

describe("all-replies opt-in", () => {
	test("asks once per eligible reply without requiring an explicit invitation", async () => {
		const fixture = predictionFixture(sessionModel, [sessionModel], { enabled: false });
		await fixture.command("all");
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
		expect(saved).toEqual({ enabled: true, trigger: "all", model: "session" });
		const restarted = predictionFixture(sessionModel, [sessionModel], saved);
		await restarted.run("完了しました。");
		expect(restarted.calls).toHaveLength(1);
		await restarted.command("questions");
		await restarted.run("Het rapport is klaar.");
		expect(restarted.calls).toHaveLength(1);
		expect(restarted.renderVisibleText()).not.toContain("Draai de tests");
	});

	test("legacy and malformed settings never expand the request scope", async () => {
		for (const trigger of [undefined, true, "unknown"]) {
			const fixture = predictionFixture(sessionModel, [sessionModel], { enabled: true, trigger });
			await fixture.run("De controles zijn geslaagd.");
			expect(fixture.calls).toHaveLength(0);
			await fixture.command("status");
			expect(fixture.notices.at(-1)).toContain("trigger: questions");
		}
	});

	test("keeps the result and context without leaking tools, thinking, or credentials", () => {
		const reply = "Uitkomst: token=privateExample " + "x".repeat(3000) + " Fout tijdens migratie.";
		const entries = [...branch.slice(0, 2), { type: "message", message: { role: "assistant", stopReason: "stop",
			content: [{ type: "thinking", text: "Hidden" }, { type: "text", text: reply }] } }];
		const result = sessionExcerpt(indexedPath(() => entries) as Parameters<typeof sessionExcerpt>[0], "all")!;
		expect(result).toBe(conversationExcerpt(entries, "all")!);
		expect(result).toContain("Uitkomst: [redacted]");
		expect(result).toContain("Fout tijdens migratie.");
		expect(result).not.toMatch(/privateExample|Raw tool result|Hidden|exampleSecret/);
		expect(JSON.parse(result).at(-1).text.length).toBe(1000);
		expect(conversationExcerpt(dutchConversation("   "), "all")).toBeUndefined();
		for (const stopReason of ["error", "aborted", "toolUse"]) {
			expect(conversationExcerpt([...entries, { type: "message", message: { role: "assistant", stopReason, content: "partial" } }], "all")).toBeUndefined();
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

	test.each(["openai-responses", "openai-completions"])("explicitly disables reasoning for %s", async (api) => {
		const model = { ...smallModel, api };
		const fixture = predictionFixture(model, [model]);
		await fixture.run();
		expect(fixture.calls).toHaveLength(1);
		const { options } = fixture.calls[0]!;
		expect(options.maxTokens).toBe(140);
		expect(options.reasoning).toBeUndefined();
		expect(options.disableContinuation).toBe(true);
		const payload = { model: "test", temperature: 0 };
		expect(options.onPayload!(payload)).toEqual(api === "openai-responses"
			? { ...payload, reasoning: { effort: "none" } }
			: { ...payload, reasoning_effort: "none" });
		expect(options.onPayload!(null)).toBeNull();
		expect(fixture.renderVisibleText()).toContain("Draai de tests");
	});

	test("does not display truncated predictions", async () => {
		const fixture = predictionFixture(sessionModel, [sessionModel], { enabled: true }, {}, "length");
		await fixture.run();
		expect(fixture.calls).toHaveLength(1);
		expect(fixture.renderVisibleText()).not.toContain("Draai de tests");
	});
});

describe("prediction model privacy and availability", () => {
	test("legacy settings remain session-only even with a hosted smallModel", async () => {
		const fixture = predictionFixture(sessionModel, [sessionModel, smallModel]);
		await fixture.run();
		expect(fixture.calls.map((call) => call.model)).toEqual([sessionModel]);
		await fixture.command("status");
		expect(fixture.notices.at(-1)).toContain("model: local/session");
	});

	test.each(["hosted/small", { provider: "hosted", id: "small" }, { provider: "hosted", modelId: "small" }])("small mode resolves host setting %j", async (selector) => {
		const fixture = predictionFixture(sessionModel, [sessionModel, smallModel], { enabled: true, model: "small" }, { smallModel: selector });
		await fixture.run();
		expect(fixture.calls.map((call) => call.model)).toEqual([smallModel]);
		await fixture.command("status");
		expect(fixture.notices.at(-1)).toContain("model: hosted/small");
	});

	test("small mode falls back only to an available session model", async () => {
		const fixture = predictionFixture(sessionModel, [sessionModel], { enabled: true, model: "small" });
		await fixture.run();
		expect(fixture.calls.map((call) => call.model)).toEqual([sessionModel]);
		const unavailable = predictionFixture(sessionModel, [], { enabled: true, model: "small" });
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
		expect(JSON.parse(readFileSync(join(fixture.agentDir, "next-prompt.json"), "utf8"))).toEqual({ enabled: true, model: "session", trigger: "questions" });
	});
});
