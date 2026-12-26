import { collector, sampleKey, span, type Sink } from "../shared/metrics.ts";
import { type Context, contribute, defineFacet, int, invalid, nul, obj, oneOf, opt, str, union, until } from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey, INPUT_ENTRY, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
  admitBySessionAccess, type ConversationId, type Cursor, defineExtension, type EntryId,
  GenerationTask, type GenerationHooks, hook, type HookApi, LiveDoc,
} from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { legacyBoundary, type Boundary } from "../shared/legacy.ts";
import { GoalStatus, Reading } from "./contract.ts";
import { answerEvent, type Command, event, FOLLOW, GoalEntry, type Log, meter, prompt, reading, reduce } from "./engine.ts";
import { goal } from "./plugin.ts";

// A projection, not a second store. On worker restart read back to the last start/clear/reset.
// Keep only compact events while paging; never retain transcript entries, images or tool results.
export function history(boundary?: Boundary, sink?: Sink) {
  let cache: { id: ConversationId; last: EntryId; log: Log } | undefined;
  return async (id: ConversationId, source: Pick<HookApi, "entries">, ctx: Context): Promise<Log> => {
    const finish = span(sink, "goal.history");
    let pages = 0;
    try {
    const through = await boundary?.(id, ctx);
    const old = cache?.id === id ? cache : undefined;
    let last: EntryId | undefined;
    let cursor: Cursor | undefined;
    let base: Log = {};
    const events: NonNullable<ReturnType<typeof event>>[] = [];
    // A long-running goal may outlive any fixed history window.
    scan: while (true) {
      pages++;
      const page = await source.entries(
        { order: "descending", ...(old ? { minEntryId: old.last } : {}) }, 32, cursor, ctx,
      );
      for (const entry of page.items) {
        if (entry.conversationId !== id) break scan;
        last ??= entry.id;
        if (entry.id === old?.last) { base = old.log; break scan; }
        const item = event(entry, through);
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
    finish("ok", pages);
    return log;
    } catch (error) {
      finish(ctx.abortSignal?.aborted ? "cancelled" : "failed", pages);
      throw error;
    }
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
  const samples = collector();
  contribute(host, goal.id("logic"), self => {
    const settings = self.registry(SessionSettings);
    const harness = self.registry(SessionHarness);
    const read = history(legacyBoundary(goal.id("legacy"), () => harness.value), samples.sink);
    const main = (id: ConversationId) => {
      const now = settings.value;
      return !!now?.known && !now.ended && now.main === conversationKey(id);
    };
    const tool = defineTool({
      name: "goal", direct: true, scope: "main", executionMode: "sequential",
      description: "Manage the main conversation's autonomous objective. Read status freely. " +
        "Only start or resume when the person asks for autonomous follow-through; it can keep running without a limit. " +
        "start replaces the goal and needs objective. Optional tokens is a positive total budget for start or resume. " +
        "Resume keeps usage. Call complete after verification, block when stuck, pause to stop or clear to forget.",
      parameters: obj({
        action: oneOf("status", "start", "pause", "resume", "clear", "complete", "block"),
        objective: opt(str({ min: 1, max: 16000 })), tokens: opt(int({ min: 1, max: Number.MAX_SAFE_INTEGER })),
      }),
      structuredOutputSchema: obj({ goal: union([Reading, nul()]), note: opt(str()) }),
      async execute({ action, objective, tokens }, api, ctx) {
        const id = api.conversationId;
        const open = harness.value;
        if (!open || !main(id)) throw invalid("args", "Goal is only available in the main conversation.");
        if (action === "start" ? !objective?.trim() : objective !== undefined)
          throw invalid("args", "Only start takes a non-empty objective.");
        if (tokens !== undefined && action !== "start" && action !== "resume")
          throw invalid("args", "Only start and resume take tokens.");
        const source = await open.durable.conversation(id, ctx);
        if (!source) throw invalid("args", "Conversation is not available.");
        const live = (await api.snapshot(LiveDoc, id, ctx))?.run;
        if (action !== "status") {
          const command: Command = action === "start" ? { kind: action, objective: objective!.trim(), budget: tokens ?? null }
            : action === "resume" && tokens !== undefined ? { kind: action, budget: tokens } : { kind: action };
          const at = api.now();
          await api.commit(async tx => {
            if (!main(id) || !live?.first || (await tx.doc(LiveDoc, id)).run?.taskId !== live.taskId)
              throw invalid("args", "The calling run has ended.");
            // A subagent report, another session or a scheduled plugin send
            // cannot by itself authorize an unbounded run.
            if (action === "start" || action === "resume") {
              const first = await tx.entry(live.first);
              if (!first || first.kind !== INPUT_ENTRY || inputAuthor(first)?.kind !== "person")
                throw invalid("args", "Starting or resuming needs a person-initiated run.");
            }
            await tx.appendEntry(GoalEntry, id, { data: { command, at } });
          }, ctx);
        }
        const log = await read(id, source, ctx);
        const note = action !== "status" && log.command?.note;
        return answered({ goal: reading(log, live?.first, api.now()), ...(note ? { note } : {}) });
      },
    });
    self.contribute(HarnessPlugins, [defineExtension({
      ...{ [sampleKey]: samples.read }, name: goal.id("loop"), tools: [tool], hooks: [hook(GenerationTask, handlers(read, main))],
    })]);
  });

  host.serve(GoalStatus, ({ conversation }, _principal, _admitted, self) => {
    const harness = self.registry(SessionHarness);
    const settings = self.registry(SessionSettings);
    const read = history(legacyBoundary(goal.id("legacy"), () => harness.value), samples.sink);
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
