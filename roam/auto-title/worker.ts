import { collector, sampleKey } from "../shared/metrics.ts";
import {
  allow, AssistantEntry, constant, contribute, defineFacet, deny, withAbortSignal, Workspace,
} from "@earendil-works/pi-roam/v1";
import {
  type ConversationKey, conversationKey, INPUT_ENTRY, inputAuthor, type ModelChoice, saidParts,
} from "@earendil-works/pi-roam/v1/harness";
import { defineExtension, type EntryRecord, GenerationTask, hook, WorkerRuntime } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { Generation, Naming } from "./contract.ts";
import { titles } from "./plugin.ts";
import { firstName, generateTitle, sameModel } from "./title.ts";

// Don't mistake a manually named session for an automatic one even when the
// chosen name happens to be the first message. Require a live name transition.
export function nameHistory() {
  let last: string | undefined;
  let changes = 0;
  return {
    observe(name: string) {
      if (last !== undefined && last !== name) changes++;
      last = name;
    },
    matches(expected: string) { return changes === 1 && last === expected; },
  };
}

export function opening(entries: readonly EntryRecord[], first: number) {
  const entry = entries.find(item => inputAuthor(item) !== undefined || item.model?.length);
  if (!entry || entry.kind !== INPUT_ENTRY || entry.id < first) return;
  const author = inputAuthor(entry);
  const message = entry.model?.[0];
  if (author?.kind !== "person" || message?.role !== "user" || typeof message.content === "string") return;
  const part = saidParts(message.content, entry)[0];
  if (part?.type !== "text" || !part.text.trim()) return;
  return { author: { person: author.person, name: author.name }, text: part.text };
}

type Claim = (conversation: ConversationKey, answer: number, person: string, model: ModelChoice, signal?: AbortSignal) =>
  Promise<string | null>;

// Keep only one live offer, scoped to this worker. A duplicate authorization,
// including one while the model is still running, cannot spend a second request.
export function offerTitle(
  turn: { conversation: ConversationKey; answer: number; person: string; model: ModelChoice },
  current: () => boolean, generate: (signal?: AbortSignal) => Promise<string | null>,
): Claim {
  let claimed = false;
  return async (conversation, answer, person, model, signal) => {
    if (claimed || signal?.aborted || conversation !== turn.conversation || answer !== turn.answer ||
        person !== turn.person || !sameModel(model, turn.model) || !current()) return null;
    claimed = true;
    const result = await generate(signal);
    return !signal?.aborted && current() ? result : null;
  };
}

// The run-end hook is observe-only and may finish after a preference change.
// Capture the first request's eligibility once; a later opt-in must not
// retroactively authorize a request for the already completed opening turn.
export function firstPermission() {
  let decision: Promise<boolean> | undefined;
  return (check: () => Promise<boolean>) =>
    decision ??= Promise.resolve().then(check).catch(() => false);
}

export default defineFacet((host) => {
  const samples = collector();
  const names = nameHistory();
  // Watch separately: the harness must not depend on a workspace hold.
  contribute(host, titles.id("names"), self => {
    const { session } = self.registry(WorkerRuntime).value;
    const place = self.get(Workspace, { workspace: session });
    self.on(place.info, ({ value }) => { if (value.present) names.observe(value.name); });
  });

  let claim: Claim | undefined;
  host.serve(Generation, () => ({
    generate: async ({ conversation, answer, author, model }, ctx) =>
      claim?.(conversation, answer, author.person, model, ctx.abortSignal) ?? null,
  }), {
    admit: (_params, principal) => constant(principal.kind === "server" ? allow({}) : deny("server only")),
  });

  contribute(host, titles.id("turns"), self => {
    const settings = self.registry(SessionSettings);
    const runtime = self.registry(WorkerRuntime);
    let attempted = false;
    let requested: ModelChoice | undefined;
    let eligible = false;
    const permission = firstPermission();
    self.contribute(HarnessPlugins, [defineExtension({
      ...{ [sampleKey]: samples.read }, name: titles.id("opening"),
      hooks: [hook(GenerationTask, {
        beforeRequest: async (_request, api, ctx) => {
          const now = settings.value;
          if (attempted || !now?.known || now.main !== conversationKey(api.conversationId)) return;
          requested = now.model ?? undefined;
          eligible = await permission(async () => {
            // Optional naming must not keep an ordinary answer waiting for a
            // stuck preference service; unavailable means no opt-in.
            const timeout = AbortSignal.timeout(1000);
            const signal = AbortSignal.any([timeout, ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
            const call = withAbortSignal(signal, ctx);
            const { items } = await api.entries({ order: "ascending" }, 16, undefined, call);
            // Do not re-enroll a historical opening in a resumed session.
            if (items.some(entry => AssistantEntry.is(entry))) return false;
            const input = opening(items, 0);
            if (!input) return false;
            const { session, host } = runtime.value;
            const allowed = await host.root(async root => {
              const naming = await root.get(Naming, { session });
              return await naming.eligible({ author: input.author }, root);
            }, call);
            return allowed && !signal.aborted;
          });
          return undefined;
        },
        beforeProviderRequest: ({ model }, api) => {
          const now = settings.value;
          if (requested && now?.known && now.main === conversationKey(api.conversationId) &&
              (model.provider !== requested.provider || model.id !== requested.model)) requested = undefined;
          return undefined;
        },
        // Observe-only, not awaited by Durable. No tasks, continuation or writes to history.
        onRunEnd: async (end, api, ctx) => {
          const now = settings.value;
          const conversation = conversationKey(api.conversationId);
          if (attempted || !now?.known || now.main !== conversation || end.kind !== "answered" ||
              end.cut || end.reason !== "answer" || end.answer !== end.last) return;
          attempted = true;
          const model = requested;
          if (!eligible || !model || now.ended || !sameModel(now.model, model)) return;
          const signal = AbortSignal.any([AbortSignal.timeout(15_000), ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
          const call = withAbortSignal(signal, ctx);
          try {
            const { items } = await api.entries({ order: "ascending" }, 16, undefined, call);
            const input = opening(items, end.first);
            if (!input) return;
            const expected = firstName(input.text);
            if (!expected || !names.matches(expected)) return;
            const answer = await api.entry(end.answer, call);
            const reply = answer?.model?.[0];
            if (!answer || !AssistantEntry.is(answer) || reply?.role !== "assistant" || reply.stopReason !== "stop") return;
            const { session, host } = runtime.value;
            const current = () => {
              const state = settings.value;
              return state?.known === true && !state.ended && state.main === conversation &&
                sameModel(state.model, model) && names.matches(expected) && !signal.aborted;
            };
            claim = offerTitle({ conversation, answer: end.answer, person: input.author.person, model }, current,
              closed => generateTitle(api.models, model, input.text, closed ? AbortSignal.any([signal, closed]) : signal, samples.sink, current));
            await host.root(async root => {
              const naming = await root.get(Naming, { session });
              await naming.request({ conversation, answer: end.answer, author: input.author, model, expected }, root);
            }, call);
          } catch {
            // An optional title must never fail a session.
          } finally {
            claim = undefined;
          }
        },
      })],
    })]);
  });
});
