export type Phase =
  | 'running'
  | 'paused'
  | 'blocked'
  | 'cancelled'
  | 'completed'
  | 'waiting_user'
  | 'waiting_workers'
  | 'compacting'
  | 'recovering'
  | 'verifying';
export type Task = {
  id: string;
  title: string;
  after: string[];
  evidence?: string;
  importedStatus?: 'pending' | 'in_progress' | 'completed';
};
export type Limits = { actions: number; tokens: number; milliseconds: number; workers: number };
export const defaults: Limits = { actions: 60, tokens: 500_000, milliseconds: 30 * 60_000, workers: 2 };
export type Run = {
  id: string;
  objective: string;
  phase: Phase;
  reason: string;
  tasks: Task[];
  limits: Limits;
  deadline: number;
  used: number;
  actions: number;
  stalls: number;
  version: number;
  review?: { task: string; result?: string };
  lastStep?: string;
  lastEvidence: number;
};
export function createRun(id: string, objective: string, now: number, limits: Limits = defaults): Run {
  if (!id || !objective.trim() || objective.length > 8000)
    throw Error('Expected a goal of 1–8000 characters');
  if (Object.values(limits).some((n) => !Number.isSafeInteger(n) || n < 1)) throw Error('Invalid budget');
  return {
    id,
    objective,
    phase: 'paused',
    reason: 'Awaiting explicit start',
    tasks: [],
    limits: { ...limits },
    deadline: now + limits.milliseconds,
    used: 0,
    actions: 0,
    stalls: 0,
    version: 0,
    lastEvidence: 0,
  };
}
export function ready(r: Run) {
  return r.tasks.find(
    (t) => !t.evidence && t.after.every((id) => r.tasks.some((p) => p.id === id && p.evidence)),
  );
}
export function exhausted(r: Run, now: number) {
  if (now >= r.deadline) return 'Time budget exhausted';
  if (r.actions >= r.limits.actions) return 'Action budget exhausted';
  if (r.used >= r.limits.tokens) return 'Token budget exhausted';
}
export type Event =
  | { type: 'add'; task: Task }
  | { type: 'verify'; id: string; evidence: string; passed: boolean }
  | { type: 'pause' | 'block' | 'stop' | 'wait'; reason: string }
  | { type: 'resume' | 'compact' | 'recover' | 'confirmed' }
  | { type: 'begin'; task: string }
  | { type: 'report'; result: string }
  | { type: 'usage'; tokens: number }
  | { type: 'dispatch' }
  | { type: 'settle'; step: string; stop: string; queued: boolean };
export function decide(run: Run, event: Event, now: number): { state: Run; continuation?: string } {
  const r = { ...run, version: run.version + 1 };
  const done = () => ({ state: r });
  const pause = (reason: string, phase: Phase = 'paused') => {
    r.phase = phase;
    r.reason = reason;
    return done();
  };
  if (event.type === 'usage') {
    if (!Number.isSafeInteger(event.tokens) || event.tokens < 0) throw Error('Invalid usage');
    r.used += event.tokens;
    return done();
  }
  if (run.phase === 'cancelled' || run.phase === 'completed') return { state: run };
  switch (event.type) {
    case 'add': {
      const t = event.task;
      if (
        !/^[a-zA-Z0-9_-]{1,48}$/.test(t.id) ||
        !t.title.trim() ||
        t.title.length > 512 ||
        r.tasks.length >= 100 ||
        r.tasks.some((p) => p.id === t.id) ||
        t.after.some((id) => !r.tasks.some((p) => p.id === id))
      )
        throw Error('Invalid task or prerequisite');
      r.tasks = [...r.tasks, { id: t.id, title: t.title, after: [...new Set(t.after)] }];
      return done();
    }
    case 'verify': {
      if (!event.id || ready(r)?.id !== event.id || !event.evidence.trim() || event.evidence.length > 2048)
        throw Error('Expected evidence for the next eligible task');
      delete r.review;
      if (!event.passed) return pause('Verification failed: ' + event.id, 'blocked');
      r.tasks = r.tasks.map((t) => (t.id === event.id ? { ...t, evidence: event.evidence } : t));
      if (r.tasks.every((t) => t.evidence)) return pause('All tasks verified', 'completed');
      return pause('Evidence accepted. Ready for the next task.');
    }
    case 'pause':
      return pause(event.reason);
    case 'block':
      return pause(event.reason, 'blocked');
    case 'wait':
      return pause(event.reason, 'waiting_user');
    case 'stop':
      return pause(event.reason, 'cancelled');
    case 'begin':
      if (r.phase !== 'running' || r.review || ready(r)?.id !== event.task)
        throw Error('Invalid task dispatch');
      r.review = { task: event.task };
      return done();
    case 'report':
      if (!r.review || r.phase !== 'running') throw Error('Unexpected report');
      r.review = { ...r.review, result: event.result };
      return pause('Review evidence for ' + r.review.task, 'waiting_user');
    case 'resume': {
      const reason = exhausted(r, now);
      if (reason) return pause(reason, 'blocked');
      if (!ready(r)) return pause('Add at least one task before resuming');
      r.stalls = 0;
      r.phase = 'running';
      r.reason = '';
      return done();
    }
    case 'compact':
      if (r.phase === 'running') r.phase = 'compacting';
      return done();
    case 'recover':
      if (r.phase === 'running') r.phase = 'recovering';
      return done();
    case 'confirmed':
      if (['compacting', 'recovering'].includes(r.phase)) r.phase = 'running';
      return done();
    case 'dispatch': {
      const reason = exhausted(r, now);
      if (reason) return pause(reason, 'blocked');
      r.actions++;
      return done();
    }
    case 'settle': {
      if (r.phase !== 'running' || event.step === r.lastStep) return { state: run };
      r.lastStep = event.step;
      if (event.stop !== 'stop') return pause('Terminal ' + event.stop);
      const reason = exhausted(r, now);
      if (reason) return pause(reason, 'blocked');
      if (event.queued) return done();
      const task = ready(r);
      if (!task) return pause('No eligible task', 'blocked');
      const count = r.tasks.filter((t) => t.evidence).length;
      r.stalls = count > r.lastEvidence ? 0 : r.stalls + 1;
      r.lastEvidence = count;
      if (r.stalls > 3) return pause('No verified progress after three follow-ups');
      return {
        state: r,
        continuation:
          'Rook task ' + task.id + ': ' + task.title + '\nReport concrete evidence. Stop if blocked.',
      };
    }
  }
}
