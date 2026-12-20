import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdtempSync, mkdirSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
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
// Simulate missed heartbeats by expiring only the disposable lease on a separate
// SQLite connection. Never advance the deadline, mock the host clock or wait for a timer.
function expire(profile, dir, takeover) {
  const db = new DatabaseSync(join(profile, 'rook.sqlite'));
  try {
    assert.equal(db.prepare('UPDATE leases SET expires=0 WHERE project=?').run(dir).changes, 1);
  } finally {
    db.close();
  }
  if (takeover) assert.equal(takeover.store.lease(dir, 'successor', Date.now(), 60000), true);
}

for (const takeover of [false, true])
  test(
    'lost lease prevents a second generation ' + (takeover ? 'after takeover' : 'without a new owner'),
    async (t) => {
      const { c, profile, dir } = workspace(t);
      const b = new Controller(profile, dir);
      t.after(() => b.close());
      const f = fake({
        tools: [{ type: 'toolCall', id: 'read', name: 'read_source', arguments: { path: 'src.ts' } }],
      });
      const generate = f.models.streamSimple;
      f.models.streamSimple = (...args) => {
        const stream = generate(...args);
        if (f.calls.length === 1) expire(profile, dir, takeover ? b : undefined);
        return stream;
      };
      const outcome = await Promise.allSettled([c.run(f.models, f.models.getModel(), ['src.ts'])]);
      assert.deepEqual(f.calls, ['generate']);
      assert.equal(outcome[0].status, 'rejected');
      assert.equal(c.state.phase, 'blocked');
      assert.ok(c.state.review && !c.state.review.result);
      assert.equal(c.state.actions, 1);
      assert.equal(c.store.pending(c.state.id).length, 1);
      if (takeover) assert.equal(b.store.lease(dir, 'third', Date.now(), 60000), false);
      await assert.rejects(c.run(f.models, f.models.getModel()), /Unconfirmed/);
      assert.deepEqual(f.calls, ['generate']);
    },
  );

test('takeover during dispatch commit prevents the first transport call', async (t) => {
  const { c, profile, dir } = workspace(t),
    f = fake();
  const b = new Controller(profile, dir);
  t.after(() => b.close());
  const save = c.store.save.bind(c.store);
  let interrupted = false;
  c.store.save = (state, intent) => {
    save(state, intent);
    if (!interrupted && state.actions === 1) {
      interrupted = true;
      expire(profile, dir, b);
    }
  };
  await assert.rejects(c.run(f.models, f.models.getModel()));
  assert.ok(interrupted);
  assert.deepEqual(f.calls, []);
  assert.equal(c.state.phase, 'blocked');
  assert.equal(c.store.pending(c.state.id).length, 1);
  assert.equal(b.store.lease(dir, 'third', Date.now(), 60000), false);
});
test('takeover during report storage preserves the receipt but cannot publish stale evidence', async (t) => {
  const { c, profile, dir } = workspace(t),
    f = fake();
  const b = new Controller(profile, dir);
  t.after(() => b.close());
  const put = c.reports.put.bind(c.reports);
  c.reports.put = (text) => {
    const id = put(text);
    expire(profile, dir, b);
    return id;
  };
  await assert.rejects(c.run(f.models, f.models.getModel()), /lease expired or lost/);
  assert.deepEqual(f.calls, ['generate']);
  assert.equal(c.state.phase, 'blocked');
  assert.equal(c.state.review.result, undefined);
  assert.deepEqual(c.store.pending(c.state.id), []);
  await assert.rejects(c.run(f.models, f.models.getModel()), /Accept or reject/);
  assert.deepEqual(f.calls, ['generate']);
});
test('lease takeover after a writer receipt cannot stage a late proposal', async (t) => {
  const { c, profile, dir, file, git } = workspace(t);
  const b = new Controller(profile, dir);
  t.after(() => b.close());
  git('init', '-q');
  git('add', 'src.ts');
  git('commit', '-qm', 'base');
  const f = fake({ text: JSON.stringify({ content: 'late replacement\n' }) });
  const confirm = c.store.confirm.bind(c.store);
  c.store.confirm = (...args) => {
    confirm(...args);
    expire(profile, dir, b);
  };
  const outcome = await Promise.allSettled([c.run(f.models, f.models.getModel(), ['src.ts'], 'propose')]);
  assert.equal(existsSync(join(profile, 'patches')), false, 'stale writer created a worktree');
  assert.equal(outcome[0].status, 'rejected');
  assert.equal(c.state.phase, 'blocked');
  assert.equal(c.store.workers(c.state.id)[0].confirmed, true);
  assert.equal(c.state.review.result, undefined);
  assert.equal(readFileSync(file, 'utf8'), 'initial\n');
  assert.deepEqual(f.calls, ['generate']);
  assert.equal(b.store.lease(dir, 'third', Date.now(), 60000), false);
});

test('writer losing the workspace lease after recording intent never applies or discards the patch', (t) => {
  const { c, profile, dir, file, git } = workspace(t);
  const successor = new Controller(profile, dir);
  t.after(() => successor.close());
  git('init', '-q');
  git('add', 'src.ts');
  git('commit', '-qm', 'base');
  const repo = new Patches(dir, profile, c.state.id);
  const m = repo.stage(pin(dir, 'src.ts'), 'synthetic replacement\n');
  const intent = join(profile, 'patches', m.id + '.intent');
  assert.throws(
    () =>
      c.withWorkspace((checkOwner) => {
        repo.finish(m.id, m.hash, () => {
          if (existsSync(intent)) expire(profile, dir, successor);
          checkOwner();
        });
      }),
    /lease expired or lost/,
  );
  assert.equal(readFileSync(file, 'utf8'), 'initial\n');
  assert.equal(readFileSync(intent, 'utf8'), m.hash);
  assert.ok(existsSync(repo.inspect(m.id).tree));
  assert.equal(successor.store.lease(dir, 'third', Date.now(), 60000), false);
  assert.throws(() => repo.finish(m.id, 'discard'), /uncertain/);
});

test('lease renewal cannot acquire a missing, released or expired lease', (t) => {
  const { c, dir } = workspace(t);
  const s = c.store;
  assert.equal(s.renew(dir, 'a', 1, 10), false);
  assert.equal(s.lease(dir, 'a', 1, 10), true);
  assert.equal(s.renew(dir, 'a', 10, 10), true);
  assert.equal(s.renew(dir, 'a', 20, 10), false);
  assert.equal(s.lease(dir, 'b', 20, 10), true);
  assert.equal(s.renew(dir, 'a', 21, 10), false);
  s.release(dir, 'b');
  assert.equal(s.renew(dir, 'a', 22, 10), false);
});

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
