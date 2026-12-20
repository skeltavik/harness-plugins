import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './fixture.mjs';
import { withGoalGuard } from '../src/goal.ts';
import compact from '../src/index.ts';

// Same microtask and event contract as pi-goal 0.1.7. No second agent loop.
function goal(pi) {
  pi.on('agent_end', (_, ctx) => {
    if (!ctx.hasPendingMessages()) queueMicrotask(() => pi.sendMessage({
      customType: 'pi-goal-event', display: true, content: 'next step', details: { kind: 'continuation' },
    }, { triggerTurn: true, deliverAs: 'followUp' }));
  });
}
const extensions = [compact, withGoalGuard(goal)];
const continuations = f => f.manager.getBranch().filter(e => e.customType === 'pi-goal-event');
for (const reason of ['error','length','aborted']) {
  test('Goal: no automatic continuation after ' + (reason==='length'?'length and failed recovery':reason), {timeout: 5000}, async t => {
    const f = await fixture(t, [reason, 'stop'], {extensions:[...extensions, pi => {
      pi.on('session_before_compact', () => ({cancel:true}));
    }]});
    await f.session.prompt('fixture');
    assert.equal(f.requests.length, 1, JSON.stringify(f.trace));
    assert.equal(continuations(f).length, 0);
    if (reason === 'length') assert.ok(f.trace.includes('session_compact_failed'));
    assert.deepEqual(f.errors, []);
  });
}
test('Goal: an active abort skips settlement and discards the queued proposal', async t => {
  const script = [({session}) => { void session.abort(); return 'aborted'; }, 'stop'];
  const f = await fixture(t, script, {extensions});
  await f.session.prompt('fixture');
  assert.equal(f.requests.length, 1);
  assert.equal(continuations(f).length, 0);
  assert.equal(f.trace.includes('agent_before_settle'), false);
  assert.equal(f.trace.at(-1), 'agent_settled');
  assert.deepEqual(f.errors, []);
});
test('Goal: Pi alone retries recovery, then one clean stop permits one continuation', async t => {
  const f = await fixture(t, ['length','stop','error'], {extensions:[...extensions, pi => {
    pi.on('session_before_compact', ({preparation:p}) => ({compaction: {
      firstKeptEntryId:p.firstKeptEntryId, tokensBefore:p.tokensBefore, summary:'portable handoff',
    }}));
  }]});
  await f.session.prompt('fixture');
  assert.equal(f.requests.length, 3);
  assert.equal(continuations(f).length, 1);
  assert.match(JSON.stringify(f.requests[2]), /next step/);
  assert.doesNotMatch(JSON.stringify(f.requests[1]), /next step/);
  assert.deepEqual(f.errors, []);
});
test('Goal: stop a chain of empty-work continuations without completing the goal', async t => {
  const f = await fixture(t, Array(6).fill('stop'), {extensions});
  await f.session.prompt('fixture');
  assert.equal(f.requests.length, 4);
  assert.equal(continuations(f).length, 3);
  assert.deepEqual(f.errors, []);
});
test('Subagent completion queued at agent_end takes precedence over a stale goal continuation', async t => {
  let first = true;
  const f = await fixture(t, ['stop','error'], {extensions:[...extensions, pi => {
    pi.on('agent_end', () => {
      if (!first) return;
      first = false;
      pi.sendMessage({customType:'subagent-notify',content:'worker complete',display:true}, {triggerTurn:true,deliverAs:'followUp'});
    });
  }]});
  await f.session.prompt('fixture');
  assert.equal(f.requests.length,2);
  assert.match(JSON.stringify(f.requests[1]), /worker complete/);
  assert.equal(continuations(f).length,0);
  assert.deepEqual(f.errors, []);
});
