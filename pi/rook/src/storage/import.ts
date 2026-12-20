import { randomUUID } from 'node:crypto';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { createRun, decide, defaults, type Task } from '../kernel/run.ts';

function data(entries: SessionEntry[], name: string) {
  const entry = entries.findLast((e) => e.type === 'custom' && e.customType === name);
  return entry?.type === 'custom'
    ? (entry.data as {
        goal?: { objective?: string; tokenBudget?: number; tokensUsed?: number };
        tasks?: unknown;
      })
    : undefined;
}
export function legacyPlan(entries: SessionEntry[]) {
  const goal = data(entries, 'pi-goal')?.goal;
  if (typeof goal?.objective !== 'string') throw Error('No legacy goal on this branch');
  const limits = { ...defaults };
  if (goal.tokenBudget != null) {
    if (!Number.isSafeInteger(goal.tokenBudget) || goal.tokenBudget < 1) throw Error('Invalid legacy budget');
    limits.tokens = goal.tokenBudget;
  }
  const run = createRun(randomUUID(), goal.objective, Date.now(), limits);
  if (!Number.isSafeInteger(goal.tokensUsed ?? 0) || (goal.tokensUsed ?? 0) < 0)
    throw Error('Invalid legacy usage');
  run.used = goal.tokensUsed ?? 0;
  const rows = data(entries, 'rpiv-todo-state')?.tasks ?? [];
  if (!Array.isArray(rows) || rows.length > 100) throw Error('Invalid task snapshot');
  const todo: Task[] = [];
  for (const item of rows) {
    if (item.status === 'deleted') continue;
    if (
      !Number.isSafeInteger(item.id) ||
      typeof item.subject !== 'string' ||
      !['pending', 'in_progress', 'completed'].includes(item.status)
    )
      throw Error('Invalid legacy task');
    todo.push({ id: String(item.id), title: item.subject, after: (item.blockedBy ?? []).map(String) });
  }
  // Old completion flags are not proof. Import as paused and require fresh acceptance.
  while (todo.length) {
    const i = todo.findIndex((t) => t.after.every((id) => run.tasks.some((p) => p.id === id)));
    if (i === -1) throw Error('Cyclic or missing task dependency');
    run.tasks = decide(run, { type: 'add', task: todo.splice(i, 1)[0] }, Date.now()).state.tasks;
  }
  run.reason = 'Imported paused; review tasks and re-verify completion';
  return run;
}
