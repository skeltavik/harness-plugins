import { defineFacet, until, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { callerKey, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import { Mode, Prediction, Suggestions } from "./contract.ts";

export function canPredict(ticks: readonly string[] | undefined, mode: string) {
  return mode === "session" && ticks?.includes("read") === true && ticks.includes("send");
}

export default defineFacet((host, self) => {
  self.contribute(Preferences, [Mode]);
  host.serve(Suggestions, (params, principal, self) => {
    if (principal.kind !== "person") return { predict: async () => null };
    // These holds act as the person. The worker itself cannot read their preferences.
    const access = self.get(SessionAccess, { session: params.session, callerKey: callerKey(principal) });
    const mine = self.get(MyPreferences, { key: Mode.name });
    const target = { session: params.session, conversation: params.conversation };
    const choice = self.get(ConversationChoice, target);
    const allowed = self.derive([access.answer, mine.current, choice.model], ([grant, value, model]) =>
      canPredict(grant?.ticks, readPreferenceValue(Mode, value)) ? model : null,
    );
    const runtime = self.registry(ServerRuntime);
    return {
      predict: async ({ answer, model }, ctx) => {
        const matches = (current: typeof allowed.value) =>
          current?.provider === model.provider && current.model === model.model;
        if (!matches(allowed.value)) return null;
        const cancel = new AbortController();
        const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(15_000), ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
        const call = withAbortSignal(signal, ctx);
        // Losing access, opting out or changing model revokes an outstanding request.
        const stop = () => cancel.abort();
        void until(allowed, current => !matches(current), call).then(stop, stop);
        try {
          const result = await runtime.value.host.root(async root =>
            (await root.get(Prediction, target)).predict({ answer, model, person: principal.person }, root), call);
          return !signal.aborted && matches(allowed.value) ? result : null;
        } catch {
          return null;
        } finally {
          stop();
        }
      },
    };
  });
});
