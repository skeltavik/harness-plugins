import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fake-provider/index.mjs';
import { fake } from './fake-provider/durable.mjs';
import { bridge, call } from './fixtures/control.mjs';
const request = (args) => ({
  reason: 'toolUse',
  content: [{ type: 'toolCall', id: 'r-' + args.action, name: 'rook', arguments: args }],
});
test('a real Pi model tool call creates a goal and gets a result without invoking a custom command', async (t) => {
  const transport = fake(),
    api = bridge(transport);
  const f = await fixture(t, [request({ action: 'goal', objective: 'agent task' }), 'stop'], {
    tools: ['rook'],
    extensions: [api.extension],
  });
  await f.session.prompt('fixture');
  assert.equal(api.state()?.objective, 'agent task');
  assert.equal(f.requests.length, 2);
  assert.match(JSON.stringify(f.requests[1].input), /Awaiting explicit start/);
  assert.deepEqual(f.session.extensionRunner.getRegisteredCommands(), []);
  assert.deepEqual(transport.calls, []);
  assert.deepEqual(f.errors, []);
});
test(
  'model-issued compact makes exactly one bounded handoff after settlement and does not continue',
  { timeout: 5000 },
  async (t) => {
    const transport = fake(),
      api = bridge(transport);
    const f = await fixture(t, [request({ action: 'compact' }), 'stop'], {
      tools: ['rook'],
      extensions: [api.extension],
    });
    let summaries = 0;
    f.runtime.streamSimple = () => ({
      result: async () => {
        summaries++;
        return { stopReason: 'stop', content: [{ type: 'text', text: 'agent handoff' }] };
      },
    });
    await f.session.prompt('compact now ' + 'A'.repeat(4096));
    for (let i = 0; i < 100 && f.session.isCompacting; i++)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.match(await call(f, { action: 'health' }), /ready .*compacted/);
    assert.equal(summaries, 1);
    assert.equal(f.requests.length, 1);
    assert.equal(f.trace.filter((e) => e === 'session_start').length, 1);
    const boundaries = f.manager.getBranch().filter((e) => e.type === 'compaction');
    assert.equal(boundaries.length, 1);
    assert.match(boundaries[0].summary, /agent handoff/);
    assert.deepEqual(transport.calls, []);
    assert.deepEqual(f.errors, []);
  },
);
test('model-issued rollback is executed once at settlement, not by a follow-up or host reload', async (t) => {
  const api = bridge(fake());
  const f = await fixture(t, [request({ action: 'rollback' }), 'stop'], {
    tools: ['rook'],
    extensions: [api.extension],
  });
  await call(f, { action: 'goal', objective: 'preserve' });
  const id = api.state().id;
  await call(f, { action: 'reload' });
  assert.match(await call(f, { action: 'health' }), /generation 2/);
  await f.session.prompt('restore');
  assert.match(await call(f, { action: 'health' }), /generation 3 .*rollback applied/);
  assert.equal(api.state().id, id);
  assert.equal(f.trace.filter((e) => e === 'session_start').length, 1);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.errors, []);
});
test(
  'an in-process agent can inspect and roll back a fault even when no foreground request is allowed',
  { timeout: 5000 },
  async (t) => {
    let version = 0;
    const api = bridge(fake(), (scoped) => {
      if (++version === 2)
        scoped.on('turn_start', () => {
          throw Error('offline injection');
        });
    });
    let bus;
    const f = await fixture(t, [], {
      tools: ['rook'],
      extensions: [
        api.extension,
        (pi) => {
          bus = pi.events;
        },
      ],
    });
    const send = (action) => new Promise((reply) => bus.emit('rook:control', { action, reply }));
    await call(f, { action: 'goal', objective: 'recovery' });
    await call(f, { action: 'reload' });
    await f.session.prompt('fault');
    assert.match((await send('health')).value, /generation 2 .*paused/);
    assert.deepEqual(f.requests, []);
    assert.equal((await send('integrate')).ok, false);
    assert.equal((await send('reload')).ok, false);
    assert.equal((await send('rollback')).ok, true);
    assert.match((await send('health')).value, /generation 3/);
    assert.equal(api.state().objective, 'recovery');
    assert.equal(f.requests.length, 0);
  },
);
test(
  'a busy recovery bus cannot leave a rollback waiting for an unrelated future turn',
  { timeout: 5000 },
  async (t) => {
    const api = bridge(fake());
    let bus;
    const f = await fixture(t, ['stop', 'stop'], {
      tools: ['rook'],
      extensions: [
        api.extension,
        (pi) => {
          bus = pi.events;
        },
      ],
    });
    const send = (action) => new Promise((reply) => bus.emit('rook:control', { action, reply }));
    await call(f, { action: 'reload' });
    await f.session.prompt('A'.repeat(4096));
    const entered = Promise.withResolvers(),
      release = Promise.withResolvers();
    f.runtime.streamSimple = () => ({
      result: async () => {
        entered.resolve();
        await release.promise;
        return { stopReason: 'stop', content: [{ type: 'text', text: 'handoff' }] };
      },
    });
    const compact = f.session.compact();
    await entered.promise;
    let response;
    try {
      assert.equal(f.session.isCompacting, true);
      response = await send('rollback');
    } finally {
      release.resolve();
      await compact;
    }
    assert.equal(response.ok, false);
    assert.doesNotMatch((await send('health')).value, /pending/);
    await f.session.prompt('unrelated');
    assert.match((await send('health')).value, /generation 2 .*ready/);
    assert.equal(f.requests.length, 2);
    assert.equal((await send('rollback')).ok, true);
    assert.match((await send('health')).value, /generation 3 .*ready/);
    assert.deepEqual(f.errors, []);
  },
);
test('agent cannot approve its own work or grant files; controls never widen permissions', async (t) => {
  const transport = fake(),
    api = bridge(transport),
    f = await fixture(t, [], { tools: ['rook'], extensions: [api.extension] });
  await call(f, { action: 'goal', objective: 'approval' });
  await call(f, { action: 'add', taskId: 'a', title: 'inspect' });
  for (const action of ['run', 'propose', 'review', 'reload', 'accept', 'discard', 'settings']) {
    await assert.rejects(
      call(
        f,
        { action, taskId: 'a', evidence: 'invented', patchId: 'id', component: 'guardian', setting: 'off' },
        false,
      ),
      /approval/,
    );
  }
  assert.equal(api.state().tasks[0].evidence, undefined);
  assert.deepEqual(transport.calls, []);
  assert.deepEqual(f.requests, []);
});
