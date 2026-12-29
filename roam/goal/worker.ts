import { durablePoints, projection, type Checkpoints } from "../shared/projection.ts";
import { collector, sampleKey, type Sink } from "../shared/metrics.ts";
import { type Context, contribute, defineFacet, int, invalid, nul, obj, oneOf, opt, str, union, until } from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey, INPUT_ENTRY, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
  admitBySessionAccess, type ConversationId, defineExtension, type EntryId,
  defineTask, hookTask, type AfterToolsDecision, GenerationTask, type GenerationHooks, hook, type HookApi, LiveDoc,
} from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, HarnessPlugins, type OpenHarness, SessionHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { legacyBoundary, type Boundary } from "../shared/legacy.ts";
import { GuardMode, GoalStatus, Milestones, Reading } from "./contract.ts";
import { answerEvent, type Command, event, FOLLOW, GoalEntry, type Log, meter, monitoring, prompt, reading, reduce } from "./engine.ts";
import { goal } from "./plugin.ts";
import { serveChecklist, todo } from "./todos.ts";

// Persist the start entry id, not a second copy of the objective. Rehydrate
// from that exact control (including legacy controls) or replay from the log.
export function goalPoints(open:()=>OpenHarness|undefined) {
  return durablePoints<Log>(goal.id("projection-v2"),open,
    log=>({...log,state:log.state && {...log.state,objective:undefined,
      plan:log.state.plan && {ends:log.state.plan.ends}}}),
    async (raw,id,ctx)=>{
      const log=raw as Log;
      if (!log || typeof log!=="object" || Array.isArray(log)) return;
      const s=log.state;
      if (!s) return log;
      if (![s.start,s.armed,s.rounds,s.used,s.elapsedMs,s.lastAt,s.missingAnswers??0,s.reportedToolTokens??0,s.unreportedTools??0].every(n=>Number.isSafeInteger(n)&&n>=0) ||
          !["active","complete","blocked","budget","paused"].includes(s.status) ||
          (s.budget!==null && !Number.isSafeInteger(s.budget))) return;
      const source=await open()?.durable.conversation(id,ctx);
      const entry=(await source?.entries({minEntryId:s.start as EntryId,maxEntryId:s.start as EntryId},1,undefined,ctx))?.items[0];
      if (!entry || entry.conversationId!==id || entry.id!==s.start) return;
      const start=event(entry,s.start);
      if (start?.kind!=="person" || start.command?.kind!=="start") return;
      const { objective, milestones } = start.command;
      const ends = s.plan?.ends;
      if (milestones) {
        if (!Array.isArray(ends) || ends.length > milestones.length ||
            (s.status === "complete") !== (ends.length === milestones.length) ||
            ends.some((n,i) => !Number.isSafeInteger(n) || n < (ends[i-1] ?? 0) || n > s.used)) return;
      } else if (s.plan) return;
      return {...log,state:{...s,objective,plan:milestones && ends ? {titles:milestones,ends} : undefined}};
    });
}
export function history(boundary?: Boundary, sink?: Sink, points?:Checkpoints<Log>) {
  const read=projection<Log,NonNullable<ReturnType<typeof event>>>({
    initial:()=>({}),decode:event,reduce,points,sink,operation:"goal.history",
    stop:item=>item.kind==="reset" || (item.kind==="person" &&
      (item.command?.kind==="start" || item.command?.kind==="clear")),
    important:item=>item.kind==="reset" || (item.kind==="person" && !!item.command),
  });
  return async (id:ConversationId,source:Pick<HookApi,"entries">,ctx:Context) =>
    read(id,source,await boundary?.(id,ctx)??0,ctx);
}

const EndStalled = defineTask<null,{phase:"end"},AfterToolsDecision>({
  name:goal.id("stalled"),version:1,initial:()=>({phase:"end"}),
  phases:{end:(_task,runtime,ctx)=>runtime.commit(()=>({
    status:"terminal",outcome:{status:"completed",result:{terminate:true}},
  }),ctx)},
  abort:(_task,runtime,ctx)=>runtime.commit(()=>({status:"terminal",outcome:{status:"aborted"}}),ctx),
});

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
    async afterTools(_assistant,_results,api,ctx) {
      const now=await current(api,ctx);
      const state=now?.log.state;
      if (state?.guard==="pause" && state.status==="paused" && state.warning==="failures" &&
          now?.log.command?.kind!=="pause") return {tasks:[hookTask(EndStalled,null)]};
    },
    async onYield(answer, api, ctx) {
      if (answer.stopReason !== "stop") return;
      const now = await current(api, ctx);
      if (!now) return;
      // The final answer isn't committed until AFTER onYield. Include it exactly once.
      const next = meter(reduce(now.log, answerEvent(answer, monitoring(now.log.state))), now.first);
      if (next?.status === "active") return { kind: "continue", continue: FOLLOW };
    },
  };
}

