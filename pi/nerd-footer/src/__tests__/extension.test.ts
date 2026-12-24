import { describe, expect, mock, onTestFinished, spyOn, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitStatusProvider } from "../providers/git.ts";
import { loadSettings } from "../settings.ts";
import { SYMBOLS } from "../symbols.ts";

mock.module("@earendil-works/pi-tui", () => ({
	visibleWidth: (text: string) => text.length,
	truncateToWidth: (text: string, maxWidth: number, ellipsis = "…") => {
		if (text.length <= maxWidth) return text;
		return text.slice(0, Math.max(0, maxWidth - ellipsis.length)) + ellipsis;
	},
}));

mock.module("@earendil-works/pi-coding-agent", () => ({
	CustomEditor: class MockCustomEditor {
		borderColor = (s: string) => s;
		paddingX = 0;
		text = "";
		constructor(_tui: unknown, _theme: unknown, _kb: unknown, opts?: { paddingX?: number }) {
			this.paddingX = opts?.paddingX ?? 0;
		}
		getText() {
			return this.text;
		}
		setPaddingX(p: number) {
			this.paddingX = p;
		}
	},
}));

const { default: nerdFooterExtension } = await import("../index.ts");

function createHarness() {
	const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
	const dir = mkdtempSync(join(tmpdir(), "pi-nerd-footer-ext-"));
	process.env.PI_CODING_AGENT_DIR = dir;

	const handlers = new Map<string, Array<(event: unknown, ctx: unknown) => unknown>>();
	const busListeners = new Map<string, Array<(data: unknown) => void>>();
	const emitted: Array<{ name: string; payload: unknown }> = [];
	const commands = new Map<string, { handler: (args: string, ctx: unknown) => Promise<void> }>();

	let editorFactory: unknown = null;
	let footerFactory: unknown = null;
	let lastTitle = "";
	const notices: string[] = [];

	const pi = {
		events: {
			emit(name: string, payload: unknown) {
				emitted.push({ name, payload });
			},
			on(name: string, handler: (data: unknown) => void) {
				const list = busListeners.get(name) ?? [];
				list.push(handler);
				busListeners.set(name, list);
			},
		},
		getAllTools: () => [{ name: "bash" }, { name: "mcp__github__list_issues" }],
		getThinkingLevel: () => "high",
		on(event: string, handler: (event: unknown, ctx: unknown) => unknown) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
		},
		registerCommand(name: string, opts: { handler: (args: string, ctx: unknown) => Promise<void> }) {
			commands.set(name, opts);
		},
	};

	const ctx = {
		hasUI: true,
		modelRegistry: { getProvider: () => undefined, getProviderAuth: async () => undefined },
		model: {
			id: "claude-sonnet-4-5",
			provider: "anthropic",
			reasoning: true,
			contextWindow: 200_000,
		},
		getContextUsage: () => ({ percent: 22, contextWindow: 200_000 }),
		sessionManager: {
			getCwd: () => dir,
			getSessionId: () => "sess-1",
			getLeafId: () => "leaf-1",
			getSessionName: () => "test-session",
			getEntries: () => [
				{
					type: "message",
					message: {
						role: "assistant",
						usage: {
							input: 1000,
							output: 500,
							cacheRead: 3000,
							cacheWrite: 0,
							cost: { total: 0.01 },
						},
					},
				},
			],
		},
		ui: {
			theme: { fg: (_color: string, text: string) => text },
			notify: (msg: string) => notices.push(msg),
			setTitle: (title: string) => {
				lastTitle = title;
			},
			setEditorComponent: (factory: unknown) => {
				editorFactory = factory;
			},
			setFooter: (factory: unknown) => {
				footerFactory = factory;
			},
		},
	};

	async function fire(event: string, payload: unknown = {}) {
		for (const h of handlers.get(event) ?? []) {
			await h(payload, ctx);
		}
	}

	let closing: Promise<void> | undefined;
	const shutdown = () => (closing ??= fire("session_shutdown"));
	onTestFinished(async () => {
		// Keep the isolated profile active through shutdown, even after a failed assertion.
		try {
			await shutdown();
		} finally {
			if (originalAgentDir === undefined) {
				delete process.env.PI_CODING_AGENT_DIR;
			} else {
				process.env.PI_CODING_AGENT_DIR = originalAgentDir;
			}
			await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
		}
	});

	nerdFooterExtension(pi as never);

	return {
		ctx,
		commands,
		emitted,
		notices,
		getEditorFactory: () => editorFactory,
		getFooterFactory: () => footerFactory,
		getLastTitle: () => lastTitle,
		publish(name: string, payload: unknown) {
			for (const listener of busListeners.get(name) ?? []) listener(payload);
		},
		fire,
		shutdown,
	};
}

