import { DEFAULT_COMPACTION_SETTINGS, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Capture, fingerprint, items, object, replay, type Item, type Saved } from './protocol.ts';
import { automatic, CHECKPOINT, MAX_INPUT, nativeFits, pin, replayBoundary, requestV2 } from './automatic.ts';

const SETTINGS = 'codex-compact/settings-v1';
const WINDOW_FRACTION = 0.9;
const MIN_THRESHOLD = 1024;
const USAGE = 'status | on | off | threshold <auto|tokens> | v2 | reset';

function eligible(ctx: ExtensionContext) {
  const m = ctx.model;
  return m?.provider === 'openai-codex' && m.api === 'openai-codex-responses' &&
    /^https:\/\/chatgpt\.com\/backend-api(?:\/codex(?:\/responses)?)?\/?$/.test(m.baseUrl) && ctx.modelRegistry.isUsingOAuth(m);
}

function state(ctx: ExtensionContext, pi: ExtensionAPI) {
  let settings: { enabled: boolean; threshold?: number } = { enabled: true };
  let saved: Saved | undefined;
  let boundary: Saved | undefined;
  let gotSettings = false, gotCheckpoint = false;
  const branch = ctx.sessionManager.getBranch();
  for (let i = branch.length - 1; i >= 0; i--) {
    const e = branch[i];
    if (e.type === 'model_change') gotCheckpoint = true;
    if (!gotCheckpoint && e.type === 'compaction') {
      gotCheckpoint = true;
      const cp = e.fromHook && object(e.details) && e.details[CHECKPOINT];
      if (object(cp) && cp.model === ctx.model?.id && cp.mode === 'v2') boundary = cp as Saved;
    }
    if (e.type !== 'custom') continue;
    if (!gotSettings && e.customType === SETTINGS && object(e.data)) {
      const { enabled, threshold } = e.data;
      if (typeof enabled === 'boolean' && (threshold === undefined ||
          (typeof threshold === 'number' && Number.isSafeInteger(threshold) && threshold >= MIN_THRESHOLD))) {
        settings = { enabled, threshold };
        gotSettings = true;
      }
    }
    if (!gotCheckpoint && e.customType === CHECKPOINT) {
      gotCheckpoint = true;
      if (object(e.data) && e.data.model === ctx.model?.id && ['inline', 'v2'].includes(String(e.data.mode))) saved = e.data as Saved;
    }
    if (gotSettings && gotCheckpoint) break;
  }
  // Pi counts the pre-checkpoint usage plus tool results until the next response.
  // Leave headroom below Pi's own trigger, not just below the model's window.
  const window = ctx.model?.contextWindow ?? 0;
  const host = pi.getSettings?.();
  const config = host?.compaction;
  const override = config?.modelOverrides?.[`${ctx.model?.provider}/${ctx.model?.id}`];
  const reserve = !host || config?.enabled === false ? 0 :
    override?.reserveTokens ?? config?.reserveTokens ?? DEFAULT_COMPACTION_SETTINGS.reserveTokens;
  const usable = window - reserve;
  // Even an unusably small host budget must not disable existing checkpoint replay.
  const budget = usable * WINDOW_FRACTION >= MIN_THRESHOLD ? usable : window;
  const limit = Number.isSafeInteger(window) ? Math.floor(budget * WINDOW_FRACTION) : 0;
  const threshold = Math.min(settings.threshold ?? limit, limit);
  return { settings, threshold: threshold >= MIN_THRESHOLD ? threshold : undefined, saved, boundary, budget };
}

type Pending = { model: string; input: Item[]; capture: Capture; v2?: Saved };

