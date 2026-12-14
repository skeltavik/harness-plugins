import { readHostModelSpec } from "./pi-config.ts";
import type { ChatRequest } from "./review-context.ts";
export type { ChatFailure } from "./review-context.ts";
import { languageRoute, selectDecision } from "./model-roles.ts";
import type { ClassifierApi, ClassifierContext, ClassifierModel } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { awaitProvider, withProviderDeadline } from "./provider-request.ts";
import { type Stage2ModelSpec } from "./settings.ts";

type ChatModel = NonNullable<ExtensionContext["model"]>;

export const CLASSIFIER_SELECTION_REQUIRED =
	"Multiple Pi classifiers are available. Choose a provider/modelId with /auto model.";

function responseModelId(
	requested: { provider: string; id: string },
	response: { provider?: string; model?: string; responseModel?: string },
): string {
	const provider = response.provider || requested.provider;
	const model = response.responseModel || response.model || requested.id;
	return `${provider}/${model}`.replace(/[\p{C}\s]/gu, " ").slice(0, 160);
}

export interface ResolvedClassifier {
	kind: "registry";
	spec: string;
	label: string;
	model: ClassifierModel<ClassifierApi>;
}

export async function listAvailableClassifiers(ctx: ExtensionContext): Promise<ResolvedClassifier[]> {
	if (typeof ctx.modelRegistry?.getAvailableOfType !== "function") return [];
	const models = await ctx.modelRegistry.getAvailableOfType("classifier");
	return models.map((model) => ({
		kind: "registry" as const,
		spec: `${model.provider}/${model.id}`,
		label: `${model.provider}/${model.id} (${model.api})`,
		model,
	})).sort((a, b) => a.spec.localeCompare(b.spec));
}

export async function resolveActiveClassifier(
	ctx: ExtensionContext,
	configuredSpec: string,
	signal?: AbortSignal,
): Promise<ResolvedClassifier> {
	const available = await (signal ? awaitProvider(signal, () => listAvailableClassifiers(ctx)) : listAvailableClassifiers(ctx));
	if (available.length === 0) {
		throw new Error("No classifier model available. Configure a classifier provider in Pi.");
	}

	const exact = selectDecision(available, configuredSpec);
	if (exact) return exact;
	if (!configuredSpec || configuredSpec === "auto") throw new Error(CLASSIFIER_SELECTION_REQUIRED);
	throw new Error(`Classifier unavailable in Pi: ${configuredSpec}`);
}

export async function requestClassification(
	ctx: ExtensionContext,
	model: ClassifierModel<ClassifierApi>,
	context: ClassifierContext,
	signal: AbortSignal,
) {
	const result = await awaitProvider(signal, () => ctx.modelRegistry.classify(model, context, { signal }));
	if (result.stopReason !== "stop") {
		throw new Error(result.errorMessage || `Classifier stopped with ${result.stopReason}`);
	}
	return { ...result, modelId: responseModelId(model, result) };
}

export function listAvailableChatModels(ctx: ExtensionContext): readonly ChatModel[] {
	try {
		return ctx.modelRegistry.getAvailable();
	} catch {
		return [];
	}
}

export { findChatModel } from "./model-roles.ts";

export function pickStage2Models(ctx: ExtensionContext, spec: Stage2ModelSpec = "auto"): ChatModel[] {
	return languageRoute(listAvailableChatModels(ctx), ctx.model, spec,
		typeof spec === "string" && (!spec.trim() || spec.trim() === "auto") ? readHostModelSpec("smallModel") : undefined);
}

export async function requestChatText(
	ctx: ExtensionContext,
	model: ChatModel,
	request: ChatRequest,
): Promise<{ text: string; modelId: string; complete: boolean } | null> {
	const off = model.reasoning ? model.thinkingLevelMap?.off : undefined;
	const requiresReasoning = model.reasoning === true && off === null;
	const reasoning = model.thinkingLevelMap?.minimal === null ? "low" as const : "minimal" as const;
	const maxTokens = requiresReasoning
		? Math.min(model.maxTokens || Number.MAX_SAFE_INTEGER, Math.max(request.maxTokens + 4096, request.maxTokens * 4))
		: request.maxTokens;
	const started = Date.now();
	try {
		const result = await withProviderDeadline(request.timeoutMs, [ctx.signal, request.signal], (signal) => ctx.modelRegistry.streamSimple(model, {
			systemPrompt: request.systemPrompt,
			messages: [{ role: "user", content: request.userText, timestamp: Date.now() }],
		}, {
			maxTokens,
			...(requiresReasoning ? { reasoning } : {}),
			signal,
			sessionId: ctx.sessionManager.getSessionId?.(),
			disableContinuation: true,
			// Pi currently omits reasoning when off. Some Responses models need an explicit "none".
			onPayload: typeof off === "string" && (model.api === "openai-responses" || model.api === "openai-completions")
				? (payload) => payload && typeof payload === "object"
					? model.api === "openai-responses"
						? { ...payload, reasoning: { effort: off } }
						: { ...payload, reasoning_effort: off }
					: payload
				: undefined,
		}).result());
		if (ctx.signal?.aborted || request.signal?.aborted || result.stopReason === "aborted") {
			request.onFailure?.("aborted");
			return null;
		}
		if (result.stopReason === "error") {
			request.onFailure?.("provider_error");
			return null;
		}
		const text = result.content
			.filter((block) => block.type === "text")
			.map((block) => block.text ?? "")
			.join("")
			.trim();
		if (result.stopReason === "length") request.onFailure?.("length");
		else if (!text) request.onFailure?.("empty");
		return { text, modelId: responseModelId(model, result), complete: result.stopReason === "stop" };
	} catch {
		request.onFailure?.(ctx.signal?.aborted || request.signal?.aborted ? "aborted"
			: Date.now() - started >= request.timeoutMs ? "timeout" : "provider_error");
		return null;
	}
}
