import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { activity } from '../src/pi/diagnostics.ts';
import { readFileSync } from 'node:fs';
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
    { id: '2', title: 'second', after: ['1'], importedStatus: 'in_progress' },
    { id: '1', title: 'first', after: [], importedStatus: 'completed' },
  ]);
  assert.ok(!JSON.stringify(r).includes('never replay'));
  assert.deepEqual(
    legacyPlan(entries, ['1']).tasks.map((t) => t.id),
    ['1'],
  );
  assert.throws(() => legacyPlan(entries, ['2']), /missing/);
  assert.throws(() => legacyPlan(entries, ['3']), /Unknown/);
  entries[2].data.tasks[1].blockedBy = [2];
  assert.throws(() => legacyPlan(entries), /Cyclic/);
});
test('rotating diagnostics allow only event names, not prompts or arbitrary strings', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rook-log-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const record = activity(dir, 1);
  record('session_start');
  record('turn_end: prompt');
  record('agent_end');
  const log = join(dir, 'rook/activity.jsonl');
  const rows = [log + '.1', log].map((f) => JSON.parse(readFileSync(f, 'utf8')));
  assert.deepEqual(
    rows.map((row) => row.event),
    ['session_start', 'agent_end'],
  );
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(), ['event', 'time', 'version']);
});
test('opt-in aliases route to the same controller without taking an existing command', async (t) => {
  const transport = [];
  let api;
  const f = await fixture(t, [], {
    extensions: [
      (pi) => {
        pi.registerCommand('context', {
          handler: async () => {
            transport.push('existing');
          },
        });
      },
      (pi, dir) => {
        api = attach(pi, dir, undefined, { aliases: true });
      },
    ],
  });
  await f.session.prompt('/goal alias goal');
  assert.equal(api.state()?.objective, 'alias goal');
  await f.session.prompt('/context');
  await f.session.prompt('/codex-compact status');
  assert.deepEqual(transport, ['existing']);
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.errors, []);
});
test('approved selection imports only prerequisites with no worker or goal prompt', async (t) => {
  let api;
  const f = await fixture(t, [], {
    extensions: [
      (pi, dir) => {
        api = attach(pi, dir);
      },
    ],
  });
  f.manager.appendCustomEntry('pi-goal', { goal: { objective: 'fixture' } });
  f.manager.appendCustomEntry('rpiv-todo-state', {
    tasks: [
      { id: 1, subject: 'included', status: 'completed' },
      { id: 2, subject: 'unselected', status: 'pending' },
    ],
  });
  const runner = f.session.extensionRunner;
  const ctx = runner.createCommandContext();
  const notices = [];
  const apply = (args) =>
    runner
      .getCommand('rook')
      .handler(args, {
        ...ctx,
        hasUI: true,
        ui: {
          ...ctx.ui,
          notify: (s) => notices.push(s),
          confirm: async (_, s) => s.includes('included') && !s.includes('unselected'),
        },
      });
  await apply('import 1');
  assert.equal(api.state(), undefined);
  assert.match(notices[0], /completed/);
  await apply('import confirm 1');
  await f.session.reload();
  assert.equal(api.state().phase, 'paused');
  assert.deepEqual(
    api.state().tasks.map((t) => t.id),
    ['1'],
  );
  assert.equal(api.state().tasks[0].evidence, undefined);
  assert.deepEqual(f.requests, []);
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
