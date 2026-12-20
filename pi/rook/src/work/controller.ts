import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { decide, createRun, ready, exhausted, type Run, type Event } from '../kernel/run.ts';
import { Store } from '../storage/store.ts';
import type { Job } from './execution.ts';
import { workers, type Mode } from '../workers/pool.ts';
import { readRegistry, snapshot } from '../policy/access.ts';

export class Controller {
  state?: Run;
  readonly store: Store;
  private active?: AbortController;
  private owner = randomUUID();
  private task?: Promise<string>;
  readonly folder: string;
  readonly project: string;
  constructor(folder: string, project: string) {
    this.folder = folder;
    this.project = project;
    this.store = new Store(folder);
  }
  create(objective: string) {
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
  apply(event: Event, intent?: string) {
    const before = this.state;
    if (!before) throw Error('Create a Rook goal first');
    if (this.active && ['add', 'verify'].includes(event.type))
      throw Error('Pause the active job before changing tasks');
    const result = decide(before, event, Date.now());
    if (['stop', 'pause', 'block', 'wait'].includes(event.type)) this.active?.abort();
    if (result.state !== before) this.store.save(result.state, intent);
    this.state = result.state;
    return result;
  }
  async run(source: Job['source'], model: Job['model'], files: string[] = [], mode: Mode = 'solo') {
    if (this.active) throw Error('A job is already active');
    const run = this.state,
      task = run && ready(run);
    if (!run || !task || ['completed', 'cancelled', 'verifying'].includes(run.phase))
      throw Error('No executable task');
    if (this.store.pending(run.id).length)
      throw Error('Unconfirmed execution; inspect it before starting a new run');
    const snapshots = snapshot(this.project, files);
    const registry = readRegistry(snapshots);
    if (!this.store.lease(this.project, this.owner, Date.now(), 30000)) throw Error('Project is busy');
    const controller = new AbortController();
    this.active = controller;
    const renew = setInterval(() => {
      try {
        if (!this.store.lease(this.project, this.owner, Date.now(), 30000)) controller.abort();
      } catch {
        controller.abort();
      }
    }, 10000);
    try {
      const { state } = this.apply({ type: 'resume' });
      if (state.phase !== 'running') throw Error(state.reason);
      const signal = AbortSignal.any([
        controller.signal,
        AbortSignal.timeout(Math.max(1, state.deadline - Date.now())),
      ]);
      const requestId = run.id + ':' + task.id + ':' + state.version;
      this.task = workers(
        mode,
        {
          source,
          model,
          signal,
          registry,
          requestId,
          database: join(this.folder, run.id + '.sqlite'),
          prompt: [
            'Goal: ' + run.objective,
            'Current task: ' + task.title,
            'Approved snapshots: ' + files.join(', '),
            'Use only granted tools. Report verifiable evidence or blockers.',
          ].join('\n'),
          onIntent: (id) => this.apply({ type: 'confirmed' }, id),
          onReceipt: (receipt, id = requestId) => this.store.confirm(id, receipt),
          admit: () => {
            const current = this.state!;
            if (current.phase !== 'running' || exhausted(current, Date.now()))
              throw Error('Run paused or over budget');
            this.apply({ type: 'dispatch' });
          },
          charge: (tokens) => {
            this.apply({ type: 'usage', tokens });
          },
        },
        {
          dir: this.folder,
          project: this.project,
          run: run.id,
          files: snapshots,
          limit: state.limits.workers,
        },
      );
      const result = await this.task;
      signal.throwIfAborted();
      this.apply({ type: 'wait', reason: 'Review evidence for ' + task.id });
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
