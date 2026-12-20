import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Controller } from '../src/work/controller.ts';
import { Patches, pin } from '../src/workers/patch.ts';
import { fake } from './fake-provider/durable.mjs';

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), 'rook-workers-')),
    profile = join(root, 'profile'),
    dir = join(root, 'work');
  mkdirSync(profile);
  mkdirSync(dir);
  const c = new Controller(profile, dir);
  c.create('review');
  c.apply({ type: 'add', task: { id: 'A', after: [], title: 'review source' } });
  t.after(async () => {
    await c.close();
    rmSync(root, { recursive: true, force: true });
  });
  const file = join(dir, 'src.ts');
  writeFileSync(join(dir, 'other.ts'), 'should not appear in the worktree');
  writeFileSync(file, 'initial\n');
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Rook',
        '-c',
        'user.email=rook@example.invalid',
        '-C',
        dir,
        ...args,
      ],
      { env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } },
    );
  return { c, profile, dir, file, git };
}

test(
  'real Durable dispatch exposes only selected snapshots, rejects ungranted reads and has no shell',
  { timeout: 5000 },
  async (t) => {
    const { c } = workspace(t);
    const f = fake({
      tools: ['src.ts', 'other.ts'].map((path, i) => ({
        type: 'toolCall',
        id: 'read' + i,
        name: 'read_source',
        arguments: { path },
      })),
    });
    const requests = [];
    const old = f.models.streamSimple;
    f.models.streamSimple = (m, ctx, o) => {
      requests.push(structuredClone(ctx));
      return old(m, ctx, o);
    };
    await c.run(f.models, f.models.getModel(), ['src.ts']);
    assert.equal(requests.length, 3);
    assert.match(JSON.stringify(requests[0]), /read_source/);
    assert.doesNotMatch(JSON.stringify(requests[0]), /bash|subagent|write_file/);
    assert.match(JSON.stringify(requests[1]), /initial/);
    assert.match(JSON.stringify(requests[2]), /Source not granted/);
    assert.doesNotMatch(JSON.stringify(requests[2]), /should not appear/);
    assert.equal(c.state.actions, 3);
    assert.equal(c.state.used, 60);
  },
);
test('two isolated workers return distinct structured reports and charge the same budget', async (t) => {
  const { c } = workspace(t),
    f = fake(),
    prompts = [];
  const old = f.models.streamSimple;
  f.models.streamSimple = (m, ctx, o) => {
    prompts.push(JSON.stringify(ctx.messages));
    return old(m, ctx, o);
  };
  const result = JSON.parse(await c.run(f.models, f.models.getModel(), ['src.ts'], 'review'));
  assert.equal(result.length, 2);
  assert.notEqual(result[0].id, result[1].id);
  assert.notEqual(prompts[0], prompts[1]);
  assert.equal(
    prompts.some((p) => p.includes('synthetic answer')),
    false,
  );
  assert.equal(c.state.actions, 2);
  assert.equal(c.state.used, 40);
  assert.deepEqual(
    c.store.workers(c.state.id).map((w) => w.confirmed),
    [true, true],
  );
  await assert.rejects(c.run(f.models, f.models.getModel(), [], 'review'), /Accept or reject/);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(c.store.pending(c.state.id), []);
});
test('an in-flight worker reserves its share of the parent token budget', { timeout: 5000 }, async (t) => {
  const { c } = workspace(t);
  c.state.limits.tokens = 14000;
  const f = fake({ stall: true });
  await assert.rejects(c.run(f.models, f.models.getModel(), [], 'review'));
  assert.equal(f.calls.length, 1);
  assert.equal(c.state.phase, 'blocked');
});
test('parent stop cancels both active workers with no extra generation', { timeout: 5000 }, async (t) => {
  const { c } = workspace(t),
    f = fake({ stall: true });
  const promise = c.run(f.models, f.models.getModel(), [], 'review');
  while (f.calls.length < 2) await new Promise((r) => setTimeout(r, 5));
  c.apply({ type: 'stop', reason: 'operator' });
  await assert.rejects(promise);
  assert.equal(c.state.phase, 'cancelled');
  assert.equal(f.calls.length, 2);
});
test('a failed reader does not resubmit the parent', async (t) => {
  const { c } = workspace(t),
    f = fake({ reason: 'error' });
  await assert.rejects(c.run(f.models, f.models.getModel(), [], 'review'));
  assert.equal(c.state.phase, 'blocked');
  assert.ok(f.calls.length <= 2);
});
test('non-Git projects cannot launch a writer', async (t) => {
  const { c } = workspace(t),
    f = fake();
  await assert.rejects(c.run(f.models, f.models.getModel(), ['src.ts'], 'propose'));
  assert.deepEqual(f.calls, []);
});
test('an external Git filter blocks proposal creation without invoking a worker', async (t) => {
  const { c, git } = workspace(t),
    f = fake();
  git('init', '-q');
  git('add', 'src.ts');
  git('commit', '-qm', 'base');
  git('config', 'filter.synthetic.clean', 'false');
  await assert.rejects(c.run(f.models, f.models.getModel(), ['src.ts'], 'propose'), /helpers/);
  assert.deepEqual(f.calls, []);
});
test('a Durable proposal stays out of the parent workspace until approved', async (t) => {
  const { c, profile, dir, file, git } = workspace(t),
    f = fake({ text: JSON.stringify({ content: 'proposed source\n' }) });
  git('init', '-q');
  git('add', 'src.ts');
  git('commit', '-qm', 'base');
  const result = await c.run(f.models, f.models.getModel(), ['src.ts'], 'propose');
  const id = result.split(' ').at(-1);
  const patches = new Patches(dir, profile, c.state.id);
  assert.match(patches.inspect(id).patch, /proposed source/);
  assert.equal(readFileSync(file, 'utf8'), 'initial\n');
  patches.finish(id, 'discard');
  assert.equal(readFileSync(file, 'utf8'), 'initial\n');
});
test(
  'timeout stops an in-flight worker batch without repeating the request',
  { timeout: 3000 },
  async (t) => {
    const { c } = workspace(t),
      f = fake({ stall: true });
    c.state.deadline = Date.now() + 100;
    const keepAlive = setInterval(() => {}, 100);
    try {
      await assert.rejects(c.run(f.models, f.models.getModel(), [], 'review'));
    } finally {
      clearInterval(keepAlive);
    }
    assert.equal(c.state.phase, 'blocked');
    assert.ok(f.calls.length <= 2);
  },
);
test('worktree proposal requires an exact approval, exclusive claim and unchanged base', (t) => {
  const { dir, file, profile, git } = workspace(t);
  git('init', '-q');
  git('add', 'src.ts', 'other.ts');
  git('commit', '-qm', 'base');
  const repo = new Patches(dir, profile, 'run'),
    base = pin(dir, 'src.ts');
  const m = repo.stage(base, 'proposal\n');
  assert.match(repo.inspect(m.id).patch, /\+proposal/);
  assert.throws(() => repo.stage(base, 'other'), /EEXIST/);
  assert.throws(() => repo.finish(m.id, 'wrong'), /digest/);
  assert.equal(readFileSync(file, 'utf8'), 'initial\n');
  writeFileSync(file, 'operator\n');
  assert.throws(() => repo.finish(m.id, m.hash), /clean/);
  assert.equal(readFileSync(file, 'utf8'), 'operator\n');
  writeFileSync(file, 'initial\n');
  repo.finish(m.id, m.hash);
  assert.equal(readFileSync(file, 'utf8'), 'proposal\n');
  assert.throws(() => repo.finish(m.id, m.hash));
});
