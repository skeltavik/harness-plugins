import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { decide, createRun, ready, exhausted, type Run, type Event } from '../kernel/run.ts';
import { Artifacts } from '../context/bounds.ts';
import { Store } from '../storage/store.ts';
import type { Job } from './execution.ts';
import { workers, type Mode } from '../workers/pool.ts';
import { readRegistry, snapshot } from '../policy/access.ts';

export class Controller {
  state?: Run;
  readonly store: Store;
  readonly reports: Artifacts;
  private active?: AbortController;
  private owner = randomUUID();
  private task?: Promise<string>;
  readonly folder: string;
  readonly project: string;
  constructor(folder: string, project: string) {
    this.folder = folder;
    this.project = project;
    this.reports = new Artifacts(join(folder, 'reports'));
    this.store = new Store(folder);
  }
  create(objective: string) {
    if (this.active) throw Error('Wait for cancellation to finish');
    if (this.state && !['completed', 'cancelled'].includes(this.state.phase))
      throw Error('Stop the previous goal first');
    const run = createRun(randomUUID(), objective, Date.now());
    this.store.save(run);
    this.state = run;
    return run.id;
  }
  restore(id: string) {
    this.state = this.store.get(id);
    if (!this.state) return;
    if (this.state.id !== id || !/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid run identity');
    if (['running', 'compacting', 'recovering', 'waiting_workers'].includes(this.state.phase)) {
      if (!this.store.lease(this.project, this.owner, Date.now(), 30000)) {
        this.state = undefined;
        throw Error('Project is active in another session');
      }
      try {
        this.apply({ type: 'pause', reason: 'Interrupted; inspect unfinished actions before resuming' });
      } finally {
        this.store.release(this.project, this.owner);
      }
    }
  }
  private requireLease(ttl = 30000) {
    if (!this.store.renew(this.project, this.owner, Date.now(), ttl))
      throw Error('Project lease expired or lost; inspect before retry');
  }
  withWorkspace(fn: (requireLease: () => void) => void) {
    const run = this.state;
    if (!run || this.active || !this.store.lease(this.project, this.owner, Date.now(), 300000))
      throw Error('Project is busy');
    try {
      if (this.store.get(run.id)?.version !== run.version)
        throw Error('Reload stale project before integration');
      fn(() => this.requireLease(300000));
    } finally {
      this.store.release(this.project, this.owner);
    }
  }
  inspect(action: string, note: string) {
    const run = this.state;
    if (!run || this.active || run.phase === 'running' || this.store.get(run.id)?.version !== run.version)
      throw Error('Inspect only a stopped and current run');
    if (!this.store.lease(this.project, this.owner, Date.now(), 30000)) throw Error('Project is busy');
    try {
      this.store.inspect(run.id, action, note);
    } finally {
      this.store.release(this.project, this.owner);
    }
  }
  apply(event: Event, intent?: string) {
    const before = this.state;
    if (!before) throw Error('Create a Rook goal first');
    if (this.active && ['add', 'verify'].includes(event.type))
      throw Error('Pause the active job before changing tasks');
    if (event.type === 'verify' && this.store.pending(before.id).length)
      throw Error('Unconfirmed execution; inspect it first');
    const result = decide(before, event, Date.now());
    if (['stop', 'pause', 'block', 'wait'].includes(event.type)) this.active?.abort();
    if (result.state !== before) this.store.save(result.state, intent);
    this.state = result.state;
    return result;
  }
  async run(
    source: Job['source'],
    model: Job['model'],
    files: string[] = [],
    mode: Mode = 'solo',
    parent?: AbortSignal,
  ) {
    parent?.throwIfAborted();
    if (this.active) throw Error('A job is already active');
    const run = this.state,
      task = run && ready(run);
    if (!run || !task || ['completed', 'cancelled', 'verifying'].includes(run.phase))
      throw Error('No executable task');
    if (this.store.pending(run.id).length)
      throw Error('Unconfirmed execution; inspect it before starting a new run');
    if (run.review || (run.phase === 'waiting_user' && run.reason === 'Review evidence for ' + task.id))
      throw Error('Accept or reject the previous result before repeating work');
    const snapshots = snapshot(this.project, files);
    const registry = readRegistry(snapshots);
    if (!this.store.lease(this.project, this.owner, Date.now(), 30000)) throw Error('Project is busy');
    const controller = new AbortController();
    this.active = controller;
    const renew = setInterval(() => {
      try {
        this.requireLease();
      } catch {
        controller.abort();
      }
    }, 10000);
    try {
      const { state } = this.apply({ type: 'resume' });
      if (state.phase !== 'running') throw Error(state.reason);
      const signal = AbortSignal.any([
        controller.signal,
        ...(parent ? [parent] : []),
        AbortSignal.timeout(Math.max(1, state.deadline - Date.now())),
      ]);
      const checkOwner = () => {
        signal.throwIfAborted();
        if (Date.now() >= state.deadline) throw Error('Time budget exhausted');
        this.requireLease();
      };
      const requestId = run.id + ':' + task.id + ':' + state.version;
      // Record the review barrier before Durable can commit any provider work.
      this.apply({ type: 'begin', task: task.id });
      let reserved = 0;
      this.task = workers(
        mode,
        {
          source,
          model,
          signal,
          registry,
          requestId,
          // Never replay a prior job's snapshots under a different grant.
          database: join(this.folder, requestId.replaceAll(':', '-') + '.sqlite'),
          prompt: [
            run.tasks.some((t) => t.evidence)
              ? 'Continue the reviewed plan. Prerequisite evidence: ' +
                JSON.stringify(
                  run.tasks.filter((t) => task.after.includes(t.id)).map((t) => [t.id, t.evidence]),
                ).slice(0, 4096)
              : 'Goal: ' + run.objective,
            'Current task: ' + task.title,
            'Approved snapshots: ' + files.join(', '),
            'Use only granted tools. Report verifiable evidence or blockers.',
          ].join('\n'),
          onIntent: (id) => {
            checkOwner();
            this.apply({ type: 'confirmed' }, id);
          },
          onReceipt: (receipt, id = requestId) => this.store.confirm(id, receipt),
          admit: (estimate) => {
            checkOwner();
            const current = this.state!;
            if (current.phase !== 'running' || exhausted(current, Date.now()))
              throw Error('Run paused or over budget');
            if (current.used + reserved + estimate > current.limits.tokens)
              throw Error('Insufficient shared token budget');
            reserved += estimate;
            const dispatched = this.apply({ type: 'dispatch' }).state;
            if (dispatched.phase !== 'running') throw Error(dispatched.reason);
            // The admission commit may itself have stalled. Never send on a stale reservation.
            checkOwner();
          },
          charge: (tokens, estimate) => {
            reserved -= estimate;
            this.apply({ type: 'usage', tokens });
          },
        },
        {
          dir: this.folder,
          project: this.project,
          run: run.id,
          files: snapshots,
          limit: state.limits.workers,
          checkOwner,
        },
      );
      const result = await this.task;
      checkOwner();
      const artifact = this.reports.put(result);
      checkOwner();
      this.apply({ type: 'report', result: artifact });
      return result;
    } catch (error) {
      if (this.state?.phase === 'running')
        this.apply({ type: 'block', reason: 'Execution failed; inspect before retry' });
      throw error;
    } finally {
      clearInterval(renew);
      this.active = undefined;
      this.task = undefined;
      this.store.release(this.project, this.owner);
    }
  }
  async close() {
    this.active?.abort();
    await this.task?.catch(() => {});
    this.store.close();
  }
}
