import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { Type } from 'typebox';
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Codex } from '../providers/codex.ts';
import { Patches } from '../workers/patch.ts';
import { Controller } from '../work/controller.ts';
import { Artifacts } from '../context/bounds.ts';
import { compactText, preview, project } from '../context/projection.ts';
import type { Job } from '../work/execution.ts';

const marker = 'rook/run-v1';
const key = (value: string) => createHash('sha256').update(value).digest('hex');
export function source(ctx: ExtensionContext): Job['source'] {
  return {
    streamSimple: (...args) => ctx.modelRegistry.streamSimple(...args),
    completeSimple: (...args) => ctx.modelRegistry.streamSimple(...args).result(),
  };
}
export function attach(pi: ExtensionAPI, profile = getAgentDir(), transport = source) {
  const codex = new Codex();
  let controller: Controller | undefined;
  let artifacts: Artifacts | undefined;
  let failed = false;
  let hidden = new Set<string>();
  const current = () => {
    if (!controller) throw Error('Rook is not initialized');
    return controller;
  };
  function render(ctx: ExtensionContext) {
    const r = controller?.state;
    ctx.ui.setStatus(
      'rook',
      failed
        ? 'Rook: recovery blocked'
        : r
          ? 'Rook ' +
            r.phase +
            ' · ' +
            r.tasks.filter((t) => t.evidence).length +
            '/' +
            r.tasks.length +
            ' · ' +
            r.used +
            ' tokens'
          : 'Rook idle',
    );
  }
  async function restore(ctx: ExtensionContext, tree = false) {
    await controller?.close();
    controller = undefined;
    const dir = join(profile, 'rook', key(ctx.cwd));
    codex.reset();
    controller = new Controller(dir, ctx.cwd);
    artifacts = new Artifacts(join(dir, 'artifacts', key(ctx.sessionManager.getSessionId())));
    hidden = new Set();
    failed = false;
    const link = ctx.sessionManager
      .getBranch()
      .findLast((e) => e.type === 'custom' && e.customType === marker);
    if (tree) pi.appendEntry(marker, { session: ctx.sessionManager.getSessionId(), id: null });
    if (!tree && link?.type === 'custom') {
      const data = link.data as { session: string; id: string };
      if (data?.session === ctx.sessionManager.getSessionId() && typeof data.id === 'string')
        controller.restore(data.id);
    }
    render(ctx);
  }
  pi.on('session_start', (_, ctx) => restore(ctx));
  pi.on('session_tree', (_, ctx) => restore(ctx, true));
  pi.on('session_shutdown', async () => {
    await controller?.close();
    controller = undefined;
  });
  pi.on('before_agent_start', (e) => {
    hidden = new Set(e.systemPromptOptions.hiddenTools);
  });
  pi.on('context_with_system', (e) => ({ messages: project(e.messages, hidden) }));
  pi.on('session_before_compact', async (e, ctx) => {
    try {
      const remote = await codex.compact(e, ctx, hidden).catch(() => undefined);
      if (remote) return remote;
      return await compactText(e, ctx, controller?.state);
    } catch {
      ctx.ui.notify('Rook could not produce a bounded handoff. Inspect /rook status.', 'warning');
      return { cancel: true };
    }
  });
  pi.on('session_compact', (_, ctx) => {
    failed = false;
    render(ctx);
  });
  pi.on('session_compact_failed', (_, ctx) => {
    failed = true;
    if (controller?.state?.phase === 'running')
      controller.apply({ type: 'block', reason: 'Compaction failed' });
    render(ctx);
  });
  pi.on('turn_start', () => codex.start());
  pi.on('turn_end', (e, ctx) => codex.finish(e, ctx));
  pi.on('agent_end', () => codex.end());
  pi.on('model_select', () => codex.reset());
  pi.on('provider_stream_event', (e) => codex.observe(e.provider, e.model, e.data));
  pi.on('before_provider_request', ({ payload }, ctx) => {
    if (failed) {
      ctx.abort();
      return;
    }
    try {
      return codex.prepare(payload, ctx);
    } catch {
      failed = true;
      ctx.abort();
      ctx.ui.notify('Checkpoint mismatch or oversized request. Use /compact or a fresh session.', 'error');
    }
  });
  pi.on('agent_settled', (event, ctx) => {
    if (event.aborted && controller?.state?.phase === 'running')
      controller.apply({ type: 'pause', reason: 'Aborted' });
    render(ctx);
  });
  pi.on('tool_result', (e) => {
    if (!artifacts || e.parentToolCallId || e.toolName === 'read_artifact') return;
    try {
      const content = preview(e.content, artifacts);
      if (content.some((c, i) => c !== e.content[i])) return { content, details: { bounded: true } };
    } catch {
      return {
        content: [
          { type: 'text', text: 'Output too large or local artifact unavailable; request a smaller range.' },
        ],
        isError: true,
        details: { bounded: true },
      };
    }
  });
  pi.registerTool({
    name: 'ask_user_question',
    label: 'Ask user',
    description: 'Ask for one decision. Never infer an answer on cancellation.',
    parameters: Type.Object({
      question: Type.String({ minLength: 1, maxLength: 1000 }),
      options: Type.Array(
        Type.Object({
          label: Type.String({ minLength: 1 }),
          description: Type.String(),
          preview: Type.Optional(Type.String()),
        }),
        { minItems: 2, maxItems: 4 },
      ),
      multiSelect: Type.Optional(Type.Boolean()),
    }),
    async execute(_, args, signal, _update, ctx) {
      const wait = () => {
        if (controller?.state) controller.apply({ type: 'wait', reason: args.question });
        throw Error('Waiting for operator input; no answer supplied');
      };
      if (!ctx.hasUI) return wait();
      const choices = args.options.map(
        (o) => o.label + ' — ' + o.description + (o.preview ? '\\n' + o.preview : ''),
      );
      const selected = new Set<string>();
      do {
        const items = choices.map((c) => (selected.has(c) ? '✓ ' : '') + c);
        const choice = await ctx.ui.select(
          args.question,
          [...items, 'Enter custom answer', ...(selected.size ? ['Submit selections'] : [])],
          { signal },
        );
        if (!choice) return wait();
        if (choice === 'Submit selections' && selected.size) break;
        if (choice === 'Enter custom answer') {
          const value = await ctx.ui.input(args.question, undefined, { signal });
          if (!value?.trim()) return wait();
          selected.add(value);
          break;
        }
        const item = choices[items.indexOf(choice)];
        if (!item) return wait();
        if (selected.has(item)) selected.delete(item);
        else selected.add(item);
      } while (args.multiSelect);
      return { content: [{ type: 'text', text: JSON.stringify([...selected]) }], details: {} };
    },
  });
  pi.registerTool({
    name: 'read_artifact',
    label: 'Read artifact',
    description: 'Read a bounded portion of a Rook artifact from this session.',
    parameters: Type.Object({ id: Type.String(), offset: Type.Optional(Type.Integer({ minimum: 0 })) }),
    async execute(_, args) {
      if (!artifacts) throw Error('No artifact store');
      return {
        content: [{ type: 'text', text: artifacts.read(args.id, args.offset) }],
        details: { id: args.id },
      };
    },
  });
  pi.registerCommand('rook', {
    description: 'Rook: goal, add, run, accept, reject, pause, stop, status, doctor',
    async handler(args, ctx) {
      const c = current();
      const [cmd = 'status', ...words] = args.trim().split(/\s+/);
      const rest = words.join(' ');
      try {
        switch (cmd) {
          case 'codex': {
            if (!ctx.isIdle()) throw Error('Wait for the current turn');
            if (rest === 'off') codex.reset();
            else if (rest.startsWith('on ') && words.length === 2) codex.reset(words[1]);
            else if (rest) throw Error('Use /rook codex on <non-secret-account-label> or /rook codex off');
            ctx.ui.notify('Codex: ' + codex.status, 'info');
            return;
          }
          case 'goal': {
            const id = c.create(rest);
            pi.appendEntry(marker, { session: ctx.sessionManager.getSessionId(), id });
            break;
          }
          case 'add': {
            const [id, ...title] = words;
            const after = title[0]?.startsWith('after:') ? title.shift()!.slice(6).split(',') : [];
            c.apply({ type: 'add', task: { id: id ?? '', title: title.join(' '), after } });
            break;
          }
          case 'diff':
          case 'integrate':
          case 'discard': {
            if (!c.state || !ctx.isIdle()) throw Error('Select an idle project first');
            const patches = new Patches(c.project, c.folder, c.state.id);
            const { m, patch } = patches.inspect(words[0]);
            if (cmd === 'diff') {
              ctx.ui.notify(patch + '\\nDigest: ' + m.hash, 'info');
              return;
            }
            if (
              cmd === 'integrate' &&
              (!ctx.hasUI ||
                words[1] !== m.hash ||
                !(await ctx.ui.confirm('Apply reviewed changes to ' + m.file + '?', patch)))
            )
              throw Error('Integration not approved');
            patches.finish(m.id, cmd === 'discard' ? 'discard' : words[1]);
            break;
          }
          case 'review':
          case 'propose':
          case 'run':
          case 'resume': {
            if (failed || !ctx.model || !ctx.isIdle() || ctx.hasPendingMessages())
              throw Error('Wait for a healthy idle session and select a model');
            const result = await c.run(
              transport(ctx),
              ctx.model,
              words,
              cmd === 'review' || cmd === 'propose' ? cmd : 'solo',
            );
            const ref = artifacts?.put(result);
            ctx.ui.notify(result.slice(0, 2000) + '\nResult artifact: ' + ref, 'info');
            break;
          }
          case 'accept':
          case 'reject':
            c.apply({
              type: 'verify',
              id: words[0],
              passed: cmd === 'accept',
              evidence: words.slice(1).join(' '),
            });
            break;
          case 'pause':
          case 'stop':
            c.apply({ type: cmd, reason: 'Operator ' + cmd });
            break;
          case 'doctor': {
            const conflicts = pi
              .getCommands()
              .filter((x) => ['goal', 'codex-compact', 'context', 'subagent'].includes(x.name));
            ctx.ui.notify(
              'Rook · ' +
                (conflicts.length
                  ? 'Check conflicting commands: ' + conflicts.map((c) => c.name).join(', ')
                  : 'No known competing commands') +
                (failed ? ' · Recovery blocked. Retry /compact or start a fresh session.' : ''),
              'info',
            );
            return;
          }
          case '':
          case 'status':
            break;
          default:
            throw Error('Use /rook goal|add|run|resume|accept|reject|pause|stop|status|doctor');
        }
        const r = c.state;
        ctx.ui.notify(
          r
            ? [
                r.phase + ': ' + r.reason,
                r.objective,
                ...r.tasks.map((t) => (t.evidence ? '✓ ' : '· ') + t.id + ' ' + t.title),
              ].join('\n')
            : 'No Rook goal',
          'info',
        );
      } catch (error) {
        ctx.ui.notify(error instanceof Error ? error.message : 'Rook command failed', 'error');
      } finally {
        render(ctx);
      }
    },
  });
  return { state: () => controller?.state, blocked: () => failed };
}
