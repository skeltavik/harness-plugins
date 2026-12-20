export type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;
export type JsonObject = { [key: string]: JsonValue };
export type ClassifierQuestion =
	| { type: "choice"; instructions: string; criteria: Record<string, string> }
	| { type: "bool"; instructions: string; criteria: { true: string; false: string } };
export type ClassifierAnswer =
	| { type: "choice"; choice: string; probabilities: Record<string, number> }
	| { type: "bool"; probability: number }
	| { type: "score"; score: number };

export interface DecisionModel {
	spec: string;
	label: string;
	classify(request: { state: JsonObject; questions: Record<string, ClassifierQuestion> }, signal: AbortSignal):
		Promise<{ modelId: string; answers?: Record<string, ClassifierAnswer>; usage?: { input?: number } }>;
}

export type ChatFailure = "timeout" | "length" | "empty" | "parse_error" | "provider_error" | "aborted" | "no_model";

export interface ChatRequest {
	systemPrompt: string;
	userText: string;
	maxTokens: number;
	timeoutMs: number;
	signal?: AbortSignal;
	onFailure?: (error: ChatFailure) => void;
}

export type LanguageModel = (request: ChatRequest) => Promise<{ text: string; modelId: string; complete: boolean } | null>;
export type SessionEntry = {
	type: string;
	message?: { role?: string; content?: unknown };
	customType?: string;
	data?: unknown;
	details?: unknown;
};
export interface Transcript {
	sessionManager: { getBranch(): SessionEntry[] };
}

export interface ReviewContext extends Transcript {
	cwd: string;
	signal?: AbortSignal;
	decision(selector: string, signal: AbortSignal): Promise<DecisionModel>;
	language(selector: string | readonly string[]): readonly LanguageModel[];
}