describe("nerdFooterExtension lifecycle & /footer commands", () => {
	test("registers layout, renders footer, handles module toggles, and restores default cleanly", async () => {
		const h = createHarness();
		await h.fire("session_start");

		expect(typeof h.getEditorFactory()).toBe("function");
		expect(typeof h.getFooterFactory()).toBe("function");
		expect(h.getLastTitle()).toContain("test-session");

		const footerFactory = h.getFooterFactory() as (
			tui: { requestRender(): void },
			theme: { fg(c: string, t: string): string },
			data: {
				getGitBranch(): string | null;
				getExtensionStatuses(): ReadonlyMap<string, string>;
				onBranchChange(cb: () => void): () => void;
			},
		) => { render(w: number): string[]; dispose(): void };

		const statuses = new Map<string, string>();
		const footer = footerFactory(
			{ requestRender() {} },
			{ fg: (_c, t) => t },
			{
				getGitBranch: () => "main",
				getExtensionStatuses: () => statuses,
				onBranchChange: () => () => {},
			},
		);

		const rendered = footer.render(140);
		expect(rendered).toHaveLength(1);
		expect(rendered[0]).toContain("claude-sonnet-4-5");
		expect(rendered[0]).toContain("main");
		expect(rendered[0]).toContain("22%");

		const discoveredModel = "newly-discovered-codex-model";
		h.ctx.model.provider = "openai-codex";
		h.ctx.model.id = discoveredModel;
		statuses.set("daybreak", "Daybreak Blue · confirmed");
		const daybreak = footer.render(140);
		expect(daybreak).toHaveLength(1);
		expect(daybreak[0]).toContain(`${SYMBOLS.openai}  Daybreak Blue`);
		expect(daybreak[0]).not.toContain(discoveredModel);
		statuses.delete("daybreak");
		h.ctx.model.provider = "anthropic";
		h.ctx.model.id = "claude-sonnet-4-5";

		const footerCmd = h.commands.get("footer");
		expect(footerCmd).toBeDefined();

		const activeGoal = "Pursuing goal (2K / 50K)";
		statuses.set("pi-goal", activeGoal);
		expect(footer.render(140)).toHaveLength(1);
		expect(footer.render(140)[0]).toContain(`${SYMBOLS.goal}  ${activeGoal}`);
		for (const status of ["Goal paused (/goal resume)", "Goal unmet (50K / 50K)", "Goal achieved (39s)"]) {
			statuses.set("pi-goal", status);
			expect(footer.render(140)[0]).toContain(status);
		}
		await footerCmd!.handler("disable goal", h.ctx);
		expect(footer.render(140)).toHaveLength(1);
		expect(footer.render(140)[0]).not.toContain(SYMBOLS.goal);
		await footerCmd!.handler("enable goal", h.ctx);
		expect(footer.render(140)[0]).toContain("Goal achieved (39s)");
		statuses.set("pi-goal", ""); // pi-goal clears its status with an empty string
		expect(footer.render(140)).toHaveLength(1);
		expect(footer.render(140)[0]).not.toContain(SYMBOLS.goal);

		statuses.set("auto-mode", "Guardian: balanced");
		expect(footer.render(180)[1]).toContain("Guardian: balanced");
		h.publish("auto-mode:state", {
			enabled: true,
			profile: "balanced",
			hardBlockDeny: true,
			stats: { asked: 0, blocked: 0 },
		});
		const guardian = footer.render(180);
		expect(guardian).toHaveLength(1);
		expect(guardian[0]).toContain("balanced!");
		statuses.set("another-extension", "Other status");
		expect(footer.render(180)[1]).toBe(" Other status");
		await footerCmd!.handler("disable autoMode", h.ctx);
		expect(footer.render(180)[0]).not.toContain("balanced");
		expect(footer.render(180)[1]).toContain("Guardian: balanced");

		statuses.set("daybreak", "Daybreak Blue · ready");
		await footerCmd!.handler("disable model", h.ctx);
		const noModel = footer.render(180);
		expect(noModel[0]).not.toContain("Daybreak");
		expect(noModel[1]).toContain("Daybreak Blue · ready");
		statuses.delete("daybreak");

		// Disabling only the editor module restores Pi's default editor while keeping the custom footer
		await footerCmd!.handler("disable editor", h.ctx);
		expect(h.getEditorFactory()).toBeUndefined();
		expect(typeof h.getFooterFactory()).toBe("function");

		// Switching to default clears both editor and footer
		await footerCmd!.handler("default", h.ctx);
		expect(h.getEditorFactory()).toBeUndefined();
		expect(h.getFooterFactory()).toBeUndefined();

		// Reset restores clean style + editor + footer
		await footerCmd!.handler("reset", h.ctx);
		expect(typeof h.getEditorFactory()).toBe("function");
		expect(typeof h.getFooterFactory()).toBe("function");

		footer.dispose();
	});

	test("shutdown flushes rapid changes in command order before removing the profile", async () => {
		// A real Git process could give unawaited writes time to finish.
		using git = spyOn(GitStatusProvider.prototype, "start").mockImplementation(() => {});
		const h = createHarness();
		await h.fire("session_start");
		const footer = h.commands.get("footer")!;
		await footer.handler("default", h.ctx);
		await footer.handler("disable goal", h.ctx);
		await footer.handler("disable editor", h.ctx);
		await h.shutdown();

		const saved = loadSettings();
		expect(saved.style).toBe("default");
		expect(saved.modules.goal).toBe(false);
		expect(saved.modules.editor).toBe(false);
	});
});
