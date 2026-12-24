import { type Context, contribute, defineFacet, until } from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
  admitBySessionAccess, type ConversationId, type Cursor, defineExtension, type EntryId,
  GenerationTask, type GenerationHooks, hook, type HookApi, LiveDoc,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { GoalStatus } from "./contract.ts";
import { answerEvent, event, FOLLOW, type Log, meter, prompt, reading, reduce } from "./engine.ts";
import { goal } from "./plugin.ts";

// A projection, not a second store. On worker restart read back to the last start/clear/reset.
// Keep only compact events while paging; never retain transcript entries, images or tool results.
export function history() {
  let cache: { id: ConversationId; last: EntryId; log: Log } | undefined;
  return async (id: ConversationId, source: Pick<HookApi, "entries">, ctx: Context): Promise<Log> => {
    const old = cache?.id === id ? cache : undefined;
    let last: EntryId | undefined;
    let cursor: Cursor | undefined;
    let base: Log = {};
    const events: NonNullable<ReturnType<typeof event>>[] = [];
    // A long-running goal may outlive any fixed history window.
    scan: while (true) {
      const page = await source.entries(
        { order: "descending", ...(old ? { minEntryId: old.last } : {}) }, 32, cursor, ctx,
      );
      for (const entry of page.items) {
        if (entry.conversationId !== id) break scan;
        last ??= entry.id;
        if (entry.id === old?.last) { base = old.log; break scan; }
        const item = event(entry);
        if (!item) continue;
        events.push(item);
        if (item.kind === "reset" || (item.kind === "person" &&
          (item.command?.kind === "start" || item.command?.kind === "clear"))) break scan;
      }
      cursor = page.next;
      if (!cursor) break;
    }
    const log = events.reverse().reduce(reduce, base);
    if (last !== undefined && (!cache || cache.id !== id || last >= cache.last)) cache = { id, last, log };
    return log;
  };
}

export function handlers(read: ReturnType<typeof history>, main: (id: ConversationId) => boolean): Partial<GenerationHooks> {
  async function current(api: HookApi, ctx: Context) {
    const id = api.conversationId;
    if (!main(id)) return;
    const run = (await api.snapshot(LiveDoc, id, ctx))?.run;
    if (!run?.first || run.taskId !== api.taskId) return;
    const log = await read(id, api, ctx);
    if (log.command && log.command.id >= run.first) return { log, first: run.first };
  }
  return {
    async beforeRequest({ messages }, api, ctx) {
      const now = await current(api, ctx);
      const note = now && prompt(now.log, now.first);
      if (!note) return;
      return { messages: [...messages, { role: "user", timestamp: api.now(),
        content: '<sender kind="plugin" name="Goal"/>\\n' + note }] };
    },
    async onYield(answer, api, ctx) {
      if (answer.stopReason !== "stop") return;
      const now = await current(api, ctx);
      if (!now) return;
      // The final answer isn't committed until AFTER onYield. Include it exactly once.
      const next = meter(reduce(now.log, answerEvent(answer)), now.first);
      if (next?.status === "active") return { kind: "continue", continue: FOLLOW };
    },
  };
}

export default defineFacet(host => {
  const read = history();
  contribute(host, goal.id("logic"), self => {
    const settings = self.registry(SessionSettings);
    const main = (id: ConversationId) => {
      const now = settings.value;
      return !!now?.known && !now.ended && now.main === conversationKey(id);
    };
    self.contribute(HarnessPlugins, [defineExtension({
      name: goal.id("loop"), hooks: [hook(GenerationTask, handlers(read, main))],
    })]);
  });

  host.serve(GoalStatus, ({ conversation }, _principal, _admitted, self) => {
    const harness = self.registry(SessionHarness);
    const settings = self.registry(SessionSettings);
    return {
      async inspect(_args, ctx) {
        const open = await until(harness, value => !!value, ctx);
        const now = settings.value;
        if (!open || !now?.known || now.main !== conversation) return null;
        const id = conversationId(conversation);
        const source = await open.durable.conversation(id, ctx);
        if (!source) return null;
        const log = await read(id, source, ctx);
        const live = await open.durable.snapshot(LiveDoc, id, ctx);
        return reading(log, live?.run?.first, Date.now());
      },
    };
  }, { admit: admitBySessionAccess(GoalStatus) });
});
