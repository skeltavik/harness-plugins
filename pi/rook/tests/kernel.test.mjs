import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Controller } from '../src/work/controller.ts';
import { createRun, decide, defaults } from '../src/kernel/run.ts';
import { snapshot } from '../src/policy/access.ts';
import { fake } from './fake-provider/durable.mjs';

export function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'rook-controller-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
function add(c, id, after = []) {
  c.apply({ type: 'add', task: { id, after, title: 'Task ' + id } });
}
test('dependent tasks, blocked checks, operator acceptance and SQLite resume', async (t) => {
  const dir = workspace(t);
  const c = new Controller(dir, dir);
  const id = c.create('test objective');
  add(c, 'A');
  add(c, 'B', ['A']);
  assert.throws(() => add(c, 'C', ['missing']));
  assert.throws(() => c.apply({ type: 'verify', id: 'B', evidence: 'not ready', passed: true }));
  const f = fake(),
    m = f.models.getModel();
  assert.equal(await c.run(f.models, m), 'synthetic answer');
  assert.equal(c.state.phase, 'waiting_user');
  assert.equal(c.state.actions, 1);
  assert.equal(c.state.used, 20);
  assert.deepEqual(c.store.pending(id), []);
  c.apply({ type: 'verify', id: 'A', passed: true, evidence: 'test A passed' });
  await c.close();
  const d = new Controller(dir, dir);
  d.restore(id);
  assert.equal(d.state.tasks[0].evidence, 'test A passed');
  assert.equal(await d.run(f.models, m), 'synthetic answer');
  d.apply({ type: 'verify', id: 'B', passed: false, evidence: 'test B failed' });
  assert.equal(d.state.phase, 'blocked');
  d.apply({ type: 'verify', id: 'B', passed: true, evidence: 'test B now passes' });
  assert.equal(d.state.phase, 'completed');
  await d.close();
});
test('crash with pending intent, stale writer and project lease', async (t) => {
  const dir = workspace(t);
  const a = new Controller(dir, dir),
    b = new Controller(dir, dir);
  const id = a.create('one');
  add(a, 'A');
  b.restore(id);
  a.apply({ type: 'resume' }, 'intent');
  assert.throws(() => add(b, 'B'), /Stale/);
  assert.equal(a.store.lease(dir, 'x', 10, 10), true);
  assert.equal(b.store.lease(dir, 'y', 15, 10), false);
  assert.equal(b.store.lease(dir, 'y', 21, 10), true);
  await a.close();
  b.restore(id);
  assert.equal(b.state.phase, 'paused');
  await assert.rejects(b.run(), /Unconfirmed/);
  await b.close();
});
test('zero usage, terminal failures, duplicate events and stagnant steps', () => {
  let r = createRun('id', 'test', 1);
  const step = (e) => {
    const x = decide(r, e, 2);
    r = x.state;
    return x.continuation;
  };
  step({ type: 'add', task: { id: 'A', after: [], title: 'test' } });
  for (const stop of ['length', 'error', 'aborted']) {
    step({ type: 'resume' });
    step({ type: 'usage', tokens: 0 });
    assert.equal(step({ type: 'settle', step: stop, stop, queued: false }), undefined);
    assert.equal(r.phase, 'paused');
  }
  step({ type: 'resume' });
  for (let n = 0; n < 3; n++) {
    const e = { type: 'settle', step: String(n), stop: 'stop', queued: false };
    assert.ok(step(e));
    assert.equal(step(e), undefined);
  }
  assert.equal(step({ type: 'settle', step: '4', stop: 'stop', queued: false }), undefined);
  assert.equal(r.phase, 'paused');
  const limited = createRun('id', 'x', 1, { ...defaults, actions: 1 });
  assert.equal(
    decide(decide(limited, { type: 'dispatch' }, 1).state, { type: 'dispatch' }, 2).state.phase,
    'blocked',
  );
});
test('policy rejects path traversal, secrets and symlinks before snapshotting', (t) => {
  const dir = workspace(t);
  writeFileSync(join(dir, 'ok'), 'a');
  symlinkSync(join(dir, 'ok'), join(dir, 'link'));
  writeFileSync(join(dir, '.env'), 'not real');
  for (const name of ['../', 'link', '.env']) assert.throws(() => snapshot(dir, [name]));
  const files = snapshot(dir, ['ok']);
  writeFileSync(join(dir, 'ok'), 'b');
  assert.equal(files.get('ok'), 'a');
});
test('failed Durable generation never schedules an independent Rook follow-up', async (t) => {
  const dir = workspace(t),
    c = new Controller(dir, dir);
  c.create('test');
  add(c, 'A');
  const f = fake({ reason: 'error' });
  await assert.rejects(c.run(f.models, f.models.getModel()));
  assert.equal(c.state.phase, 'blocked');
  assert.deepEqual(f.calls, ['generate']);
  await c.close();
});
test('pause during an in-flight job cancels rather than restarting it', async (t) => {
  const dir = workspace(t),
    c = new Controller(dir, dir);
  c.create('test');
  add(c, 'A');
  const f = fake({ stall: true });
  const running = c.run(f.models, f.models.getModel());
  await f.started;
  c.apply({ type: 'pause', reason: 'operator' });
  await assert.rejects(running);
  assert.equal(c.state.phase, 'paused');
  assert.deepEqual(f.calls, ['generate']);
  await c.close();
});
test('hard input bound stops before underlying provider dispatch', async (t) => {
  const dir = workspace(t),
    c = new Controller(dir, dir);
  c.create('test');
  add(c, 'A');
  const f = fake();
  await assert.rejects(c.run(f.models, { ...f.models.getModel(), contextWindow: 5000 }));
  assert.deepEqual(f.calls, []);
  await c.close();
});
