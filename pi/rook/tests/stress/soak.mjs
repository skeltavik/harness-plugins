import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { VERSION } from '@earendil-works/pi-coding-agent';
import { fixture } from '../fake-provider/index.mjs';
import { fake } from '../fake-provider/durable.mjs';
import { bridge, call } from '../fixtures/control.mjs';

// One continuing session, not a series of empty contexts. Never use a wall clock
// override or count an unattended sleep as a day of exercised traffic.
const mode = process.argv[2];
assert.ok(['--smoke', '--accelerated', '--24h'].includes(mode), 'Pass --smoke, --accelerated or --24h');
assert.equal(VERSION, '1.10.0');
const full = mode === '--24h';
const cycles = mode === '--smoke' ? 4 : 288;
const interval = full ? 300_000 : 0;
const start = performance.now();
const watchdog = setTimeout(
  () => {
    console.error('Soak deadline exceeded');
    process.exit(1);
  },
  full ? 87_000_000 : 300_000,
);
watchdog.unref();
const wall = Date.now();
globalThis.fetch = () => {
  throw Error('Soak is offline');
};
const report = {
  mode,
  version: VERSION,
  revision: process.env.ROOK_TEST_REVISION ?? 'working tree',
  started: new Date(wall).toISOString(),
  cycles: 0,
  foreground: 0,
  summaries: 0,
  boundaries: 0,
  jobs: 0,
  maxJobBytes: 0,
  maxInputBytes: 0,
  peakKiB: 0,
};
const transport = fake();
const generate = transport.models.streamSimple;
transport.models.streamSimple = (model, ctx, options) => {
  const size = Buffer.byteLength(JSON.stringify(ctx));
  assert.ok(size < 16000, 'Job history grew beyond task budget');
  report.maxJobBytes = Math.max(report.maxJobBytes, size);
  return generate(model, ctx, options);
};
const script = [],
  cleanup = [],
  seen = new Set();
const api = bridge(transport);
try {
  const f = await fixture({ after: (fn) => cleanup.push(fn) }, script, {
    extensions: [api.extension],
    tools: ['rook'],
  });
  const act = (action, args = {}) => call(f, { action, ...args });
  assert.deepEqual(f.session.extensionRunner.getRegisteredCommands(), []);
  f.runtime.streamSimple = (_, ctx) => {
    assert.ok(Buffer.byteLength(ctx.messages[0].content) < 25000);
    report.summaries++;
    return {
      result: async () => ({
        content: [{ type: 'text', text: 'Bounded offline handoff.' }],
        stopReason: 'stop',
      }),
    };
  };
  const waitUntil = async (target) => {
    if (!full) return;
    while (performance.now() - start < target) await sleep(Math.max(1, target - (performance.now() - start)));
    assert.ok(
      Math.abs(Date.now() - wall - target) < 60000,
      'Missed interval: do not count sleep or downtime',
    );
  };
  for (let i = 0; i < cycles; i++) {
    await waitUntil(i * interval);
    await act('goal', { objective: 'Synthetic cycle ' + i });
    await act('add', { taskId: 'a', title: 'Inspect' });
    await act('add', { taskId: 'b', title: 'Verify', after: ['a'] });
    const id = api.state().id;
    assert.ok(!seen.has(id));
    seen.add(id);
    await act('run');
    assert.equal(api.state().phase, 'waiting_user');
    assert.ok(api.state().review?.result);
    await act('pause');
    await assert.rejects(act('run'), /Accept or reject/); // duplicate submission, even after a pause
    assert.equal(transport.calls.length, 1);
    await act('accept', { taskId: 'a', evidence: 'synthetic first check' });
    const previous = report.boundaries;
    for (let j = 0; j < 12; j++) {
      script.push('stop');
      await f.session.prompt('fixture ' + i + '/' + j + ' ' + 'x'.repeat(14000));
      assert.equal(f.requests.length, 1);
      const n = Buffer.byteLength(JSON.stringify(f.requests.pop()));
      assert.ok(n < 160000, 'Active input exceeded 160 kB');
      report.maxInputBytes = Math.max(report.maxInputBytes, n);
      report.foreground++;
      assert.equal(script.length, 0);
      assert.equal(api.blocked(), false);
    }
    report.boundaries += f.trace.filter((x) => x === 'session_compact').length;
    f.trace.length = 0;
    assert.ok(report.boundaries > previous, 'Expected automatic Pi compaction');
    if (i % 12 === 0) await f.session.reload();
    else await act('reload');
    assert.equal(api.state().id, id);
    assert.equal(api.state().tasks[0].evidence, 'synthetic first check');
    assert.equal(transport.calls.length, 1);
    await act('resume');
    assert.equal(api.state().review?.task, 'b');
    await act('accept', { taskId: 'b', evidence: 'synthetic second check' });
    await assert.rejects(act('resume'), /No executable task/); // completed task must not be sent again
    assert.equal(api.state().phase, 'completed');
    assert.deepEqual(transport.calls.splice(0), ['generate', 'generate']);
    assert.deepEqual(f.errors, []);
    report.jobs += 2;
    report.cycles++;
    report.peakKiB = process.resourceUsage().maxRSS;
    console.log(JSON.stringify({ ...report, elapsedMs: Math.round(performance.now() - start) }));
  }
  await waitUntil(cycles * interval);
  if (full) {
    await sleep(5);
    assert.ok(Date.now() - wall >= 86400000 && performance.now() - start >= 86400000);
  }
  await f.session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
  assert.deepEqual(f.errors, []);
} finally {
  for (const fn of cleanup.reverse()) await fn();
}
console.log(
  JSON.stringify({
    ...report,
    result: full ? '24h passed' : mode === '--accelerated' ? 'accelerated only' : 'smoke only',
    elapsedMs: Math.floor(performance.now() - start),
  }),
);
