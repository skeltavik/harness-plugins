import { type Context, contribute, defineFacet, bool, int, invalid, lit, obj, oneOf, opt, reportError, str, union } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import {
  type Api, type CompactionHooks, CompactionTask, defineExtension, type EntryId, type GenerationHooks,
  GenerationTask, hook, type HookApi, type Model, recordUsage, type Usage,
} from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, type OpenHarness, HarnessPlugins, type InterfaceHeld, SessionHarness, SessionSettings, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { compact } from "./plugin.ts";
import { remember, summaryStatus } from "./summary.ts";
import { automatic, type Cache, checked, estimate, foreground, official, project, type Route, sameRoute, threshold } from "./remote.ts";
import { legacyBoundary, type Boundary } from "../shared/legacy.ts";
import { CompactEntry, controls, type Settings } from "./settings.ts";

type Target = { provider: string; id: string; account: object };
type Request = Pick<HookApi, "conversationId" | "models" | "agent">;
type Selected = (api: Request) => Target | undefined;
type State = {
  scope: string; account?: object; cache: Cache; head?: number; queued?: boolean;
  paused?: boolean; last: string;
};

type RecordSpend = (api: Request, model: Model<Api>, usage: Usage, ctx: Context) => Promise<void>;
export function hooks(main: (api: Request) => boolean, selected: Selected, open: () => OpenHarness | undefined,
  record?: RecordSpend, boundary?: Boundary) {
  const read = controls(boundary);
  let current: State | undefined;
  let attempt: { task: number; state: State; due: boolean; replayed?: boolean } | undefined;

  async function resolve(api: Request, source: Pick<HookApi, "entries">, ctx: Context) {
    if (!main(api)) return;
    const settings = await read(api.conversationId, source, ctx);
    const target = selected(api);
    const ref = (await api.agent(ctx)).model;
    const model = target && ref?.provider === target.provider && ref.modelId === target.id
      ? api.models.getModel(target.provider, target.id) : undefined;
    const eligible = model && official(model) ? model : undefined;
    const scope = JSON.stringify([api.conversationId, settings.reset, target?.provider, eligible?.id, eligible?.baseUrl]);
    if (!current || current.scope !== scope || current.account !== target?.account) {
      current = { scope, account: target?.account, cache: {}, last: "No checkpoint yet" };
    }
    const state = current;
    if (settings.head !== state.head) {
      state.head = settings.head;
      state.cache.prefix = undefined;
      if (state.cache.boundary?.kept !== settings.kept) state.cache.boundary = undefined;
    }
    if (!target || !eligible) return { settings, state };
    const valid = () => {
      const now = selected(api);
      return main(api) && current === state && now?.account === target.account &&
        now.provider === target.provider && now.id === target.id;
    };
    const signal = AbortSignal.any([AbortSignal.timeout(120000), ...(ctx.abortSignal ? [ctx.abortSignal] : [])]);
    const route: Route = {
      model: eligible, valid, models: api.models, signal,
      record: record && (usage => record(api, eligible, usage, ctx)),
    };
    return { route, settings, state };
  }

  const generation: Partial<GenerationHooks> = {
    async beforeRequest({ messages }, api, ctx) {
      if (!main(api)) return;
      attempt = undefined;
      const resolved = await resolve(api, api, ctx);
      if (!resolved) return;
      const { state, settings, route } = resolved;
      const limit = route && threshold(route.model.contextWindow, settings.cap);
      if (route && settings.enabled && !state.paused && limit)
        attempt = { task: api.taskId, state, due: estimate(messages) >= limit };
    },
    async beforeProviderRequest({ payload, model }, api, ctx) {
      const pending = attempt;
      if (!pending || pending.task !== api.taskId) return;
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
        state.last = "Checkpoint reused";
        return { payload: { ...body, input } };
      } catch {
        if (route.valid() && !route.signal.aborted) pause(state);
        return;
      }
    },
    afterResponse(message, api) {
      if (attempt?.task !== api.taskId) return;
      if (attempt.replayed && message.stopReason === "error") pause(attempt.state);
      attempt = undefined;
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
      description: "Inspect or manage Remote V2 checkpoints in the main conversation. Read status freely. " +
        "Status checks the latest committed summary or a specific summaryId; unverified does not imply native. " +
        "Only change settings or request maintenance when asked. on/off detach checkpoints. " +
        "threshold needs tokens (integer >=1024 or auto for 90%). reset clears cached state and unpauses, " +
        "preserving settings. v2 queues one attempt before the next eligible request, not an immediate result. " +
        "Only built-in Codex OAuth; maintenance uses quota.",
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
        if (!main(api)) throw invalid("args", "Codex Compact is only available in the main conversation.");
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
            if (!main(api)) throw invalid("args", "Main conversation changed.");
            await tx.appendEntry(CompactEntry, id, { data });
          }, ctx);
        }
        const result = await resolve(api, source, ctx);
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
    const main = (api: Request) => {
      const s = session.value;
      return !!s?.known && !s.ended && s.main === conversationKey(api.conversationId);
    };
    const openHarness = () => harness.value;
    const { generation, compaction, control } = hooks(main, () => {
      const s = session.value;
      if (!s?.known || !s.model || s.ended) return;
      const { provider, model: id } = s.model;
      const row = accounts.find(t => t.thing === provider);
      if (!row || row.ref.state.value.kind !== "live" || !row.ref.authorize) return;
      const info = row.ref.info.value;
      if (info.status !== "signedIn" || info.method !== "oauth" || info.providerType !== "openai-codex") return;
      return { provider, id, account: row.ref };
    }, openHarness, async (api, model, usage, ctx) => {
      const open = harness.value;
      if (!open || open.closing || ctx.abortSignal?.aborted) return;
      try {
        await open.durable.commit(tx =>
          recordUsage(tx, api.conversationId, "models", model.provider + "/" + model.id, usage), ctx);
      } catch (error) {
        if (!ctx.abortSignal?.aborted) reportError("Codex Compact: recording maintenance usage", error);
      }
    }, legacyBoundary(compact.id("legacy"), openHarness));
    part.contribute(HarnessPlugins, [defineExtension({ name: compact.id("v2"), tools: [control()],
      hooks: [hook(GenerationTask, generation), hook(CompactionTask, compaction)] })]);
  });
});
