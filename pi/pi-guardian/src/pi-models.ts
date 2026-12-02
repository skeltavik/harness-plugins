import type { ClassifierApi, ClassifierContext, ClassifierModel } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Stage2ModelSpec } from "./settings.ts";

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

async function awaitProvider<T>(signal: AbortSignal, run: () => Promise<T>): Promise<T> {
	signal.throwIfAborted();
	const cancelled = Promise.withResolvers<never>();
	const onAbort = () => cancelled.reject(signal.reason);
	signal.addEventListener("abort", onAbort, { once: true });
	try {
		// Providers receive the signal, but a stalled adapter can ignore it.
		const result = await Promise.race([cancelled.promise, Promise.resolve().then(() => {
			signal.throwIfAborted();
			return run();
		})]);
		signal.throwIfAborted();
		return result;
	} finally {
		signal.removeEventListener("abort", onAbort);
	}
}

export interface ResolvedClassifier {
	kind: "registry";
	spec: string;
	label: string;
	model: ClassifierModel<ClassifierApi>;
}

export async function listAvailableClassifiers(ctx: ExtensionContext): Promise<ResolvedClassifier[]> {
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

	if (!configuredSpec || configuredSpec === "auto") {
		if (available.length > 1) throw new Error(CLASSIFIER_SELECTION_REQUIRED);
		return available[0];
	}

	const exact = available.find((c) => c.spec === configuredSpec);
	if (exact) return exact;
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

export function findChatModel(available: readonly ChatModel[], spec: string): ChatModel | undefined {
	if (spec.includes("/")) {
		return available.find((model) => `${model.provider}/${model.id}` === spec);
	}
	const matches = available.filter((model) => model.id === spec);
	return matches.length === 1 ? matches[0] : undefined;
}

export function pickStage2Models(ctx: ExtensionContext, configuredSpec: Stage2ModelSpec = "session"): ChatModel[] {
	if (typeof configuredSpec !== "string") {
		const available = new Map(listAvailableChatModels(ctx).map((model) => [`${model.provider}/${model.id}`, model]));
		const chain = new Map<string, ChatModel>();
		for (const spec of configuredSpec) {
			const model = spec === "session" ? ctx.model : available.get(spec);
			if (!model) continue;
			const id = `${model.provider}/${model.id}`;
			if (!chain.has(id)) chain.set(id, model);
		}
		return [...chain.values()];
	}

	const spec = configuredSpec.trim() || "session";
	if (spec === "session" || spec === "auto") return ctx.model ? [ctx.model] : [];

	const primary = findChatModel(listAvailableChatModels(ctx), spec);
	const chain = primary ? [primary] : [];
	const active = ctx.model;
	if (active && (active.provider !== primary?.provider || active.id !== primary.id)) chain.push(active);
	return chain;
}

interface ChatRequest {
	systemPrompt: string;
	userText: string;
	maxTokens: number;
	timeoutMs: number;
	signal?: AbortSignal;
}

export async function requestChatText(
	ctx: ExtensionContext,
	model: ChatModel,
	request: ChatRequest,
): Promise<{ text: string; modelId: string; complete: boolean } | null> {
	if (ctx.signal?.aborted || request.signal?.aborted) return null;
	const deadline = new AbortController();
	const parents = [ctx.signal, request.signal].filter((parent) => parent !== undefined);
	const signal = parents.length ? AbortSignal.any([...parents, deadline.signal]) : deadline.signal;
	const timer = setTimeout(() => deadline.abort(), request.timeoutMs);
	try {
		const result = await awaitProvider(signal, () => ctx.modelRegistry.streamSimple(model, {
			systemPrompt: request.systemPrompt,
			messages: [{ role: "user", content: request.userText, timestamp: Date.now() }],
		}, {
			maxTokens: request.maxTokens,
			signal,
			sessionId: ctx.sessionManager.getSessionId?.(),
			disableContinuation: true,
			// Pi currently omits reasoning when off. Some Responses models need an explicit "none".
			onPayload: model.api === "openai-responses" && model.thinkingLevelMap?.off === "none"
				? (payload) => payload && typeof payload === "object"
					? { ...payload, reasoning: { effort: "none" } }
					: payload
				: undefined,
		}).result());
		if (signal.aborted || result.stopReason === "error" || result.stopReason === "aborted") return null;
		const text = result.content
			.filter((block) => block.type === "text")
			.map((block) => block.text ?? "")
			.join("")
			.trim();
		return { text, modelId: responseModelId(model, result), complete: result.stopReason === "stop" };
	} catch {
		return null;
	} finally {
		clearTimeout(timer);
	}
}
