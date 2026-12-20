import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';

for (const cut of ['unlinked', 'preparing', 'committed', 'failed', 'after-anchor', 'before-marker']) {
  test('Pi JSONL + SQLite after process death: ' + cut, { timeout: 30000 }, (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rook-disk-')));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    writeFileSync(join(dir, 'fixture'), 'offline');
    const child = (phase) =>
      spawnSync(
        process.execPath,
        [fileURLToPath(new URL('./fixtures/disk.mjs', import.meta.url)), phase, cut],
        {
          cwd: dir,
          timeout: 14000,
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            TMPDIR: dir,
            PI_CODING_AGENT_DIR: join(dir, 'profile'),
            PI_TELEMETRY: '0',
            PI_SKIP_VERSION_CHECK: '1',
          },
        },
      );
    const first = child('crash');
    assert.equal(first.signal, 'SIGKILL', first.stderr);
    const second = child('restore');
    assert.equal(second.status, 0, second.stderr);
    assert.equal(second.stdout.trim(), 'verified ' + cut);
  });
}