export default function codexCompact(pi: ExtensionAPI) {
  let pending: Pending | undefined;
  let hiddenTools: readonly string[] = [];
  let nextV2 = false;
  let paused = false;
  let inTurn = false;
  let last = 'No requests yet';
  let maintenance = '';

  pi.registerCommand('codex-compact', {
    description: `OpenAI inline compaction: ${USAGE}`,
    async handler(args, ctx) {
      const cmd = args.trim();
      const { settings } = state(ctx, pi);
      if (cmd && cmd !== 'status' && !ctx.isIdle()) return ctx.ui.notify('Wait for the current turn to finish.', 'warning');
      if (cmd === 'on' || cmd === 'off') {
        pi.appendEntry(SETTINGS, { ...settings, enabled: cmd === 'on' });
        paused = nextV2 = false;
      } else if (cmd === 'reset') {
        pi.appendEntry(CHECKPOINT, null);
        paused = nextV2 = false;
        last = 'Checkpoint detached';
        maintenance = '';
      } else if (cmd === 'threshold auto') {
        pi.appendEntry(SETTINGS, { enabled: settings.enabled });
      } else if (/^threshold \d+$/.test(cmd)) {
        const threshold = Number(cmd.split(' ')[1]);
        if (!Number.isSafeInteger(threshold) || threshold < MIN_THRESHOLD) return ctx.ui.notify(`Minimum: ${MIN_THRESHOLD} tokens.`, 'warning');
        pi.appendEntry(SETTINGS, { ...settings, threshold });
      } else if (cmd === 'v2') {
        if (!eligible(ctx) || !settings.enabled || paused) return ctx.ui.notify('Select the official Codex OAuth provider and run /codex-compact on first.', 'warning');
        nextV2 = true;
        return ctx.ui.notify('Remote V2 scheduled for your next message (one extra request).', 'info');
      } else if (cmd && cmd !== 'status') {
        return ctx.ui.notify(`/codex-compact ${USAGE}`, 'warning');
      }
      const s = state(ctx, pi);
      const status = !eligible(ctx) ? 'unavailable on this provider' : !s.settings.enabled ? 'off' : paused ? 'paused' : 'on';
      const base = s.budget === ctx.model?.contextWindow ? '' : ` of Pi limit ${s.budget}`;
      const mode = s.settings.threshold === undefined ? `auto, ${WINDOW_FRACTION * 100}%${base}` : 'manual cap';
      const threshold = s.threshold ? `${s.threshold} tokens (${mode})` : 'unavailable context window';
      ctx.ui.notify(`OpenAI inline: ${status} · ${threshold} · checkpoint: ${s.saved?.mode ?? (s.boundary ? 'automatic V2' : 'none')}${nextV2 ? ' · V2 scheduled' : ''}\n${last}${maintenance ? `\n${maintenance}` : ''}`, 'info');
    },
  });

  pi.on('before_agent_start', event => { hiddenTools = event.systemPromptOptions.hiddenTools; });
  pi.on('session_start', () => {
    hiddenTools = [];
    pending = undefined;
    nextV2 = paused = inTurn = false;
    last = 'No requests yet';
    maintenance = '';
  });
  pi.on('turn_start', () => { inTurn = true; pending = undefined; });
  pi.on('agent_end', () => { inTurn = false; pending = undefined; });
  pi.on('model_select', () => { pending = undefined; nextV2 = false; });
  pi.on('session_tree', () => { pending = undefined; nextV2 = false; });

  pi.on('session_before_compact', async (event, ctx) => {
    if (event.reason === 'manual' || event.signal.aborted || paused || !eligible(ctx)) return;
    const { settings, boundary } = state(ctx, pi);
    if (!settings.enabled) return;
    const valid = pin(ctx);
    let stage = 'preparing history';
    try {
      const compaction = await automatic(event, ctx, boundary, hiddenTools, valid, step => { stage = step; });
      if (compaction) {
        maintenance = 'Automatic V2 handoff prepared';
        return { compaction };
      }
    } catch {
      // Pi can still recover if the original route and input are safe.
    }
    if (!event.signal.aborted) {
      const reason = valid() ? stage : 'model or session changed';
      const failure = `Automatic V2 unavailable (${event.reason}: ${reason})`;
      if (!valid() || !nativeFits(event, ctx)) {
        maintenance = `${failure}; unsafe Pi fallback blocked. Use a short handoff in a fresh session if needed.`;
        ctx.ui.notify(maintenance, 'warning');
        return { cancel: true };
      }
      maintenance = `${failure}; falling back to Pi`;
      ctx.ui.notify(maintenance, 'warning');
    }
  });

  pi.on('before_provider_request', async ({ payload }, ctx) => {
    pending = undefined;
    if (!inTurn || paused || !eligible(ctx) || !object(payload) || payload.model !== ctx.model!.id ||
        payload.store !== false || payload.stream !== true || payload.previous_response_id || payload.context_management ||
        !items(payload.input) || payload.input.some(i => i.type === 'compaction' || i.type === 'compaction_trigger')) return;
    const { saved, boundary, threshold, settings } = state(ctx, pi);
    if (!settings.enabled || threshold === undefined) return;
    const input = payload.input;
    let projected: Item[] | undefined;
    try {
      projected = saved ? replay(saved, input) : boundary && replayBoundary(boundary, input);
      fingerprint(projected ?? input, MAX_INPUT);
    } catch {
      ctx.abort();
      last = 'Oversized Codex context blocked. Compact or start a fresh session.';
      ctx.ui.notify(last, 'warning');
      return;
    }
    let wire = projected ?? input;
    const current: Pending = { model: ctx.model!.id, input, capture: new Capture() };
    last = projected ? `Checkpoint reused (${input.length} → ${wire.length} items)` :
      saved || boundary ? 'Prefix changed; using full Pi context' : 'Using full Pi context';
    if (nextV2) {
      nextV2 = false;
      const valid = pin(ctx);
      // Do not swallow the new question or split a tool exchange.
      if (wire.at(-1)?.role === 'user' && wire.slice(0, -1).some(i => i.role === 'assistant' || i.type === 'function_call_output')) {
        try {
          const timeout = AbortSignal.timeout(120_000);
          const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeout]) : timeout;
          const remote = await requestV2(ctx, [], signal, () => ({ ...payload, input: wire.slice(0, -1) }), valid);
          const cp = remote?.capture.save(current.model, input.slice(0, -1), 'v2');
          const compact = cp && replay(cp, input);
          if (compact) {
            fingerprint(compact, MAX_INPUT);
            wire = compact;
            current.v2 = cp;
            last = 'Remote V2 applied';
          } else if (!ctx.signal?.aborted) ctx.ui.notify('No valid V2 checkpoint. Keeping the current context.', 'warning');
        } catch {
          if (!ctx.signal?.aborted) ctx.ui.notify('V2 request failed. Keeping the current context.', 'warning');
        }
      } else ctx.ui.notify('No completed exchange for V2. Inline compaction remains active.', 'warning');
      if (!valid()) { ctx.abort(); return; }
    }
    pending = current;
    return { ...payload, input: wire, context_management: [{ type: 'compaction', compact_threshold: threshold }] };
  });

  pi.on('provider_stream_event', e => {
    if (pending && e.provider === 'openai-codex' && e.api === 'openai-codex-responses' && e.model === pending.model) {
      pending.capture.observe(e.data);
    }
  });

  pi.on('turn_end', (e, ctx) => {
    const turn = pending;
    pending = undefined;
    inTurn = false;
    if (!turn || !eligible(ctx) || turn.model !== ctx.model!.id || e.message.role !== 'assistant') return;
    if (e.outcome !== 'completed' || !['stop', 'toolUse'].includes(e.message.stopReason)) {
      if (e.message.stopReason === 'error' && /context_management|compact_threshold|compaction|encrypted.content/i.test(e.message.errorMessage ?? '')) {
        paused = true;
        ctx.ui.notify('OpenAI rejected compaction. Paused; retry with Pi context. Run /codex-compact reset to resume.', 'warning');
      }
      return;
    }
    const cp = turn.capture.save(turn.model, turn.input, 'inline') ?? turn.v2;
    if (!cp) return;
    last += ` · ${cp.mode} checkpoint saved`;
    return { entries: [...e.entries, { type: 'custom' as const, customType: CHECKPOINT, data: cp }] };
  });
}
