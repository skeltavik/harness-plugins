import { AssistantEntry, type Context, type PersonId } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationKey, INPUT_ENTRY, inputAuthor, type ModelChoice, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { type EntryId, type EntryRecord, LiveDoc, type Models, type RunEndApi } from "@earendil-works/pi-roam/v1/worker";
import type { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import type { Authorized } from "./contract.ts";
import {
  conversationExcerpt, INSTRUCTIONS, parseSuggestion, predictionOptions, predictionShape,
} from "../../pi/next-prompt/src/suggestion.ts";

// Only the newest person's own words in this run and the final reply. Durable's user
// content also contains sender metadata, chat and mention expansions: never forward it whole.
export function excerptFor(entries: readonly EntryRecord[], person: PersonId): string | undefined {
  const answer = entries[0];
  const reply = answer?.model?.[0];
  if (!answer || !AssistantEntry.is(answer) || reply?.role !== "assistant" || reply.stopReason !== "stop") return;
  for (const entry of entries.slice(1)) {
    const input = entry.model?.[0];
    if (input?.role !== "user") continue;
    const author = inputAuthor(entry);
    if (entry.kind !== INPUT_ENTRY || author?.kind !== "person" || author.person !== person ||
        typeof input.content === "string") return;
    return conversationExcerpt([
      { type: "message", message: { role: "user", content: saidParts(input.content, entry) } },
      { type: "message", message: reply },
    ]);
  }
}

export function sameTarget(a: ModelChoice | null | undefined, b: ModelChoice): boolean {
  return a?.provider === b.provider && a.model === b.model;
}

export async function predict(
  models: Pick<Models, "getModel" | "completeSimple">,
  target: ModelChoice,
  excerpt: string,
  cancelled: AbortSignal,
): Promise<string | null> {
  const model = models.getModel(target.provider, target.model);
  if (!model || model.provider !== target.provider || model.id !== target.model || cancelled.aborted) return null;
  const signal = AbortSignal.any([cancelled, AbortSignal.timeout(predictionShape(model).timeoutMs)]);
  const reply = await models.completeSimple(model, {
    systemPrompt: INSTRUCTIONS,
    messages: [{ role: "user", content: excerpt, timestamp: Date.now() }],
  }, predictionOptions(model, signal));
  if (signal.aborted || reply.stopReason !== "stop") return null;
  return parseSuggestion(reply.content.map(part => part.type === "text" ? part.text : "").join("")) ?? null;
}

// A fresh run end, never a request by itself. At most one claim across all the
// author's tabs; no persisted prompt, answer, model credentials or suggestion.
export type Offer = {
  api: RunEndApi;
  first: EntryId;
  answer: EntryId;
  model: ModelChoice;
  expires: number;
  lifetime: AbortController;
  closed: AbortSignal | undefined;
  claimed: boolean;
};

export async function claim(
  turn: Offer,
  settings: () => SessionSettings | null | undefined,
  conversation: ConversationKey,
  { answer, person, model }: Authorized,
  ctx: Context,
): Promise<string | null> {
  if (turn.claimed || turn.answer !== answer || Date.now() > turn.expires ||
      conversationKey(turn.api.conversationId) !== conversation || !sameTarget(turn.model, model)) return null;
  const { api } = turn;
  const signal = AbortSignal.any([
    turn.lifetime.signal, ...(turn.closed ? [turn.closed] : []), ...(ctx.abortSignal ? [ctx.abortSignal] : []),
  ]);
  const current = () => {
    const now = settings();
    return !signal.aborted && now?.known && !now.ended && now.main === conversation && sameTarget(now.model, model);
  };
  if (!current()) return null;
  try {
    const { items } = await api.entries({ order: "descending", minEntryId: turn.first }, 64, undefined, ctx);
    if (items[0]?.id !== answer) return null;
    const excerpt = excerptFor(items, person);
    if (!excerpt) return null;
    const live = await api.snapshot(LiveDoc, api.conversationId, ctx);
    if (!live || live.run || live.runFailure) return null;
    if (turn.claimed || Date.now() > turn.expires || !current()) return null;
    turn.claimed = true;
    const result = await predict(api.models, model, excerpt, signal);
    return current() ? result : null;
  } catch {
    return null;
  }
}
