import {
  allow, constant, defineFacet, deny, until, withAbortSignal, withTicks, Workspace,
} from "@earendil-works/pi-roam/v1";
import { MyPreferences, readPreferenceValue } from "@earendil-works/pi-roam/v1/preferences";
import { callerKey, ServerRuntime, SessionAccess } from "@earendil-works/pi-roam/v1/server";
import { Preferences } from "@earendil-works/pi-roam/v1/server/preferences";
import { ConversationChoice } from "@earendil-works/pi-roam/v1/sessions";
import { Generation, Mode, Naming } from "./contract.ts";
import { parseTitle, sameModel } from "./title.ts";

export function canTitle(ticks: readonly string[] | undefined) {
  return ticks?.includes("read") === true && ticks.includes("send");
}

export default defineFacet((host, self) => {
  self.contribute(Preferences, [Mode]);
  host.serve(Naming, ({ session }, _worker, _admitted, self) => {
    const runtime = self.registry(ServerRuntime);
    return {
      eligible: async ({ author }, ctx) => {
        const { host } = runtime.value;
        const principal = { kind: "person", ...author } as const;
        try {
          return await host.root(async person => {
            const pref = await person.get(MyPreferences, { key: Mode.name });
            const access = await person.get(SessionAccess, { session, callerKey: callerKey(principal) });
            return readPreferenceValue(Mode, pref.current.value) === "session" &&
              canTitle(access.answer.value?.ticks);
          }, ctx, { principal });
        } catch { return false; }
      },
      request: async ({ expected, ...turn }, ctx) => {
        const { host } = runtime.value;
        // Only the worker of this very session supplies the committed input's author.
        // Read settings and perform the rename as that person, never as the server.
        const principal = { kind: "person", ...turn.author } as const;
        const cancel = new AbortController();
        const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(15_000), ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
        const call = withAbortSignal(signal, ctx);
        const stop = () => cancel.abort();
        try {
          await host.root(async person => {
            const pref = await person.get(MyPreferences, { key: Mode.name });
            const enabled = (value: typeof pref.current.value) => readPreferenceValue(Mode, value) === "session";
            if (!enabled(pref.current.value)) return;
            const access = await person.get(SessionAccess, { session, callerKey: callerKey(principal) });
            const choice = await person.get(ConversationChoice, { session, conversation: turn.conversation });
            const place = await person.get(Workspace, { workspace: session });
            const matches = (info: typeof place.info.value) => info.present && info.name === expected;
            const current = () => !signal.aborted && matches(place.info.value) &&
              enabled(pref.current.value) && canTitle(access.answer.value?.ticks) &&
              sameModel(choice.model.value, turn.model) && withTicks(place, "rename");
            if (!current()) return;
            void until(place.info, info => !matches(info), person).then(stop, stop);
            void until(pref.current, value => !enabled(value), person).then(stop, stop);
            void until(access.answer, grant => !canTitle(grant?.ticks), person).then(stop, stop);
            void until(choice.model, model => !sameModel(model, turn.model), person).then(stop, stop);
            const result = await host.root(async root =>
              (await root.get(Generation, { session })).generate(turn, root), call);
            const name = result && parseTitle(result);
            // No await between the final live comparison and dispatch. Workspace
            // has no atomic compare-and-set; do not retry an uncertain write.
            const rename = current();
            if (rename && name && name !== expected) await rename.setName({ name }, person);
          }, call, { principal });
        } catch {
          // Lost hold, timeout or provider failure: leave the standard name alone.
        } finally {
          stop();
        }
        return null;
      },
    };
  }, {
    admit: ({ session }, principal) => constant(principal.kind === "worker" && principal.session === session
      ? allow({}) : deny("own worker only")),
  });
});
