import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withGoalGuard } from '../src/goal.ts';

function guard() {
  const handlers = new Map();
  const warnings = [];
  const ctx = { hasPendingMessages: () => false, ui: { notify: text => warnings.push(text) } };
  withGoalGuard(pi => {
    pi.on('agent_end', () => pi.sendMessage({
      customType: 'pi-goal-event', details: { kind: 'continuation' },
    }, { triggerTurn: true }));
  })({ on: (name, fn) => handlers.set(name, fn) });
  const emit = (name, event = {}) => handlers.get(name)(event, ctx);
  emit('agent_start');
  function turn(toolResults = [], stopReason = toolResults.length ? 'toolUse' : 'stop') {
    emit('turn_start');
    emit('turn_end', { message: { role: 'assistant', stopReason }, outcome: 'completed', toolResults });
  }
  function settle(outcome = 'completed') {
    emit('agent_end');
    return emit('agent_before_settle', { entries: [], context: { pendingMessages: [] }, outcome });
  }
  return { emit, turn, settle, warnings };
}

const work = { toolName: 'read', isError: false };

test('later successful work or compaction recovers a failed compaction', () => {
  for (const recovery of ['work', 'compaction']) {
    const g = guard();
    g.emit('session_compact_failed');
    if (recovery === 'work') g.turn([work]);
    else g.emit('session_compact');
    g.turn();
    assert.equal(g.settle()?.continue, true);
    assert.deepEqual(g.warnings, []);
  }
});

test('earlier work, failed tools and goal bookkeeping cannot clear a later failure', () => {
  const g = guard();
  g.turn([work]);
  g.emit('session_compact_failed');
  g.turn([{ ...work, isError: true }, { toolName: 'get_goal', isError: false }]);
  g.turn();
  assert.equal(g.settle(), undefined);
  assert.match(g.warnings[0], /compaction/);
});

test('recovery still requires a clean final turn', () => {
  for (const reason of ['error', 'aborted', 'length']) {
    const g = guard();
    g.emit('session_compact_failed');
    g.turn([work]);
    g.turn([], reason);
    assert.equal(g.settle(reason === 'length' ? 'completed' : reason), undefined);
    assert.match(g.warnings[0], new RegExp(reason));
  }
});

test('successful compactions alone cannot bypass the three-step limit', () => {
  const g = guard();
  for (let i = 0; i < 3; i++) {
    g.turn();
    assert.equal(g.settle()?.continue, true);
    g.emit('agent_start');
    g.emit('session_compact');
  }
  g.turn();
  assert.equal(g.settle(), undefined);
  assert.match(g.warnings[0], /three consecutive steps/);
});
