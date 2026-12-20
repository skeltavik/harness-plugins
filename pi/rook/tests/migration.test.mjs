import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { legacyPlan } from '../src/storage/import.ts';
import { fixture } from './fake-provider/index.mjs';
import { attach } from '../src/pi/runtime.ts';

test('legacy import ignores continuation history, preserves budget and dependencies, requires new evidence', () => {
  const entries = [
    {
      type: 'custom',
      customType: 'pi-goal',
      data: { goal: { objective: 'test', status: 'active', tokenBudget: 42, tokensUsed: 20 } },
    },
    { type: 'custom_message', customType: 'pi-goal-event', content: 'never replay' },
    {
      type: 'custom',
      customType: 'rpiv-todo-state',
      data: {
        tasks: [
          { id: 2, subject: 'second', status: 'in_progress', blockedBy: [1] },
          { id: 1, subject: 'first', status: 'completed' },
        ],
      },
    },
  ];
  const r = legacyPlan(entries);
  assert.equal(r.phase, 'paused');
  assert.equal(r.used, 20);
  assert.equal(r.limits.tokens, 42);
  assert.deepEqual(r.tasks, [
    { id: '1', title: 'first', after: [] },
    { id: '2', title: 'second', after: ['1'] },
  ]);
  assert.ok(!JSON.stringify(r).includes('never replay'));
  entries[2].data.tasks[1].blockedBy = [2];
  assert.throws(() => legacyPlan(entries), /Cyclic/);
});
test('no UI never invents an answer', async (t) => {
  const f = await fixture(t, [], {
    tools: ['ask_user_question'],
    extensions: [
      (pi, dir) => {
        attach(pi, dir);
      },
    ],
  });
  const tool = f.session.agent.state.tools.find((t) => t.name === 'ask_user_question');
  assert.ok(tool);
  await assert.rejects(
    tool.execute('test', {
      questions: [
        {
          question: 'Choice?',
          options: [
            { label: 'A', description: 'one' },
            { label: 'B', description: 'two' },
          ],
        },
      ],
    }),
    /Waiting for operator/,
  );
});
test('single-entry profile and separate legacy rollback profile load with no model or user credentials', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rook-profile-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const probe = (name, settings = {}) => {
    const cwd = join(dir, name),
      profile = join(cwd, 'profile');
    mkdirSync(profile, { recursive: true });
    writeFileSync(join(profile, 'rook.json'), JSON.stringify(settings));
    return JSON.parse(
      execFileSync(
        process.execPath,
        [fileURLToPath(new URL('./fixtures/profile.mjs', import.meta.url)), name],
        {
          cwd,
          encoding: 'utf8',
          timeout: 20000,
          env: { PATH: process.env.PATH, HOME: cwd, PI_CODING_AGENT_DIR: profile },
        },
      ),
    );
  };
  const full = probe('full', { search: true });
  assert.equal(full.entries, 1);
  assert.deepEqual(full.commands.sort(), ['auto', 'autolearn', 'footer', 'next-prompt', 'rook']);
  assert.deepEqual(full.tools.sort(), [
    'ask_user_question',
    'learn_from_feedback',
    'load_skill',
    'manage_skill',
    'read_artifact',
    'recall_facts',
    'todo',
    'web_search',
  ]);
  const small = probe('small', {
    footer: false,
    memory: false,
    suggestions: false,
    dynamicContext: false,
    questions: false,
  });
  assert.deepEqual(small.tools.sort(), ['read_artifact', 'todo']);
  assert.deepEqual(small.commands.sort(), ['auto', 'rook']);
  const old = probe('rollback');
  assert.equal(old.entries, 5);
  assert.ok(old.commands.includes('codex-compact'));
  assert.ok(!old.commands.includes('rook'));
});
