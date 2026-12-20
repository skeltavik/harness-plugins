import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ctx, pilot, request } from './fake-provider/durable.mjs';

function database(t) {
  const dir = mkdtempSync(join(tmpdir(), 'rook-durable-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'test.sqlite');
}
const bounded = { timeout: 8000 };
test(
  'Durable: identical request ID survives SQLite reopen without another generation',
  bounded,
  async (t) => {
    const file = database(t);
    const a = await pilot(file);
    const one = await a.root.submit(request, ctx);
    assert.equal((await one.wait(ctx)).status, 'done');
    assert.deepEqual(a.calls, ['generate']);
    await a.close();
    const b = await pilot(file);
    try {
      assert.equal(b.root.id, a.root.id);
      const two = await b.root.submit(request, ctx);
      assert.equal(two.id, one.id);
      assert.equal((await two.wait(ctx)).status, 'done');
      assert.deepEqual(b.calls, []);
    } finally {
      await b.close();
    }
  },
);
test('Durable: active abort settles without another generation', bounded, async (t) => {
  const f = await pilot(database(t), { stall: true });
  try {
    const sub = await f.root.submit(request, ctx);
    await f.started;
    await f.root.abort(ctx);
    const outcome = await sub.wait(ctx);
    assert.equal(outcome.status, 'unanswered');
    assert.equal(outcome.reason, 'aborted');
    assert.deepEqual(f.calls, ['generate']);
  } finally {
    await f.close();
  }
});
test('Durable: failed blocking compaction prevents the next generation', bounded, async (t) => {
  const f = await pilot(database(t), { tokens: 30000 });
  try {
    assert.equal((await (await f.root.submit(request, ctx)).wait(ctx)).status, 'done');
    const sub = await f.root.submit({ ...request, requestId: 'rook-2' }, ctx);
    const outcome = await sub.wait(ctx);
    assert.equal(outcome.status, 'unanswered');
    assert.equal(outcome.reason, 'model_error');
    assert.deepEqual(f.calls, ['generate', 'compact']);
  } finally {
    await f.close();
  }
});
test(
  'Durable: process exit during generation, no silent generation on open or retry-disabled resume',
  bounded,
  async (t) => {
    const file = database(t);
    const child = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('./fixtures/crash.mjs', import.meta.url)), file],
      { encoding: 'utf8', timeout: 5000 },
    );
    assert.equal(child.status, 77, child.stderr);
    const f = await pilot(file);
    try {
      assert.deepEqual(f.calls, []);
      f.h.resume();
      const sub = await f.root.submit(request, ctx);
      const outcome = await sub.wait(ctx);
      assert.equal(outcome.status, 'unanswered');
      assert.deepEqual(f.calls, []);
    } finally {
      await f.close();
    }
  },
);
