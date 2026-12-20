// Run alone in a disposable Node test process. Stall only this test's JS thread,
// never the Pi host, to miss actual lease heartbeats without changing either clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Controller } from '../../src/work/controller.ts';
import { fake } from '../fake-provider/durable.mjs';

test(
  'a live but suspended owner cannot send after the real 30-second lease expires',
  { timeout: 60000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'rook-stalled-'));
    const original = new Controller(dir, dir);
    const next = new Controller(dir, dir);
    t.after(async () => {
      await original.close();
      await next.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const id = original.create('Synthetic stall');
    original.apply({ type: 'add', task: { id: 'check', title: 'Review', after: [] } });
    writeFileSync(join(dir, 'test.ts'), 'synthetic');
    const f = fake({
      tools: [{ type: 'toolCall', id: 'read', name: 'read_source', arguments: { path: 'test.ts' } }],
    });
    const generate = f.models.streamSimple;
    let admittedBefore, admittedAfter, elapsed;
    f.models.streamSimple = (...args) => {
      const stream = generate(...args);
      if (f.calls.length === 1) {
        admittedBefore = next.store.lease(dir, 'successor', Date.now(), 60000);
        const start = performance.now();
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30500);
        elapsed = performance.now() - start;
        admittedAfter = next.store.lease(dir, 'successor', Date.now(), 60000);
      }
      return stream;
    };
    await assert.rejects(original.run(f.models, f.models.getModel(), ['test.ts']));
    assert.equal(admittedBefore, false);
    assert.ok(elapsed >= 30000);
    assert.equal(admittedAfter, true);
    assert.deepEqual(f.calls, ['generate']);
    assert.equal(next.store.lease(dir, 'third', Date.now(), 10000), false);
    next.store.release(dir, 'successor');
    next.restore(id);
    assert.equal(next.state.phase, 'blocked');
    assert.equal(next.store.pending(id).length, 1);
    await assert.rejects(next.run(f.models, f.models.getModel()), /Unconfirmed/);
    assert.deepEqual(f.calls, ['generate']);
    t.diagnostic('Stalled ' + Math.round(elapsed) + ' ms, one transport call, zero retries');
  },
);
