import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ReviewContext } from "./review-context.ts";
import { pickStage2Models, requestChatText, requestClassification, resolveActiveClassifier } from "./pi-models.ts";
import * as stages from "./stages.ts";
import * as intent from "./intent.ts";

export function piReviewContext(ctx: ExtensionContext): ReviewContext {
	return {
		cwd: ctx.cwd, signal: ctx.signal, sessionManager: ctx.sessionManager,
		async decision(spec, signal) {
			const { spec: selected, label, model } = await resolveActiveClassifier(ctx, spec, signal);
			return { spec: selected, label, classify: (request, signal) => requestClassification(ctx, model, request, signal) };
		},
		language: spec => pickStage2Models(ctx, spec).map(model => request => requestChatText(ctx, model, request)),
	};
}

function fromPi<Args extends unknown[], Result>(review: (ctx: ReviewContext, ...args: Args) => Result) {
	return (ctx: ExtensionContext, ...args: Args) => review(piReviewContext(ctx), ...args);
}

export const evaluateStage1 = fromPi(stages.evaluateStage1);
export const runStage2VerifyAndExplain = fromPi(stages.runStage2VerifyAndExplain);
export const runStage3ReasonAndVerify = fromPi(stages.runStage3ReasonAndVerify);
export const extractSessionIntent = fromPi(intent.extractSessionIntent);
