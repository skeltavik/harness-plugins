import { type Context, contribute, defineFacet, bool, int, invalid, lit, obj, oneOf, opt, reportError, str, union } from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import {
  type Api, type CompactionHooks, CompactionTask, type ConversationId, defineExtension, type EntryId, type GenerationHooks,
  GenerationTask, hook, type HookApi, type Model, recordUsage, type Usage,
} from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, type OpenHarness, HarnessPlugins, type InterfaceHeld, SessionHarness, SessionSettings, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { compact } from "./plugin.ts";
import { remember, summaryStatus } from "./summary.ts";
import { automatic, type Cache, checked, estimate, foreground, official, project, type Route, sameRoute, threshold } from "./remote.ts";
import { legacyBoundary, type Boundary } from "../shared/legacy.ts";
import { collector, sampleKey, span, type Sink } from "../shared/metrics.ts";
import { CompactEntry, compactPoints, controls, type Settings } from "./settings.ts";

type Request = Pick<HookApi, "conversationId" | "models" | "agent">;
type Slot = {
  read: ReturnType<typeof controls>;
  current?: State;
  attempt?: { task: number; state: State; due: boolean; replayed?: boolean };
};
type State = {
  scope: string; account?: object; cache: Cache; head?: number; queued?: boolean;
  paused?: boolean; last: string;
};

