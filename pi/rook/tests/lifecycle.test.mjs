import test from 'node:test';
import assert from 'node:assert/strict';
import { traceRun } from './lifecycle/trace.mjs';
import { fixture } from './fake-provider/index.mjs';

import { incident } from './fixtures/incident-20-dec/index.mjs';

test('incident replay: Pi alone stops when compaction fails', async (t) => {
  const script = incident();
  const f = await traceRun(t, script, 'cancel');
  await f.session.prompt('next');
  assert.equal(f.requests.length, 2);
  assert.equal(script.length, 812);
  assert.ok(f.trace.includes('session_compact_failed'));
});

for (const [mode, script, count, events] of [
  ['normal', ['stop'], 1, ['turn_end', 'agent_end', 'agent_before_settle', 'agent_settled']],
  [
    'recover',
    ['length', 'stop'],
    2,
    [
      'agent_end',
      'session_before_compact',
      'session_compact',
      'agent_start',
      'agent_before_settle',
      'agent_settled',
    ],
  ],
  [
    'cancel',
    ['length'],
    1,
    ['agent_end', 'session_before_compact', 'session_compact_failed', 'agent_before_settle', 'agent_settled'],
  ],
  ['error', ['error'], 1, ['agent_end', 'agent_before_settle', 'agent_settled']],
  ['throw', ['stop'], 1, ['before_provider_request', 'turn_end']],
  ['abort', [], 0, ['before_provider_request', 'agent_settled']],
])
  test('Pi boundary: ' + mode, async (t) => {
    const f = await traceRun(t, script, mode);
    t.diagnostic(JSON.stringify({ requests: f.requests.length, events: f.trace, errors: f.errors }));
    assert.equal(f.requests.length, count);
    if (mode === 'throw') assert.match(f.errors.join(' '), /not a veto/);
    else assert.deepEqual(f.errors, []);
    let i = -1;
    for (const name of events) {
      i = f.trace.indexOf(name, i + 1);
      assert.notEqual(i, -1, name);
    }
  });
test('reload replaces the extension lifecycle without sending a request', async (t) => {
  const f = await fixture(t, []);
  await f.session.reload();
  assert.equal(f.trace.filter((x) => x === 'session_start').length, 2);
  assert.equal(f.requests.length, 0);
});
test('Escape equivalent during an active stream skips the settlement proposal', async (t) => {
  const f = await fixture(t, [
    ({ session }) => {
      void session.abort();
      return 'aborted';
    },
  ]);
  await f.session.prompt('fixture');
  assert.equal(f.requests.length, 1);
  assert.ok(!f.trace.includes('agent_before_settle'));
  assert.equal(f.trace.at(-1), 'agent_settled');
});
test('real tool batch and queued user follow-up', async (t) => {
  const f = await fixture(
    t,
    [
      {
        reason: 'toolUse',
        content: [{ type: 'toolCall', id: 'a', name: 'read', arguments: { path: 'missing' } }],
      },
      async ({ session }) => {
        await session.followUp('user follow-up');
        return 'stop';
      },
      'stop',
    ],
    { tools: ['read'] },
  );
  await f.session.prompt('fixture');
  assert.equal(f.requests.length, 3);
  assert.ok(f.requests[1].input.some((m) => m.role === 'toolResult'));
  assert.equal(f.trace.filter((x) => x === 'agent_before_settle').length, 1);
});
