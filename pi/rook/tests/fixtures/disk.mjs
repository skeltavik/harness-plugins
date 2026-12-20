// Run only in a disposable child. Exit without shutdown handlers or SQLite close.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from '../fake-provider/index.mjs';
import { fake } from '../fake-provider/durable.mjs';
import { Store } from '../../src/storage/store.ts';
import { bridge, call } from './control.mjs';

const [phase, cut] = process.argv.slice(2);
const root = process.cwd();
assert.ok(root === process.env.HOME && root === process.env.TMPDIR);
assert.equal(readFileSync(join(root, 'fixture'), 'utf8'), 'offline');
globalThis.fetch = () => {
  throw Error('Network disabled');
};
const receipt = join(root, 'checkpoint.json');
const prior = phase === 'restore' ? JSON.parse(readFileSync(receipt, 'utf8')) : undefined;
const transport = fake();
const failed = ['failed', 'before-marker', 'after-anchor'].includes(cut);
if (!prior && cut === 'after-anchor') {
  const block = Store.prototype.blockRecovery;
  Store.prototype.blockRecovery = function (...args) {
    block.apply(this, args);
    assert.equal(api.state().phase, 'paused');
    writeFileSync(
      receipt,
      JSON.stringify({ file: f.manager.getSessionFile(), id: api.state().id, session }),
      { flag: 'wx' },
    );
    process.kill(process.pid, 'SIGKILL');
  };
}
const api = bridge(transport, (scoped) => {
  if (prior) return;
  // Stop at the public API boundary, before Pi sees the custom entry.
  const append = scoped.appendEntry;
  scoped.appendEntry = (type, data) => {
    if (
      (cut === 'unlinked' && type === 'rook/run-v1') ||
      (cut === 'before-marker' && type === 'rook/recovery-blocked-v1')
    ) {
      writeFileSync(
        receipt,
        JSON.stringify({ file: f.manager.getSessionFile(), id: api.state().id, session }),
        { flag: 'wx' },
      );
      process.kill(process.pid, 'SIGKILL');
    }
    return append(type, data);
  };
});
const cleanup = [];
const script = prior ? ['stop'] : ['stop', ...(failed ? ['length'] : [])];
const f = await fixture({ after: (fn) => cleanup.push(fn) }, script, {
  extensions: [api.extension],
  tools: ['rook'],
  disk: { root, file: prior?.file },
});
const act = (action, args) => call(f, { action, ...args });
const session = f.manager.getSessionId();
if (!prior) {
  await f.session.prompt('A'.repeat(14000));
  const mustCrashBeforeAppend = ['unlinked', 'before-marker', 'after-anchor'].includes(cut);
  await act('goal', { objective: 'Synthetic disk recovery' });
  await act('add', { taskId: 'a', title: 'Inspect' });
  await act('add', { taskId: 'b', title: 'Verify', after: ['a'] });
  await act('run');
  await act('accept', { taskId: 'a', evidence: 'verified on disk' });
  assert.deepEqual(transport.calls, ['generate']);
  const before = Buffer.byteLength(JSON.stringify(f.requests[0]));
  const file = f.manager.getSessionFile();
  assert.ok(file.startsWith(join(root, 'profile', 'sessions') + '/'));
  const kill = () => {
    assert.deepEqual(f.errors, []);
    const id = api.state().id;
    const entries = f.manager.getEntries();
    const boundary = entries.find((e) => e.type === 'compaction')?.id;
    if (cut === 'committed') assert.ok(boundary);
    if (cut === 'failed') assert.ok(api.blocked());
    writeFileSync(receipt, JSON.stringify({ file, id, session, before, boundary }), { flag: 'wx' });
    process.kill(process.pid, 'SIGKILL');
  };
  f.runtime.streamSimple = () => ({
    result: async () => {
      if (cut === 'preparing') kill();
      return failed
        ? { stopReason: 'error', content: [] }
        : { stopReason: 'stop', content: [{ type: 'text', text: 'synthetic disk handoff' }] };
    },
  });
  if (failed) await f.session.prompt('next');
  else await f.session.compact();
  assert.ok(!mustCrashBeforeAppend, 'missed interruption point');
  kill();
} else if (cut === 'unlinked') {
  assert.equal(session, prior.session);
  assert.equal(api.state(), undefined);
  assert.ok((await act('goals')).includes(prior.id));
  await assert.rejects(call(f, { action: 'open', runId: prior.id }, false), /not approved/);
  assert.equal(api.state(), undefined);
  await act('open', { runId: prior.id });
  assert.equal(api.state().id, prior.id);
  assert.equal(api.state().phase, 'paused');
  assert.equal(f.requests.length, 0);
  assert.deepEqual(transport.calls, []);
} else {
  assert.equal(session, prior.session);
  assert.equal(api.state().id, prior.id);
  assert.equal(api.state().tasks[0].evidence, 'verified on disk');
  assert.deepEqual(api.state().tasks[1].after, ['a']);
  assert.deepEqual(transport.calls, []);
  assert.equal(f.requests.length, 0);
  const rows = readFileSync(prior.file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const markers = rows.filter((e) => e.customType === 'rook/recovery-blocked-v1');
  const boundaries = rows.filter((e) => e.type === 'compaction');
  assert.equal(markers.length, Number(cut === 'failed'));
  assert.equal(boundaries.length, Number(cut === 'committed'));
  assert.equal(api.blocked(), failed, 'SQLite and Pi must agree on recovery after restart');
  if (cut === 'committed') {
    assert.equal(boundaries[0].id, prior.boundary);
    assert.match(boundaries[0].summary, /verified on disk/);
    await f.session.prompt('continue');
    assert.equal(f.requests.length, 1);
    const sent = JSON.stringify(f.requests[0]);
    assert.match(sent, /synthetic disk handoff/);
    assert.ok(Buffer.byteLength(sent) < prior.before);
    await act('resume');
    await act('accept', { taskId: 'b', evidence: 'checked after restart' });
    assert.equal(api.state().phase, 'completed');
    await assert.rejects(act('resume'), /No executable task/);
    assert.deepEqual(transport.calls, ['generate']);
  } else if (failed) {
    const phaseAtExit = cut === 'after-anchor' ? 'paused' : 'blocked';
    assert.equal(api.state().phase, phaseAtExit);
    await assert.rejects(act('resume'), /healthy/);
    await f.session.prompt('must not dispatch');
    assert.equal(f.requests.length, 0);
    f.runtime.streamSimple = () => ({
      result: async () => ({ stopReason: 'stop', content: [{ type: 'text', text: 'repaired handoff' }] }),
    });
    await f.session.compact();
    assert.equal(api.blocked(), false);
    await f.session.reload();
    assert.equal(api.blocked(), false);
    assert.equal(api.state().phase, phaseAtExit);
    assert.equal(api.state().tasks[0].evidence, 'verified on disk');
    assert.equal(f.requests.length, 0);
    assert.deepEqual(transport.calls, []);
  } else {
    assert.equal(api.state().phase, 'paused');
    assert.ok(
      rows.some(
        (e) =>
          e.type === 'message' &&
          e.message.role === 'user' &&
          JSON.stringify(e.message.content).includes('A'.repeat(14000)),
      ),
    );
  }
}
if (prior) {
  assert.deepEqual(f.errors, []);
  await f.session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
  for (const fn of cleanup.reverse()) await fn();
  console.log('verified ' + cut);
}