export default defineFacet(host => {
  const samples = collector();
  contribute(host, goal.id("logic"), self => {
    const settings = self.registry(SessionSettings);
    const harness = self.registry(SessionHarness);
    const openStore = () => harness.value;
    const read = history(legacyBoundary(goal.id("legacy"), openStore), samples.sink,
      process.env.HARNESS_PROJECTIONS === "off" ? undefined : goalPoints(openStore));
    const main = (id: ConversationId) => {
      const now = settings.value;
      return !!now?.known && !now.ended && now.main === conversationKey(id);
    };
    const tool = defineTool({
      name: "goal", direct: true, scope: "main", executionMode: "sequential",
      description: "Only start/replace (objective, optional milestones) or resume autonomy on request; potentially unlimited. " +
        "Main-answer budget survives resume. Optional repetition guard. Read status freely. Verify before complete; block if stuck.",
      parameters: obj({
        action: oneOf("status", "start", "pause", "resume", "clear", "complete", "block"),
        milestones: opt(Milestones), milestone: opt(int({ min: 1 })),
        guard:opt(GuardMode), objective: opt(str({ min: 1, max: 16000 })), tokens: opt(int({ min: 1, max: Number.MAX_SAFE_INTEGER })),
      }),
      structuredOutputSchema: obj({ goal: union([Reading, nul()]), note: opt(str()) }),
      async execute({ action, objective, tokens, guard, milestones, milestone }, api, ctx) {
        const id = api.conversationId;
        const open = harness.value;
        if (!open || !main(id)) throw invalid("args", "Goal is only available in the main conversation.");
        if (action === "start" ? !objective?.trim() : objective !== undefined)
          throw invalid("args", "Only start takes a non-empty objective.");
        if ((tokens !== undefined || guard !== undefined) && action !== "start" && action !== "resume")
          throw invalid("args", "Only start and resume take tokens or guard.");
        const titles = milestones?.map(title => title.trim());
        if (titles && (action !== "start" || titles.some(title => !title)))
          throw invalid("args", "Only start takes non-empty milestones.");
        if (milestone !== undefined && action !== "complete")
          throw invalid("args", "Only complete takes a milestone number.");
        const source = await open.durable.conversation(id, ctx);
        if (!source) throw invalid("args", "Conversation is not available.");
        const live = (await api.snapshot(LiveDoc, id, ctx))?.run;
        if (action !== "status") {
          const command: Command = action === "start" ? {
            kind: action, objective: objective!.trim(), budget: tokens ?? null,
            ...(titles ? { milestones: titles } : {}), ...(guard ? { guard } : {}),
          } : action === "complete" && milestone !== undefined ? { kind: action, milestone, first: live?.first }
            : action === "resume" ? { kind: action, ...(tokens?{budget:tokens}:{}), ...(guard?{guard}:{}) } : { kind: action };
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
        const result = { goal: reading(log, live?.first, api.now()), ...(note ? { note } : {}) };
        // The next reminder already carries the current step. Avoid repeating the
        // objective and coverage in the transcript; keep the full Code Mode result.
        if (log.state?.plan && !note && (action === "start" || action === "complete" || action === "resume")) {
          const { plan, status } = log.state;
          return { output: [{ type: "text" as const, text: `${status} · ${plan.ends.length}/${plan.titles.length}` }],
            structuredOutput: result };
        }
        return answered(result);
      },
    });
    self.contribute(HarnessPlugins, [defineExtension({
      ...{ [sampleKey]: samples.read }, name: goal.id("loop"), tasks:[EndStalled], tools: [tool, todo], hooks: [hook(GenerationTask, handlers(read, main))],
    })]);
  });

  serveChecklist(host);
  host.serve(GoalStatus, ({ conversation }, _principal, _admitted, self) => {
    const harness = self.registry(SessionHarness);
    const settings = self.registry(SessionSettings);
    const openStore = () => harness.value;
    const read = history(legacyBoundary(goal.id("legacy"), openStore), samples.sink,
      process.env.HARNESS_PROJECTIONS === "off" ? undefined : goalPoints(openStore));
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
        const sample = reading(log, live?.run?.first, Date.now());
        return sample && log.state?.plan ? { ...sample, plan: log.state.plan } : sample;
      },
    };
  }, { admit: admitBySessionAccess(GoalStatus) });
});
