// Separate from the fast suite: wait for the real 30-second execution leases.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  existsSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import processes, { spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { Controller } from '../../src/work/controller.ts';
import { Patches, pin } from '../../src/workers/patch.ts';
import { fake } from '../fake-provider/durable.mjs';

const windows = ['intent', 'before-receipt', 'after-receipt', 'report-file', 'review-state'];
const gitCuts = ['before-apply', 'after-apply'];
const paths = (dir) => ({
  profile: join(dir, 'private'),
  project: join(dir, 'work'),
  receipt: join(dir, 'receipt.json'),
});

async function child(cut) {
  const dir = process.cwd();
  assert.ok(dir === process.env.TMPDIR && dir === process.env.HOME);
  assert.equal(readFileSync(join(dir, 'fixture'), 'utf8'), 'offline');
  globalThis.fetch = () => {
    throw Error('Network disabled');
  };
  const { profile, project, receipt } = paths(dir);
  const terminate = (info) => {
    writeFileSync(receipt, JSON.stringify({ cut, ...info }), { flag: 'wx' });
    process.kill(process.pid, 'SIGKILL');
  };
  if (gitCuts.includes(cut)) {
    // Instrument only this test process, with the original Git executable.
    // Interrupt immediately before/after the real apply, never the dry run.
    const patches = new Patches(project, profile, 'fixture');
    const m = patches.stage(pin(project, 'example.ts'), 'approved replacement\n');
    const exec = processes.execFileSync;
    processes.execFileSync = function (file, args, ...options) {
      if (file === 'git' && args.at(-2) === 'apply' && args.at(-1) === '-') {
        if (cut === 'before-apply') terminate({ m });
        exec(file, args, ...options);
        terminate({ m });
      }
      return exec(file, args, ...options);
    };
    syncBuiltinESMExports();
    patches.finish(m.id, m.hash);
  } else {
    const c = new Controller(profile, project);
    const id = c.create('Offline interruption test');
    c.apply({ type: 'add', task: { id: 'check', title: 'Review', after: [] } });
    const f = fake();
    const exit = () => terminate({ id, calls: f.calls });
    const save = c.store.save.bind(c.store);
    c.store.save = (state, intent) => {
      save(state, intent);
      if (cut === 'intent' && intent) exit();
      if (cut === 'review-state' && state.review?.result) exit();
    };
    const confirm = c.store.confirm.bind(c.store);
    c.store.confirm = (...args) => {
      if (cut === 'before-receipt') exit();
      confirm(...args);
      if (cut === 'after-receipt') exit();
    };
    const put = c.reports.put.bind(c.reports);
    c.reports.put = (text) => {
      const result = put(text);
      if (cut === 'report-file') exit();
      return result;
    };
    await c.run(f.models, f.models.getModel());
  }
  assert.fail('Did not hit the requested crash point');
}

function crash(t, cut) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rook-kill-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const p = paths(dir);
  mkdirSync(p.project);
  writeFileSync(join(dir, 'fixture'), 'offline');
  const env = {
    PATH: process.env.PATH,
    HOME: dir,
    TMPDIR: dir,
    PI_CODING_AGENT_DIR: p.profile,
    PI_TELEMETRY: '0',
    PI_SKIP_VERSION_CHECK: '1',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
  };
  if (gitCuts.includes(cut)) {
    const git = (...args) =>
      processes.execFileSync(
        'git',
        [
          '-c',
          'core.hooksPath=/dev/null',
          '-c',
          'user.name=Rook',
          '-c',
          'user.email=rook@example.invalid',
          ...args,
        ],
        { cwd: p.project, env },
      );
    git('init', '-q');
    writeFileSync(join(p.project, 'example.ts'), 'original\n');
    git('add', 'example.ts');
    git('commit', '-qm', 'base');
  }
  const proc = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--child', cut], {
    cwd: dir,
    env,
    timeout: 10000,
    encoding: 'utf8',
  });
  assert.equal(proc.signal, 'SIGKILL', proc.stderr);
  const info = JSON.parse(readFileSync(p.receipt, 'utf8'));
  assert.equal(info.cut, cut);
  return { ...p, ...info };
}

if (process.argv[2] === '--child') await child(process.argv[3]);
else {
  for (const cut of gitCuts)
    test('uncertain Git integration: ' + cut, (t) => {
      const { profile, project, m } = crash(t, cut);
      const patch = new Patches(project, profile, 'fixture');
      assert.equal(readFileSync(join(profile, 'patches', m.id + '.intent'), 'utf8'), m.hash);
      const expected = cut === 'before-apply' ? 'original\n' : 'approved replacement\n';
      assert.equal(readFileSync(join(project, 'example.ts'), 'utf8'), expected);
      assert.throws(() => patch.finish(m.id, m.hash), /EEXIST|clean/);
      assert.throws(() => patch.finish(m.id, 'discard'), /uncertain/);
      assert.equal(readFileSync(join(project, 'example.ts'), 'utf8'), expected);
      assert.ok(existsSync(patch.inspect(m.id).tree));
    });
  test(
    'SQLite intent, generation receipt, artifact and review survive hard exits without replay',
    { timeout: 100000 },
    async (t) => {
      const cases = [];
      for (const cut of windows) {
        const record = crash(t, cut);
        cases.push(record);
        const { profile, project, id, calls } = record;
        assert.deepEqual(calls, cut === 'intent' ? [] : ['generate']);
        const c = new Controller(profile, project);
        try {
          const pending = c.store.pending(id);
          assert.equal(pending.length, Number(['intent', 'before-receipt'].includes(cut)));
          if (cut !== 'review-state') assert.throws(() => c.restore(id), /another session/);
          else {
            c.restore(id);
            assert.equal(c.reports.read(c.state.review.result), 'synthetic answer');
          }
        } finally {
          await c.close();
        }
      }
      await sleep(30100);
      for (const { profile, project, id, cut } of cases) {
        const c = new Controller(profile, project),
          f = fake();
        try {
          c.restore(id);
          assert.equal(c.state.phase, cut === 'review-state' ? 'waiting_user' : 'paused');
          assert.equal(c.state.review.task, 'check');
          assert.equal(c.state.tasks[0].evidence, undefined);
          await assert.rejects(
            c.run(f.models, f.models.getModel()),
            ['intent', 'before-receipt'].includes(cut) ? /Unconfirmed/ : /Accept or reject/,
          );
          assert.deepEqual(f.calls, []);
          t.diagnostic(cut + ': no replay after lease expiry');
        } finally {
          await c.close();
        }
      }
    },
  );
}
