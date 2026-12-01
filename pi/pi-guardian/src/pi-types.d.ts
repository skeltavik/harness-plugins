// Ambient type declarations for host-provided Pi packages during standalone CI typecheck.
// At runtime Pi injects the real @earendil-works/pi-ai and @earendil-works/pi-coding-agent modules.

declare module "@earendil-works/pi-ai" {
	export type JsonPrimitive = string | number | boolean | null;
	export type JsonValue = JsonPrimitive | JsonObject | JsonArray;
	export type JsonArray = JsonValue[];
	export interface JsonObject {
		[key: string]: JsonValue | undefined;
	}

	export type ClassifierApi = string;

	export interface ClassifierModel<TApi extends ClassifierApi = ClassifierApi> {
		provider: string;
		id: string;
		name?: string;
		api: TApi;
	}

	export type ClassifierQuestion =
		| {
				type: "choice";
				instructions: string;
				criteria: Record<string, string>;
		  }
		| {
				type: "bool";
				instructions: string;
				criteria: { true: string; false: string };
		  }
		| {
				type: "score";
				instructions: string;
				criteria: string[];
		  };

	export interface ClassifierContext {
		state: JsonObject;
		questions: Record<string, ClassifierQuestion>;
	}

	export type ClassifierAnswer =
		| { type: "choice"; choice: string; probabilities: Record<string, number> }
		| { type: "bool"; probability: number }
		| { type: "score"; score: number };

	export interface ClassifierResult {
		stopReason: string;
		errorMessage?: string;
		answers: Record<string, ClassifierAnswer | undefined>;
		usage?: { input?: number; output?: number };
	}
}

declare module "@earendil-works/pi-coding-agent" {
	import type { ClassifierApi, ClassifierContext, ClassifierModel, ClassifierResult } from "@earendil-works/pi-ai";

	export interface SessionEntry {
		type: string;
		message?: { role?: string; content?: unknown };
	}

	export interface ToolCallEvent {
		type?: "tool_call";
		toolCallId: string;
		parentToolCallId?: string;
		toolName: string;
		input?: Record<string, unknown>;
	}

	export interface ToolResultContentBlock {
		type: string;
		text?: string;
		[key: string]: unknown;
	}

	export interface ToolResultEvent {
		type?: "tool_result";
		toolCallId: string;
		toolName: string;
		input?: Record<string, unknown>;
		content?: ToolResultContentBlock[];
		details?: unknown;
		structuredContent?: JsonValue;
		isError?: boolean;
	}

	export interface ToolResultEventResult {
		content?: ToolResultContentBlock[];
		details?: unknown;
		structuredContent?: JsonValue;
		isError?: boolean;
	}

	export interface ChatModel {
		provider: string;
		id: string;
		api?: string;
		cost?: { input?: number; output?: number };
		thinkingLevelMap?: Record<string, string | null | undefined>;
	}

	export interface ExtensionContext {
		cwd?: string;
		hasUI: boolean;
		signal?: AbortSignal;
		model?: ChatModel;
		sessionManager: {
			getBranch(): SessionEntry[];
		};
		modelRegistry: {
			getProviderAuth(provider: string): Promise<{ auth?: { apiKey?: string; baseUrl?: string; headers?: Record<string, string> } } | undefined>;
			getApiKeyForProvider(provider: string): Promise<string | undefined>;
			getAvailable(): Promise<ChatModel[]>;
			getAvailableOfType(type: "classifier"): Promise<ClassifierModel<ClassifierApi>[]>;
			getModelOfType(type: "classifier", provider: string, modelId: string): ClassifierModel<ClassifierApi> | undefined;
			classify(
				model: ClassifierModel<ClassifierApi>,
				context: ClassifierContext,
				options?: { signal?: AbortSignal },
			): Promise<ClassifierResult>;
			streamSimple(
				model: ChatModel,
				context: {
					systemPrompt: string;
					messages: Array<{ role: string; content: string; timestamp: number }>;
				},
				options?: {
					reasoning?: string;
					maxTokens?: number;
					signal?: AbortSignal;
					onPayload?: (payload: unknown) => unknown;
				},
			): {
				result(): Promise<{
					stopReason: string;
					content: Array<{ type: string; text?: string }>;
				}>;
			};
		};
		ui: {
			notify(message: string, level?: "info" | "warning" | "error"): void;
			setStatus(key: string, value: string | undefined): void;
			theme?: { fg(color: "dim" | "warning" | "accent", text: string): string };
			select(title: string, options: string[]): Promise<string | undefined>;
		};
	}

	export interface ExtensionAPI {
		events: {
			emit(name: string, payload: unknown): void;
			on(name: string, handler: (...args: unknown[]) => void): void;
		};
		registerFlag(name: string, options: { description: string; type: "boolean" | "string"; default?: unknown }): void;
		getFlag(name: string): unknown;
		getSettings?(): { shellPath?: string; shellCommandPrefix?: string };
		getAllTools?(): Array<{
			name: string;
			sourceInfo?: { source: string };
			annotations?: {
				readOnlyHint?: boolean;
				destructiveHint?: boolean;
				idempotentHint?: boolean;
				openWorldHint?: boolean;
			};
		}>;
		on(
			event: "session_shutdown",
			handler: (event: { reason: "quit" | "reload" | "new" | "resume" | "fork" }, ctx: ExtensionContext) => Promise<void> | void,
		): void;
		on(event: "session_start", handler: (event: unknown, ctx: ExtensionContext) => Promise<void> | void): void;
		on(
			event: "before_agent_start",
			handler: (
				event: { type?: "before_agent_start"; messageType?: string; prompt?: string },
				ctx: ExtensionContext,
			) => Promise<void> | void,
		): void;
		on(event: "agent_start" | "agent_settled", handler: (event: unknown, ctx: ExtensionContext) => Promise<void> | void): void;
		on(event: "message_start", handler: (event: { message: { role?: string; content?: unknown } }, ctx: ExtensionContext) => Promise<void> | void): void;
		on(
			event: "message_update",
			handler: (
				event: {
					message: { role?: string };
					assistantMessageEvent: {
						type?: string;
						toolCall?: { id?: string; name?: string; arguments?: unknown };
					};
				},
				ctx: ExtensionContext,
			) => Promise<void> | void,
		): void;
		on(
			event: "tool_call",
			handler: (
				event: ToolCallEvent,
				ctx: ExtensionContext,
			) => Promise<{ block: true; terminate?: boolean; reason: string } | undefined> | undefined,
		): void;
		on(
			event: "tool_result",
			handler: (
				event: ToolResultEvent,
				ctx: ExtensionContext,
			) => Promise<ToolResultEventResult | undefined> | ToolResultEventResult | undefined,
		): void;
		registerCommand(
			name: string,
			options: {
				description: string;
				getArgumentCompletions?: (prefix: string) => Array<{ value: string; label: string; description: string }>;
				handler: (args: string, ctx: ExtensionContext) => Promise<void> | void;
			},
		): void;
	}
}
