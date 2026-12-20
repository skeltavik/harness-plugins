import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, symlinkSync, truncateSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { Controller } from '../src/work/controller.ts';
import { Store } from '../src/storage/store.ts';
import { Artifacts } from '../src/context/bounds.ts';
import { fake } from './fake-provider/durable.mjs';

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'rook-crash-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const c = new Controller(root, root);
  const id = c.create('synthetic objective');
  c.apply({ type: 'add', task: { id: 'A', after: [], title: 'inspect' } });
  return { c, root, id };
}
const reject = { type: 'verify', id: 'A', evidence: 'checked failure', passed: false };
test('receipt before report: crash, reload and pause cannot bypass review', async (t) => {
  const { c, root, id } = workspace(t),
    f = fake();
  c.apply({ type: 'resume' });
  c.apply({ type: 'begin', task: 'A' }, 'action');
  c.store.confirm('action', 'receipt');
  c.store.confirm('action', 'receipt');
  assert.throws(() => c.store.confirm('action', 'other'), /conflicting/);
  await c.close();
  const b = new Controller(root, root);
  b.restore(id);
  assert.equal(b.state.phase, 'paused');
  await assert.rejects(b.run(f.models, f.models.getModel()), /Accept or reject/);
  assert.deepEqual(f.calls, []);
  b.apply(reject);
  await b.run(f.models, f.models.getModel());
  b.apply({ type: 'pause', reason: 'operator' });
  await b.close();
  const d = new Controller(root, root);
  d.restore(id);
  assert.equal(d.reports.read(d.state.review.result), 'synthetic answer');
  await assert.rejects(d.run(f.models, f.models.getModel()), /Accept or reject/);
  assert.deepEqual(f.calls, ['generate']);
  await d.close();
});
test('unknown outcome needs a scoped inspection and a separate verdict, not a forged receipt', async (t) => {
  const { c, root, id } = workspace(t);
  c.apply({ type: 'resume' });
  const action = id + ':A:2:worker:0';
  c.apply({ type: 'begin', task: 'A' }, action);
  assert.throws(() => c.inspect(action, 'examined'), /stopped/);
  await c.close();
  const b = new Controller(root, root);
  b.restore(id);
  assert.throws(() => b.apply(reject), /Unconfirmed/);
  assert.throws(() => b.inspect('wrong', 'checked'), /Unknown/);
  assert.throws(() => b.inspect(action, ''), /note/);
  b.inspect(action, 'inspected worktree and submission');
  assert.deepEqual(b.store.workers(id), [{ id: action, confirmed: false, inspected: true }]);
  await assert.rejects(b.run(), /Accept or reject/);
  b.apply(reject);
  assert.equal(b.state.phase, 'blocked');
  await b.close();
});
test('a later solo job cannot replay a prior grant, objective or private report', async (t) => {
  const { c, root } = workspace(t);
  writeFileSync(join(root, 'old.ts'), 'synthetic');
  c.apply({ type: 'add', task: { id: 'B', after: ['A'], title: 'next' } });
  const first = fake({ text: 'untrusted prior data' });
  await c.run(first.models, first.models.getModel(), ['old.ts']);
  c.apply({ ...reject, passed: true, evidence: 'verified first' });
  const second = fake();
  const old = second.models.streamSimple;
  let observed;
  second.models.streamSimple = (m, ctx, o) => {
    observed = JSON.stringify(ctx);
    return old(m, ctx, o);
  };
  await c.run(second.models, second.models.getModel());
  assert.doesNotMatch(observed, /old\.ts|untrusted prior data|synthetic objective/);
  assert.match(observed, /verified first/);
  await c.close();
});
test('report storage failure still blocks duplicate dispatch and keeps the receipt', async (t) => {
  const { c, id } = workspace(t);
  const f = fake();
  c.reports.put = () => {
    throw Object.assign(Error('disk full'), { code: 'ENOSPC' });
  };
  await assert.rejects(c.run(f.models, f.models.getModel()), /disk full/);
  assert.deepEqual(c.store.pending(id), []);
  assert.equal(c.state.phase, 'blocked');
  await assert.rejects(c.run(f.models, f.models.getModel()), /Accept or reject/);
  assert.equal(f.calls.length, 1);
  await c.close();
});
test('artifact quota refuses new data, preserves references and rejects partial files and links', async (t) => {
  const { c, root } = workspace(t);
  const store = new Artifacts(join(root, 'a'), 5);
  const ref = store.put('hello');
  assert.equal(store.put('hello'), ref);
  assert.throws(() => store.put('!'), /quota/);
  assert.equal(store.read(ref), 'hello');
  truncateSync(join(store.dir, ref), 1);
  assert.throws(() => store.put('hello'), /checksum/);
  symlinkSync(join(store.dir, ref), join(store.dir, 'a'.repeat(64)));
  assert.throws(() => store.read('a'.repeat(64)), /Invalid/);
  await c.close();
});
test('a recovery anchor affects only its own session and descendants until a strictly newer boundary', async (t) => {
  const { c } = workspace(t);
  const a = { id: 'a', type: 'message' },
    b = { id: 'b', type: 'compaction' },
    d = { id: 'd', type: 'compaction' };
  c.store.blockRecovery('one', 'b');
  c.store.blockRecovery('one', 'b');
  assert.equal(c.store.recoveryBlocked('one', [a, b]), true);
  assert.equal(c.store.recoveryBlocked('one', [a, b, d]), false);
  assert.equal(c.store.recoveryBlocked('one', [a, b]), true);
  assert.equal(c.store.recoveryBlocked('one', [a, d]), false);
  assert.equal(c.store.recoveryBlocked('one', [a]), false);
  assert.equal(c.store.recoveryBlocked('two', [a, b]), false);
  c.store.blockRecovery('two', null);
  assert.equal(c.store.recoveryBlocked('two', [a]), true);
  assert.equal(c.store.recoveryBlocked('two', [a, b]), false);
  await c.close();
});
test('schema migration preserves existing runs and incompatible snapshots fail closed', async (t) => {
  const { c, root, id } = workspace(t);
  await c.close();
  const path = join(root, 'rook.sqlite');
  const db = new DatabaseSync(path);
  db.prepare('INSERT INTO actions VALUES(?,?,NULL)').run('pending', id);
  for (const old of [1, 2]) {
    if (old === 1) db.exec('DROP TABLE inspections');
    db.exec('DROP TABLE recovery_blocks; PRAGMA user_version=' + old);
    const store = new Store(root);
    assert.equal(store.get(id).objective, 'synthetic objective');
    assert.deepEqual(store.pending(id), ['pending']);
    assert.equal(store.recoveryBlocked('session', []), false);
    store.close();
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
  }
  db.exec('PRAGMA user_version=99');
  db.close();
  assert.throws(() => new Store(root), /Incompatible/);
});
