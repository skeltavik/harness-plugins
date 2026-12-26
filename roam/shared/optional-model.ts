import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import type { Models } from "@earendil-works/pi-roam/v1/worker";
import { predictionOptions, predictionShape } from "../../pi/next-prompt/src/suggestion.ts";
import { span, type Sink } from "./metrics.ts";

export function sameTarget(a: ModelChoice | null | undefined, b: ModelChoice) {
  return a?.provider === b.provider && a.model === b.model;
}

// One claim, one target, no retries. Authorisation and excerpt selection stay in the caller.
export async function optionalText(models: Pick<Models,"getModel"|"completeSimple">, target: ModelChoice,
  parent: AbortSignal, operation: "model.title"|"model.next", systemPrompt: string, content: string,
  parse: (text: string) => string | null | undefined, sink?: Sink, current: () => boolean = () => true) {
  const end = span(sink,operation);
  if (parent.aborted) { end("cancelled",0); return null; }
  const timeout = new AbortController();
  const signal = AbortSignal.any([parent,timeout.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (signal.aborted || !current()) { end("cancelled",0); return null; }
    const model = models.getModel(target.provider,target.model);
    if (!model || model.provider !== target.provider || model.id !== target.model) { end("empty",0); return null; }
    timer = setTimeout(()=>timeout.abort(), predictionShape(model).timeoutMs);
    const reply = await models.completeSimple(model, {
      systemPrompt, messages: [{role:"user",content,timestamp:Date.now()}],
    },predictionOptions(model,signal));
    if (signal.aborted || !current()) {
      end(timeout.signal.aborted ? "timeout":"cancelled",1,reply.usage);
      return null;
    }
    const result = reply.stopReason === "stop"
      ? parse(reply.content.map(p=>p.type==="text"?p.text:"").join("")) ?? null : null;
    end(result ? "ok" : "empty",1,reply.usage);
    return result;
  } catch {
    end(timeout.signal.aborted ? "timeout" : parent.aborted ? "cancelled" : "failed");
    return null;
  } finally { clearTimeout(timer); }
}
