import { type Context, contribute, defineFacet, reportError } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider } from "@earendil-works/pi-roam/v1/providers";
import {
  type Api, type CompactionHooks, CompactionTask, defineExtension, type GenerationHooks,
  GenerationTask, hook, type HookApi, LiveDoc, type Model, recordUsage, type Usage,
} from "@earendil-works/pi-roam/v1/worker";
import { HarnessPlugins, type InterfaceHeld, SessionHarness, SessionSettings, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { compact } from "./plugin.ts";
import { automatic, type Cache, checked, estimate, foreground, official, project, type Route, sameRoute, threshold } from "./remote.ts";
import { controls, help, type Settings } from "./settings.ts";

type Target = { provider: string; id: string; account: object };
type Selected = (api: HookApi) => Target | undefined;
type State = {
  scope: string; account?: object; cache: Cache; head?: number; queued?: number; handled?: number;
  paused?: boolean; last: string;
};

type RecordSpend = (api: HookApi, model: Model<Api>, usage: Usage, ctx: Context) => Promise<void>;
export function hooks(main: (api: HookApi) => boolean, selected: Selected, record?: RecordSpend) {
  const read = controls();
  let current: State | undefined;
  let attempt: { task: number; state: State; due: boolean; command: boolean; replayed?: boolean } | undefined;

  async function resolve(api: HookApi, ctx: Context) {
    if (!main(api)) return;
    const settings = await read(api, ctx);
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
      const resolved = await resolve(api, ctx);
      if (!resolved) return;
      const { state, settings, route } = resolved;
      const cmd = settings.command;
      const run = cmd && (await api.snapshot(LiveDoc, api.conversationId, ctx))?.run;
      const control = cmd && run?.first && cmd.id >= run.first ? cmd : undefined;
      const limit = route && threshold(route.model.contextWindow, settings.cap);
      const enabled = !!(route && settings.enabled && !state.paused && limit);
      if (enabled) attempt = { task: api.taskId, state, command: !!control, due: !control && estimate(messages) >= limit! };
      if (!control) return;
      if (control.value === "v2" && enabled && state.handled !== control.id) {
        state.queued = control.id;
        state.handled = control.id;
      }
      const content = control.value === "invalid" ? help : status(settings, state, route?.model, limit);
      return { messages: [...messages, { role: "user", timestamp: api.now(),
        content: '<sender kind="plugin" name="Codex Compact"/>\nControl only. Report this status briefly in the user’s language. Do not execute tasks or call tools. ' + content }] };
    },
    async beforeProviderRequest({ payload, model }, api, ctx) {
      const pending = attempt;
      if (!pending || pending.task !== api.taskId || pending.command) return;
      const r = await resolve(api, ctx);
      if (!r?.route || r.state !== pending.state || !r.settings.enabled || r.state.paused || !sameRoute(r.route, model)) return;
      const body = checked(payload, model.id);
      if (!body) return;
      const { state, route, settings } = r;
      const manual = !!state.queued && (settings.person ?? 0) > state.queued;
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
      const resolved = await resolve(api, ctx);
      if (!resolved?.route || !resolved.settings.enabled || resolved.state.paused) return;
      const { state, route } = resolved;
      try {
        const result = await automatic(route, cut.messages, state.cache);
        if (!route.valid() || ctx.abortSignal?.aborted) return { kind: "decline" };
        if (result) {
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
  return { generation, compaction };
}

function pause(state: State) {
  state.paused = true;
  state.cache = {};
  state.queued = undefined;
  state.last = "Checkpoint failed; using Roam. Run /codex-compact reset to retry.";
}

function status(s: Settings, state: State, model?: Model<Api>, limit?: number) {
  const mode = !s.enabled ? "off" : !model || !limit ? "unavailable on this provider" : state.paused ? "paused" : "on";
  return JSON.stringify({ mode, threshold: limit, checkpoint: !!(state.cache.prefix || state.cache.boundary),
    nextV2: !!state.queued, last: state.last });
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
    const main = (api: HookApi) => {
      const s = session.value;
      return !!s?.known && !s.ended && s.main === conversationKey(api.conversationId);
    };
    const { generation, compaction } = hooks(main, () => {
      const s = session.value;
      if (!s?.known || !s.model || s.ended) return;
      const { provider, model: id } = s.model;
      const row = accounts.find(t => t.thing === provider);
      if (!row || row.ref.state.value.kind !== "live" || !row.ref.authorize) return;
      const info = row.ref.info.value;
      if (info.status !== "signedIn" || info.method !== "oauth" || info.providerType !== "openai-codex") return;
      return { provider, id, account: row.ref };
    }, async (api, model, usage, ctx) => {
      const open = harness.value;
      if (!open || open.closing || ctx.abortSignal?.aborted) return;
      try {
        await open.durable.commit(tx =>
          recordUsage(tx, api.conversationId, "models", model.provider + "/" + model.id, usage), ctx);
      } catch (error) {
        if (!ctx.abortSignal?.aborted) reportError("Codex Compact: recording maintenance usage", error);
      }
    });
    part.contribute(HarnessPlugins, [defineExtension({ name: compact.id("v2"),
      hooks: [hook(GenerationTask, generation), hook(CompactionTask, compaction)] })]);
  });
});
