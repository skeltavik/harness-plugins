// Ambient type declarations for host-provided Pi packages during standalone typecheck/test.
// At runtime Pi injects the real @earendil-works/pi-* modules.

declare module "@earendil-works/pi-ai" {
	export interface Usage {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		cost: {
			input?: number;
			output?: number;
			cacheRead?: number;
			cacheWrite?: number;
			total: number;
		};
	}

	export interface AssistantMessage {
		role: "assistant";
		durationMs?: number;
		usage: Usage;
		[key: string]: unknown;
	}
}

declare module "@earendil-works/pi-tui" {
	export interface AutocompleteItem {
		value: string;
		label: string;
		description?: string;
	}

	export interface TUI {
		requestRender(): void;
	}

	export interface EditorTheme {
		borderColor?: (s: string) => string;
		[key: string]: unknown;
	}

	export interface EditorOptions {
		paddingX?: number;
		[key: string]: unknown;
	}

	export class Editor {
		borderColor: (s: string) => string;
		constructor(tui: TUI, theme: EditorTheme, options?: EditorOptions);
		getText(): string;
		setPaddingX(padding: number): void;
	}

	export function truncateToWidth(text: string, maxWidth: number, ellipsis?: string): string;
	export function visibleWidth(text: string): number;
}

declare module "@earendil-works/pi-coding-agent" {
	import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
	import type { AutocompleteItem, Editor, EditorOptions, EditorTheme, TUI } from "@earendil-works/pi-tui";

	export type ThemeColor =
		| "text"
		| "muted"
		| "dim"
		| "border"
		| "borderMuted"
		| "bashMode"
		| "success"
		| "warning"
		| "error"
		| "thinkingLow"
		| "thinkingMedium"
		| (string & {});

	export interface Theme {
		fg(color: ThemeColor, text: string): string;
	}

	export interface KeybindingsManager {
		[key: string]: unknown;
	}

	export type CustomEditorOptions = EditorOptions & {
		embedWorkingStatus?: boolean;
	};

	export class CustomEditor extends Editor {
		readonly embedWorkingStatus: boolean;
		constructor(
			tui: TUI,
			theme: EditorTheme,
			keybindings: KeybindingsManager,
			options?: CustomEditorOptions,
		);
	}

	export interface ReadonlyFooterDataProvider {
		getGitBranch(): string | null;
		getExtensionStatuses(): ReadonlyMap<string, string>;
		onBranchChange(callback: () => void): () => void;
	}

	export interface FooterComponent {
		dispose?(): void;
		invalidate?(): void;
		render(width: number): string[];
	}

	export type SessionEntry =
		| { type: "message"; message: AssistantMessage | { role: string; [key: string]: unknown } }
		| { type: "usage"; usage: Usage }
		| { type: string; [key: string]: unknown };

	export interface ExtensionContext {
		hasUI: boolean;
		model?: {
			id: string;
			provider?: string;
			reasoning?: boolean;
			contextWindow?: number;
		};
		getContextUsage(): { percent: number | null; contextWindow?: number } | undefined;
		modelRegistry: {
			getProvider(provider: string): { baseUrl?: string } | undefined;
			getProviderAuth(provider: string): Promise<{
				auth: { apiKey?: string; baseUrl?: string; headers?: Record<string, string | null> };
			} | undefined>;
		};
		sessionManager: {
			getCwd(): string;
			getSessionId(): string;
			getLeafId(): string | null;
			getSessionName(): string | undefined;
			getEntries(): SessionEntry[];
			getEntryCount?(): number;
		};
		ui: {
			theme: Theme;
			notify(message: string, level?: "info" | "warning" | "error"): void;
			setTitle(title: string): void;
			setEditorComponent(
				factory:
					| ((
							tui: TUI,
							editorTheme: EditorTheme,
							keybindings: KeybindingsManager,
					  ) => CustomEditor)
					| undefined,
			): void;
			setFooter(
				factory:
					| ((
							tui: TUI,
							theme: Theme,
							footerData: ReadonlyFooterDataProvider,
					  ) => FooterComponent)
					| undefined,
			): void;
		};
	}

	export type ExtensionCommandContext = ExtensionContext;

	export interface AssistantMessageStreamEvent {
		type: string;
		delta?: string;
		partial?: {
			usage?: {
				output?: number;
			};
		};
	}

	export interface ExtensionAPI {
		events: {
			emit(name: string, payload: unknown): void;
			on(name: string, handler: (data: unknown) => void): (() => void) | void;
		};
		getAllTools(): Array<{ name: string }>;
		getThinkingLevel(): string;
		on(event: "session_start", handler: (event: unknown, ctx: ExtensionContext) => Promise<void> | void): void;
		on(event: "session_shutdown", handler: (event: unknown, ctx: ExtensionContext) => Promise<void> | void): void;
		on(event: "agent_start", handler: (event: unknown, ctx: ExtensionContext) => Promise<void> | void): void;
		on(event: "agent_settled", handler: (event: unknown, ctx: ExtensionContext) => Promise<void> | void): void;
		on(
			event: "message_start",
			handler: (event: { message: { role: string; timestamp?: number } }, ctx: ExtensionContext) => Promise<void> | void,
		): void;
		on(
			event: "message_update",
			handler: (
				event: {
					message: { role: string };
					assistantMessageEvent: AssistantMessageStreamEvent;
				},
				ctx: ExtensionContext,
			) => Promise<void> | void,
		): void;
		on(
			event: "message_end",
			handler: (
				event: { message: AssistantMessage | { role: string } },
				ctx: ExtensionContext,
			) => Promise<void> | void,
		): void;
		on(event: "tool_execution_end", handler: (event: unknown, ctx: ExtensionContext) => Promise<void> | void): void;
		on(event: "model_select", handler: (event: unknown, ctx: ExtensionContext) => Promise<void> | void): void;
		on(event: "thinking_level_select", handler: (event: unknown, ctx: ExtensionContext) => Promise<void> | void): void;
		on(event: "session_info_changed", handler: (event: unknown, ctx: ExtensionContext) => Promise<void> | void): void;
		registerCommand(
			name: string,
			options: {
				description?: string;
				getArgumentCompletions?: (
					argumentPrefix: string,
				) => AutocompleteItem[] | null | Promise<AutocompleteItem[] | null>;
				handler: (args: string, ctx: ExtensionCommandContext) => Promise<void>;
			},
		): void;
	}
}
