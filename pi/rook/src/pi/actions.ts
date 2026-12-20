import { Type, type Static } from 'typebox';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';

const id = Type.String({ pattern: '^[a-zA-Z0-9_-]{1,48}$' });
const text = Type.String({ minLength: 1, maxLength: 8000 });
const actions = [
  'health',
  'reload',
  'rollback',
  'compact',
  'status',
  'doctor',
  'context',
  'goal',
  'goals',
  'open',
  'add',
  'run',
  'resume',
  'pause',
  'stop',
  'review',
  'workers',
  'report',
  'propose',
  'diff',
  'integrate',
  'discard',
  'inspected',
  'accept',
  'reject',
  'import',
  'codex',
  'settings',
  'modules',
] as const;
export const parameters = Type.Object(
  {
    action: Type.Enum(actions),
    objective: Type.Optional(text),
    taskId: Type.Optional(id),
    title: Type.Optional(text),
    after: Type.Optional(Type.Array(id, { maxItems: 100 })),
    files: Type.Optional(
      Type.Array(Type.String({ pattern: '^[^\\s]+$', maxLength: 1024 }), { maxItems: 32 }),
    ),
    evidence: Type.Optional(text),
    offset: Type.Optional(Type.Integer({ minimum: 0 })),
    runId: Type.Optional(id),
    patchId: Type.Optional(id),
    digest: Type.Optional(Type.String({ pattern: '^[a-f0-9]{64}$' })),
    actionId: Type.Optional(Type.String({ pattern: '^[a-zA-Z0-9_:-]{1,128}$' })),
    selection: Type.Optional(Type.Array(Type.String({ pattern: '^[0-9]+$' }), { maxItems: 100 })),
    apply: Type.Optional(Type.Boolean()),
    accountLabel: Type.Optional(id),
    enabled: Type.Optional(Type.Boolean()),
    component: Type.Optional(Type.Enum(['guardian', 'memory', 'footer', 'suggestions'])),
    feature: Type.Optional(
      Type.Enum(['memory', 'footer', 'suggestions', 'search', 'dynamicContext', 'questions', 'diagnostics']),
    ),
    setting: Type.Optional(Type.String({ minLength: 1, maxLength: 1024 })),
  },
  { additionalProperties: false },
);
export type Request = Static<typeof parameters>;
export function operation(a: Request) {
  const require = (s: string | undefined, name: string) => {
    if (!s?.trim()) throw Error('Missing ' + name);
    return s.trim();
  };
  let module = 'rook';
  let args: string[] = [a.action];
  let approval = false;
  switch (a.action) {
    case 'settings': {
      const names: Record<string, string> = {
        guardian: 'auto',
        memory: 'autolearn',
        footer: 'footer',
        suggestions: 'next-prompt',
      };
      module = names[require(a.component, 'component')];
      if (!module) throw Error('Unknown component');
      args = [a.setting?.trim() || 'status'];
      approval = args[0] !== 'status';
      break;
    }
    case 'goal':
      args.push(require(a.objective, 'objective'));
      break;
    case 'open':
      args.push(require(a.runId, 'runId'));
      break;
    case 'add': {
      const title = require(a.title, 'title');
      if (title.startsWith('after:')) throw Error('Use after for dependencies');
      args.push(
        require(a.taskId, 'taskId'),
        ...(a.after?.length ? ['after:' + a.after.join(',')] : []),
        title,
      );
      break;
    }
    case 'run':
    case 'resume':
    case 'review':
    case 'propose':
      args.push(...(a.files ?? []));
      approval = true;
      break;
    case 'report':
      args.push(String(a.offset ?? 0));
      break;
    case 'diff':
      args.push(require(a.patchId, 'patchId'), String(a.offset ?? 0));
      break;
    case 'integrate':
    case 'discard':
      args.push(require(a.patchId, 'patchId'));
      if (a.action === 'integrate') args.push(require(a.digest, 'digest'));
      approval = a.action === 'discard';
      break;
    case 'inspected':
      args.push(require(a.actionId, 'actionId'), require(a.evidence, 'evidence'));
      break;
    case 'accept':
    case 'reject':
      args.push(require(a.taskId, 'taskId'), require(a.evidence, 'evidence'));
      approval = a.action === 'accept';
      break;
    case 'import':
      args.push(...(a.apply ? ['confirm'] : []), ...(a.selection ?? []));
      break;
    case 'codex':
      if (a.enabled !== undefined)
        args.push(...(a.enabled ? ['on', require(a.accountLabel, 'non-secret accountLabel')] : ['off']));
      approval = !!a.enabled;
      break;
  }
  return { module, input: args.join(' '), approval };
}
export async function approve(ctx: ExtensionContext, message: string, signal?: AbortSignal) {
  if (!ctx.hasUI || !(await ctx.ui.confirm('Approve Rook action?', message, { signal })))
    throw Error('Operator approval required');
  signal?.throwIfAborted();
}
