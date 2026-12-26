import { collector, sampleKey } from "../shared/metrics.ts";
import { allow, constant, contribute, defineFacet, deny } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationKey, type ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { defineExtension, GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { Prediction } from "./contract.ts";
import { next } from "./plugin.ts";
import { claim, type Offer, sameTarget } from "./prediction.ts";

export default defineFacet((host) => {
  const samples = collector();
  let offer: Offer | undefined;
  contribute(host, next.id("turns"), self => {
    const settings = self.registry(SessionSettings);
    let requested: { main: ConversationKey; model: ModelChoice } | undefined;
    self.contribute(HarnessPlugins, [defineExtension({
      ...{ [sampleKey]: samples.read }, name: next.id("replies"),
      hooks: [hook(GenerationTask, {
        beforeRequest: (_request, api) => {
          const now = settings.value;
          if (now?.known && now.main === conversationKey(api.conversationId)) {
            offer?.lifetime.abort();
            offer = undefined;
            requested = now.model ? { main: now.main, model: now.model } : undefined;
          }
          return undefined;
        },
        beforeProviderRequest: ({ model }, api) => {
          // If a newly selected model hasn't become available yet, Durable can still
          // be using the previous model. Don't send an excerpt across that change.
          if (requested?.main === conversationKey(api.conversationId) &&
              (requested.model.provider !== model.provider || requested.model.model !== model.id)) requested = undefined;
          return undefined;
        },
        onRunEnd: (end, api, ctx) => {
          const now = settings.value;
          if (!now?.known || now.main !== conversationKey(api.conversationId)) return;
          offer?.lifetime.abort();
          offer = undefined;
          const model = requested?.main === now.main ? requested.model : undefined;
          requested = undefined;
          if (!model || now.ended || !sameTarget(now.model, model) || end.kind !== "answered" ||
              end.cut || end.reason !== "answer" || end.answer !== end.last) return;
          offer = {
            api, first: end.first, answer: end.answer, model, expires: Date.now() + 5_000,
            lifetime: new AbortController(), closed: ctx.abortSignal, claimed: false,
          };
        },
      })],
    })]);
  });

  host.serve(Prediction, ({ conversation }, _principal, _admitted, self) => {
    const settings = self.registry(SessionSettings);
    return {
      predict: async (request, ctx) =>
        offer ? claim(offer, () => settings.value, conversation, request, ctx, samples.sink) : null,
    };
  }, {
    admit: (_params, principal) => constant(principal.kind === "server" ? allow({}) : deny("server only")),
  });
});
