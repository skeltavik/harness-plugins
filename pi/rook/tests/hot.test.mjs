import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

test(
  'in-session swap from disk, rejected candidates, fault recovery and rollback without Pi reload',
  { timeout: 45000 },
  (t) => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rook-hot-')));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const log = execFileSync(
      process.execPath,
      [fileURLToPath(new URL('./fixtures/hot.mjs', import.meta.url))],
      {
        cwd: dir,
        env: {
          PATH: process.env.PATH,
          HOME: dir,
          TMPDIR: dir,
          PI_CODING_AGENT_DIR: join(dir, 'agent'),
          PI_SKIP_VERSION_CHECK: '1',
          PI_TELEMETRY: '0',
        },
        timeout: 40000,
        encoding: 'utf8',
      },
    );
    assert.match(log, /HOT PASS/);
  },
);
