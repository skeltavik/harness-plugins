import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { Type } from 'typebox';
import { getAgentDir, type ExtensionAPI, type ExtensionContext } from '@earendil-works/pi-coding-agent';
import { questions } from '../ui/questions.ts';
import { Diagnostics } from './diagnostics.ts';
import { legacyPlan } from '../storage/import.ts';
import { Codex } from '../providers/codex.ts';
import { Patches } from '../workers/patch.ts';
import { Controller } from '../work/controller.ts';
import { Artifacts } from '../context/bounds.ts';
import { compactText, preview, project } from '../context/projection.ts';
import type { Job } from '../work/execution.ts';

const marker = 'rook/run-v1';
const recoveryMarker = 'rook/recovery-blocked-v1';
const key = (value: string) => createHash('sha256').update(value).digest('hex');
export function source(ctx: ExtensionContext): Job['source'] {
  return {
    streamSimple: (...args) => ctx.modelRegistry.streamSimple(...args),
    completeSimple: (...args) => ctx.modelRegistry.streamSimple(...args).result(),
  };
}
export function attach(
  pi: ExtensionAPI,
  profile = getAgentDir(),
  transport = source,
  features: { questions?: boolean; aliases?: boolean } = {},
) {
  const codex = new Codex();
  let metrics = new Diagnostics();
  let controller: Controller | undefined;
  let artifacts: Artifacts | undefined;
  let failed = false;
  let terminal: string | undefined;
  const aliases = new Set<string>();
  const conflicts = () =>
    pi
      .getCommands()
      .filter(
        (x) =>
          ['goal', 'codex-compact', 'subagent', 'context'].includes(x.name.split(':')[0]) &&
          !aliases.has(x.name),
      );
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
    const project = realpathSync(ctx.cwd);
    const dir = join(profile, 'rook', key(project));
    codex.reset();
    metrics = new Diagnostics();
    terminal = undefined;
    controller = new Controller(dir, project);
    artifacts = new Artifacts(join(dir, 'artifacts', key(ctx.sessionManager.getSessionId())));
    hidden = new Set();
    const branch = ctx.sessionManager.getBranch();
    const recovery = branch.findLast(
      (e) => e.type === 'compaction' || (e.type === 'custom' && e.customType === recoveryMarker),
    );
    failed = recovery?.type === 'custom';
    metrics.boundary = branch.findLast((e) => e.type === 'compaction')?.id ?? 'none';
    const link = branch.findLast((e) => e.type === 'custom' && e.customType === marker);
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
  pi.on('session_compact', (event, ctx) => {
    metrics.boundary = event.compactionEntry.id;
    failed = false;
    render(ctx);
  });
  function blockRecovery(ctx: ExtensionContext) {
    if (failed) return;
    failed = true;
    render(ctx);
    try {
      if (controller?.state)
        controller.apply({
          type: 'block',
          reason: 'Recovery blocked. Retry /compact or start a fresh session.',
        });
    } finally {
      pi.appendEntry(recoveryMarker, {});
    }
  }
  pi.on('session_compact_failed', (_, ctx) => blockRecovery(ctx));
  pi.on('turn_start', () => {
    terminal = undefined;
    codex.start();
  });
  pi.on('turn_end', (e, ctx) => {
    if (e.message.role === 'assistant' && ['error', 'length'].includes(e.message.stopReason))
      terminal = e.message.stopReason;
    if (e.message.role === 'assistant' && e.message.usage.totalTokens > 0) {
      metrics.usage = e.message.usage.totalTokens;
      metrics.observed = Date.now();
    }
    return codex.finish(e, ctx);
  });
  pi.on('agent_end', () => codex.end());
  pi.on('model_select', () => codex.reset());
  pi.on('provider_stream_event', (e) => codex.observe(e.provider, e.model, e.data));
  pi.on('before_provider_request', ({ payload }, ctx) => {
    if (failed) {
      ctx.abort();
      return;
    }
    try {
      const transformed = codex.prepare(payload, ctx);
      metrics.record(payload, transformed);
      if (metrics.projectedBytes > 64 * 1024 * 1024) throw Error('Request too large');
      return transformed;
    } catch {
      ctx.abort();
      blockRecovery(ctx);
      ctx.ui.notify('Checkpoint mismatch or oversized request. Use /compact or a fresh session.', 'error');
    }
  });
  pi.on('agent_settled', (event, ctx) => {
    if (event.aborted && controller?.state?.phase === 'running')
      controller.apply({ type: 'pause', reason: 'Aborted' });
    else if (!event.aborted && !failed && terminal && controller?.state)
      controller.apply({
        type: 'block',
        reason: 'Pi settled with ' + terminal + '. Inspect the failed turn before explicit resume.',
      });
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
    name: 'todo',
    label: 'Rook tasks',
    description: 'List tasks, or propose a dependent task. Completion requires operator evidence.',
    parameters: Type.Object({
      action: Type.Union([Type.Literal('list'), Type.Literal('add')]),
      id: Type.Optional(Type.String()),
      title: Type.Optional(Type.String()),
      after: Type.Optional(Type.Array(Type.String())),
    }),
    async execute(_, args, _signal, _update, ctx) {
      const c = current();
      if (args.action === 'add') {
        if (!args.title || !args.id || !ctx.hasUI || !(await ctx.ui.confirm('Add Rook task?', args.title)))
          throw Error('Task not approved');
        c.apply({ type: 'add', task: { id: args.id, title: args.title, after: args.after ?? [] } });
      }
      return { content: [{ type: 'text', text: JSON.stringify(c.state?.tasks ?? []) }], details: {} };
    },
  });
  if (features.questions !== false)
    questions(pi, (reason) => {
      if (controller?.state) controller.apply({ type: 'wait', reason });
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
  const command: Parameters<ExtensionAPI['registerCommand']>[1] = {
    description:
      'Rook: goal, goals, open, add, run, resume, review, report, workers, inspected, propose, diff, integrate, discard, accept, reject, import, pause, stop, context, codex, status, doctor',
    async handler(args, ctx) {
      const c = current();
      const [cmd = 'status', ...words] = args.trim().split(/\s+/);
      const rest = words.join(' ');
      try {
        switch (cmd) {
          case 'goals': {
            ctx.ui.notify(
              c.store
                .recent()
                .map((id) => {
                  const r = c.store.get(id)!;
                  return id + ' · ' + r.phase + ' · ' + r.objective.slice(0, 120);
                })
                .join('\n') || 'No Rook goals in this project',
              'info',
            );
            return;
          }
          case 'open': {
            if (c.state || !ctx.hasUI || !ctx.isIdle() || ctx.hasPendingMessages())
              throw Error('Open from a clean idle conversation');
            const r = c.store.get(rest);
            if (
              !r ||
              !(await ctx.ui.confirm('Link existing project goal without starting work?', r.objective))
            )
              throw Error('Goal not found or not approved');
            c.restore(rest);
            pi.appendEntry(marker, { session: ctx.sessionManager.getSessionId(), id: rest });
            break;
          }
          case 'report': {
            const id = c.state?.review?.result;
            if (!id) throw Error('No current report. Inspect /rook status and /rook workers.');
            ctx.ui.notify('Untrusted worker report:\n' + c.reports.read(id, Number(rest || 0)), 'info');
            return;
          }
          case 'inspected': {
            if (
              !ctx.hasUI ||
              !ctx.isIdle() ||
              !c.state ||
              !c.store.pending(c.state.id).includes(words[0]) ||
              !(await ctx.ui.confirm(
                'Record manual inspection of uncertain execution? This is not a success receipt.',
                rest,
              ))
            )
              throw Error('Inspection requires a pending ID, review note and approval');
            c.inspect(words[0], words.slice(1).join(' '));
            break;
          }
          case 'workers': {
            const rows = c.state ? c.store.workers(c.state.id) : [];
            ctx.ui.notify(
              rows
                .map(
                  (w) =>
                    w.id +
                    ': ' +
                    (w.confirmed
                      ? 'receipt recorded'
                      : w.inspected
                        ? 'manually inspected; no receipt'
                        : 'in progress or interrupted'),
                )
                .join('\n') || 'No workers for this goal',
              'info',
            );
            return;
          }
          case 'context':
            ctx.ui.notify(metrics.view(ctx) + '\nCodex: ' + codex.status, 'info');
            return;
          case 'import': {
            const confirm = words[0] === 'confirm';
            const ids = confirm ? words.slice(1) : words;
            const plan = legacyPlan(ctx.sessionManager.getBranch(), ids.length ? ids : undefined);
            const preview = [
              plan.objective,
              plan.reason,
              plan.used + ' of ' + plan.limits.tokens + ' tokens used',
              ...plan.tasks.map(
                (t) =>
                  t.id +
                  ' (' +
                  t.importedStatus +
                  '; requires ' +
                  (t.after.join(',') || 'none') +
                  '): ' +
                  t.title,
              ),
            ].join('\n');
            if (!confirm) {
              ctx.ui.notify(preview, 'info');
              return;
            }
            if (c.state || !ctx.hasUI || !(await ctx.ui.confirm('Import as paused?', preview)))
              throw Error('Import requires a clean branch and approval');
            c.store.save(plan);
            c.restore(plan.id);
            pi.appendEntry(marker, { session: ctx.sessionManager.getSessionId(), id: plan.id });
            break;
          }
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
              ctx.ui.notify(patch + '\nDigest: ' + m.hash, 'info');
              return;
            }
            if (
              cmd === 'integrate' &&
              (!ctx.hasUI ||
                words[1] !== m.hash ||
                !(await ctx.ui.confirm('Apply reviewed changes to ' + m.file + '?', patch)))
            )
              throw Error('Integration not approved');
            c.withWorkspace(() => patches.finish(m.id, cmd === 'discard' ? 'discard' : words[1]));
            break;
          }
          case 'review':
          case 'propose':
          case 'run':
          case 'resume': {
            if (failed || !ctx.model || !ctx.isIdle() || ctx.hasPendingMessages())
              throw Error('Wait for a healthy idle session and select a model');
            if (conflicts().length) throw Error('Disable competing extensions first. See /rook doctor.');
            const result = await c.run(
              transport(ctx),
              ctx.model,
              words,
              cmd === 'review' || cmd === 'propose' ? cmd : 'solo',
            );
            ctx.ui.notify(
              'Untrusted worker report:\n' +
                result.slice(0, 2000) +
                '\nUse /rook report [offset] to inspect.',
              'info',
            );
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
            const found = conflicts();
            ctx.ui.notify(
              'Rook · ' +
                (found.length
                  ? 'Disable conflicting extensions and reload: ' + found.map((c) => c.name).join(', ')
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
            throw Error(
              'Use /rook goal|goals|open|add|run|resume|review|report|workers|inspected|propose|diff|integrate|discard|accept|reject|import|pause|stop|context|codex|status|doctor',
            );
        }
        const r = c.state;
        ctx.ui.notify(
          r
            ? [
                r.phase + ': ' + r.reason,
                r.objective,
                'Goal ID: ' + r.id,
                ...(r.review
                  ? [
                      'Review ' +
                        r.review.task +
                        (r.review.result ? ': /rook report' : ': interrupted, inspect before retry'),
                    ]
                  : []),
                ...c.store.pending(r.id).map((id) => 'Unconfirmed: ' + id),
                ...r.tasks.map(
                  (t) =>
                    (t.evidence ? '✓ ' : '· ') +
                    t.id +
                    ' ' +
                    t.title +
                    (t.importedStatus ? ' (imported ' + t.importedStatus + ')' : ''),
                ),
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
  };
  pi.registerCommand('rook', command);
  if (features.aliases)
    pi.on('session_start', () => {
      const occupied = new Set(pi.getCommands().map((x) => x.name.split(':')[0]));
      for (const [name, target] of [
        ['goal', 'goal'],
        ['context', 'context'],
        ['codex-compact', 'codex'],
      ]) {
        if (occupied.has(name)) continue;
        aliases.add(name);
        pi.registerCommand(name, {
          description: 'Alias for /rook ' + target,
          handler: async (args, ctx) => {
            const value = args.trim();
            const open = name === 'goal' && !value ? 'status' : target;
            await command.handler(
              open + ' ' + (name === 'codex-compact' && value === 'status' ? '' : value),
              ctx,
            );
          },
        });
      }
    });
  return { state: () => controller?.state, blocked: () => failed };
}
