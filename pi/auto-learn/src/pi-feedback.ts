import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { decisionModel } from "./helpers.ts";
import { feedbackQuestions, assessFeedback, reviewQuestions, reviewedLabel } from "./feedback.mjs";
import { hash } from "./patch.mjs";

export type FeedbackGrant = { spec:string; binding:string; id:string; review?:boolean };

// Non-URL classifiers still dispatch through the Pi registry. A trusted
// adapter must explicitly describe the destination and its privacy boundary.
export type FeedbackBindings = ReadonlyMap<string,{ identity:string; remote:boolean }>;

export async function feedbackClassifier(ctx:ExtensionContext, spec:string, bindings?:FeedbackBindings) {
  if (!/^[-\w.]+\/[-\w.][\w./:@-]*$/.test(spec) || spec.length > 240) return;
  const model = await decisionModel(ctx,spec);
  if (!model) return;
  if (!model.baseUrl) {
    const route=bindings?.get(spec);
    if (!route || typeof route.remote!=="boolean" ||
        typeof route.identity!=="string" || !/^[-a-zA-Z0-9._:/]{1,160}$/.test(route.identity)) return;
    return {model, remote:route.remote, origin:"adapter:"+route.identity,
      binding:hash(JSON.stringify([spec,model.api,"adapter",route.identity,route.remote]))!};
  }
  const url = new URL(model.baseUrl);
  const remote = !["localhost","127.0.0.1","[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && (remote || url.protocol !== "http:"))
    || url.username || url.password || url.search || url.hash) return;
  return {model, remote, origin:url.origin, binding:hash(JSON.stringify([spec,model.api,url.href]))!};
}

export async function classifyFeedback(ctx:ExtensionContext, grant:FeedbackGrant,
  state:Record<string,string>, current:()=>boolean, bindings?:FeedbackBindings, cancel?:AbortSignal) {
  const deadline = AbortSignal.timeout(8000);
  const signal = cancel ? AbortSignal.any([cancel,deadline]) : deadline;
  const sessionId = ctx.sessionManager.getSessionId();
  const valid = () => !signal.aborted && current() && sessionId===ctx.sessionManager.getSessionId();
  const bound = async () => {
    if (!valid()) return;
    const target = await feedbackClassifier(ctx,grant.spec,bindings);
    if (valid() && target?.binding===grant.binding) return target.model;
  };
  const assess = async () => {
    const model = await bound();
    if (!model) return;
    const options = {signal,sessionId,maxRetries:0};
    const first = await ctx.modelRegistry.classify(model,{state:{...state},questions:feedbackQuestions},options);
    const decision = assessFeedback(first);
    if (!decision) return;
    const verified = await bound();
    if (!verified) return;
    if (decision.label) return decision.label;
    if (grant.review!==true || !decision.candidates) return;
    const questions = reviewQuestions(decision.candidates);
    const second = await ctx.modelRegistry.classify(verified,{state:{...state},questions},options);
    if (await bound()) return reviewedLabel(decision.candidates,second);
  };
  // Bound the entire exchange even if a custom adapter ignores cancellation.
  try {
    return await Promise.race([assess(),new Promise<undefined>(resolve=>{
      signal.addEventListener("abort",()=>resolve(undefined),{once:true});
    })]);
  } catch { return; }
}