type RecordSpend = (api: Request, model: Model<Api>, usage: Usage, ctx: Context) => Promise<void>;
export function hooks(session: () => SessionSettings | null | undefined, account: (provider: string) => object | undefined,
  open: () => OpenHarness | undefined, record?: RecordSpend, boundary?: Boundary, sink?:Sink) {
  const points=process.env.HARNESS_PROJECTIONS === "off" ? undefined : compactPoints(open);
  const readMain = controls(boundary,points,sink);
  const slots = new Map<ConversationId, Slot>();
  let previous: SessionSettings | undefined;

  function member(id: ConversationId) {
    const s = session();
    if (!s?.known || s.ended) return;
    // Only named subagents, never arbitrary branches or other task-owned conversations.
    const active = (key: ConversationId) => {
      const row = s.conversations.get(conversationKey(key));
      return row?.name && !row.archived;
    };
    const main = conversationId(s.main);
    if (previous !== s) {
      if (previous?.known && previous.main !== s.main) slots.clear();
      for (const key of slots.keys()) if (key !== main && !active(key)) slots.delete(key);
      previous = s;
    }
    if (id !== main && !active(id)) return;
    const choice = s.conversations.get(conversationKey(id))?.model ?? s.model;
    const ref = choice && account(choice.provider);
    const target = choice && ref ? { provider: choice.provider, id: choice.model, account: ref } : undefined;
    return { main, target };
  }

  async function resolve(api: Request, source: Pick<HookApi, "entries">, ctx: Context, control = false) {
    const id = api.conversationId;
    const agent = member(id);
    if (!agent) return;
    const { main } = agent;
    // Freeze legacy command interpretation even on unsupported providers. Only
    // an explicit main control needs settings there; no automatic replay.
    if (!agent.target && (!control || id !== main)) {
      slots.delete(id);
      if (id === main) await boundary?.(id, ctx);
      return;
    }
    let slot = slots.get(id);
    if (!slot) {
      slot = { read: id === main ? readMain : controls(undefined,points,sink) };
      slots.set(id, slot);
    }
    // Read policy from main, but keep the child's own reset and summary boundary.
    // Never use the main transcript as input to a subagent maintenance request.
    const local = await slot.read(id, source, ctx);
    let settings = local;
    if (id !== main) {
      const parent = await open()?.durable.conversation(main, ctx);
      if (!parent) return;
      const policy = await readMain(main, parent, ctx);
      settings = { ...local, enabled: policy.enabled, cap: policy.cap, reset: policy.reset };
    }
    const ref = agent.target && (await api.agent(ctx)).model;
    const current = member(id);
    if (current?.main !== main || slots.get(id) !== slot) return;
    const { target } = current;
    const model = target && ref?.provider === target.provider && ref.modelId === target.id
      ? api.models.getModel(target.provider, target.id) : undefined;
    const eligible = model && official(model) ? model : undefined;
    const scope = JSON.stringify([local.reset, settings.reset, target?.provider, eligible?.id, eligible?.baseUrl]);
    if (!slot.current || slot.current.scope !== scope || slot.current.account !== target?.account) {
      slot.current = { scope, account: target?.account, cache: {}, last: "No checkpoint yet" };
    }
    const state = slot.current;
    if (settings.head !== state.head) {
      state.head = settings.head;
      state.cache.prefix = undefined;
      if (state.cache.boundary?.kept !== settings.kept) state.cache.boundary = undefined;
    }
    if (!target || !eligible) return { settings, state, slot };
    const valid = () => {
      const now = member(id)?.target;
      return slots.get(id)?.current === state && now?.account === target.account &&
        now.provider === target.provider && now.id === target.id;
    };
    let signal: AbortSignal | undefined;
    const route: Route = {
      model: eligible, valid, models: api.models,
      // No timeout or parent listener on the normal non-maintenance path.
      get signal() {
        return signal ??= AbortSignal.any([AbortSignal.timeout(120000), ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
      },
      record: record && (usage => record(api, eligible, usage, ctx)),
    };
    return { route, settings, state, slot };
  }

  const generation: Partial<GenerationHooks> = {
    async beforeRequest({ messages }, api, ctx) {
      const prior = slots.get(api.conversationId);
      if (prior) prior.attempt = undefined;
      const resolved = await resolve(api, api, ctx);
      if (!resolved) return;
      const { state, settings, route } = resolved;
      const limit = route && threshold(route.model.contextWindow, settings.cap);
      if (route && settings.enabled && !state.paused && limit)
        resolved.slot.attempt = { task: api.taskId, state, due: estimate(messages) >= limit };
    },
    async beforeProviderRequest({ payload, model }, api, ctx) {
      const pending = slots.get(api.conversationId)?.attempt;
      if (!pending || pending.task !== api.taskId) return;
      // With nothing queued, due or reusable, don't re-read agent and policy
      // or walk the provider payload. Revalidate every real maintenance attempt.
      const { queued, cache } = pending.state;
      if (!pending.due && !queued && !cache.prefix && !cache.boundary) return;
      const r = await resolve(api, api, ctx);
      if (!r?.route || r.state !== pending.state || !r.settings.enabled || r.state.paused || !sameRoute(r.route, model)) return;
      const body = checked(payload, model.id);
      if (!body) return;
      const { state, route } = r;
      const manual = state.queued;
      if (manual) state.queued = undefined;
      try {
        if (manual || pending.due) {
          pending.due = false;
          const cp = await foreground(route, body.input, state.cache);
          if (!sameRoute(route, model)) return;
          if (cp) {
            state.cache.prefix = cp.saved;
            state.last = "Remote V2 applied";
            pending.replayed = true;
            return { payload: { ...body, input: cp.wire } };
          }
          state.last = "No new checkpoint; retaining current context";
        }
        const input = project(body.input, state.cache);
        if (input === body.input) return;
        pending.replayed = true;
        span(sink,"compact.reuse")("ok");
        state.last = "Checkpoint reused";
        return { payload: { ...body, input } };
      } catch {
        if (route.valid() && !route.signal.aborted) pause(state);
        return;
      }
    },
    afterResponse(message, api) {
      const slot = slots.get(api.conversationId);
      if (slot?.attempt?.task !== api.taskId) return;
      if (slot.attempt.replayed && message.stopReason === "error") pause(slot.attempt.state);
      slot.attempt = undefined;
    },
  };

  const compaction: Partial<CompactionHooks> = {
    async beforeCompact(cut, api, ctx) {
      if (cut.reason === "manual" || cut.instructions || !cut.messages.length) return;
      const resolved = await resolve(api, api, ctx);
      if (!resolved?.route || !resolved.settings.enabled || resolved.state.paused) return;
      const { state, route } = resolved;
      try {
        const result = await automatic(route, cut.messages, state.cache);
        if (!route.valid() || ctx.abortSignal?.aborted) return { kind: "decline" };
        if (result) {
          const store = open()?.durable;
          if (store) {
            try {
              await remember(store, api, cut.firstKept, result.summary, ctx);
            } catch (error) {
              // Missing provenance must not discard an otherwise valid checkpoint.
              if (!ctx.abortSignal?.aborted) reportError("Codex Compact: recording handoff", error);
            }
            if (!route.valid() || ctx.abortSignal?.aborted) return { kind: "decline" };
          }
          state.cache.boundary = { kept: cut.firstKept, saved: result.saved };
          state.last = "Remote V2 handoff";
          return { kind: "summary", summary: result.summary };
        }
      } catch {
        if (!route.valid() || ctx.abortSignal?.aborted) return { kind: "decline" };
      }
      pause(state);
      // No custom decision: let Durable perform its normal summarization and recovery.
      return;
    },
  };
  function control() {
    return defineTool({
      name: "codex_compact", direct: true, scope: "main", executionMode: "sequential",
      description: "Codex OAuth Remote V2 (uses quota). Main status: latest committed summary or summaryId; unverified ≠ native. " +
        "Only change settings or request maintenance when asked. Main v2 queues one attempt next eligible request. Main + subagents: on/off detach checkpoints, " +
        "threshold takes tokens ≥1024 or auto (90%), reset clears cache and unpauses without changing settings.",
      parameters: obj({
        action: oneOf("status", "on", "off", "threshold", "v2", "reset"),
        summaryId: opt(int({ min: 1, max: Number.MAX_SAFE_INTEGER })),
        tokens: opt(union([lit("auto"), int({ min: 1024, max: Number.MAX_SAFE_INTEGER })])),
      }),
      structuredOutputSchema: obj({
        mode: str(), enabled: bool(), threshold: opt(int()), cap: opt(int()), checkpoint: bool(),
        nextV2: bool(), last: str(), summaryId: opt(int()), summarySource: opt(oneOf("codex-v2", "unverified")),
        summaryReason: opt(oneOf("threshold", "overflow", "manual")),
      }),
      async execute({ action, tokens, summaryId }, api, ctx) {
        const id = api.conversationId;
        if (member(id)?.main !== id) throw invalid("args", "Manage Codex Compact from the main conversation.");
        if ((action === "threshold") !== (tokens !== undefined))
          throw invalid("args", "Only threshold takes tokens: auto or an integer of at least 1024.");
        if (summaryId !== undefined && action !== "status")
          throw invalid("args", "Only status takes summaryId.");
        const store = open()?.durable;
        const source = await store?.conversation(id, ctx);
        if (!store || !source) throw invalid("args", "Conversation is not available.");
        if (action !== "status" && action !== "v2") {
          const data = action === "threshold" ? { action, tokens: tokens! } as const : { action } as const;
          await api.commit(async tx => {
            if (member(id)?.main !== id) throw invalid("args", "Main conversation changed.");
            await tx.appendEntry(CompactEntry, id, { data });
          }, ctx);
          if (action !== "threshold") slots.clear();
        }
        const result = await resolve(api, source, ctx, true);
        if (!result) throw invalid("args", "Conversation is not available.");
        const { settings, state, route } = result;
        const limit = route && threshold(route.model.contextWindow, settings.cap);
        if (action === "v2" && settings.enabled && !state.paused && limit) state.queued = true;
        const entry = summaryId ?? settings.head;
        const summary = action === "status" && entry !== undefined
          ? await summaryStatus(store, source, entry as EntryId, ctx) : {};
        return answered({ ...status(settings, state, route?.model, limit), ...summary });
      },
    });
  }
  return { generation, compaction, control };
}

function pause(state: State) {
  state.paused = true;
  state.cache = {};
  state.queued = undefined;
  state.last = "Checkpoint failed; using Roam. Use codex_compact with action reset to retry.";
}

function status(s: Settings, state: State, model?: Model<Api>, limit?: number) {
  const mode = !s.enabled ? "off" : !model || !limit ? "unavailable on this provider" : state.paused ? "paused" : "on";
  return { mode, enabled: s.enabled, ...(limit ? { threshold: limit } : {}), ...(s.cap ? { cap: s.cap } : {}),
    checkpoint: !!(state.cache.prefix || state.cache.boundary), nextV2: !!state.queued, last: state.last };
}

export default defineFacet((host, self) => {
  let accounts: readonly InterfaceHeld<typeof ModelProvider>[] = [];
  thingHarness(self, ModelProvider, things => {
    accounts = things.filter(t => t.kind === "pi.providers.openai-codex" && t.granted.has("use"));
    return {};
  });
  contribute(host, compact.id("logic"), part => {
    const session = part.registry(SessionSettings);
    const harness = part.registry(SessionHarness);
    const openHarness = () => harness.value;
    const samples = collector();
    const { generation, compaction, control } = hooks(() => session.value, provider => {
      const row = accounts.find(t => t.thing === provider);
      if (!row || row.ref.state.value.kind !== "live" || !row.ref.authorize) return;
      const info = row.ref.info.value;
      if (info.status !== "signedIn" || info.method !== "oauth" || info.providerType !== "openai-codex") return;
      return row.ref;
    }, openHarness, async (api, model, usage, ctx) => {
      span(samples.sink,"compact.maintenance")("ok",1,usage);
      const open = harness.value;
      if (!open || open.closing || ctx.abortSignal?.aborted) return;
      try {
        await open.durable.commit(tx =>
          recordUsage(tx, api.conversationId, "models", model.provider + "/" + model.id, usage), ctx);
      } catch (error) {
        if (!ctx.abortSignal?.aborted) reportError("Codex Compact: recording maintenance usage", error);
      }
    }, legacyBoundary(compact.id("legacy"), openHarness), samples.sink);
    part.contribute(HarnessPlugins, [defineExtension({ ...{ [sampleKey]: samples.read }, name: compact.id("v2"), tools: [control()],
      hooks: [hook(GenerationTask, generation), hook(CompactionTask, compaction)] })]);
  });
});
