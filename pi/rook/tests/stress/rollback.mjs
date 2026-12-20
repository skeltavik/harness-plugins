// Rehearse switching back without pointing either host at a user profile.
// The legacy smoke archives its own HEAD, so run it from an isolated pinned clone.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const base = '7d250418d7212b9c96ef99b9e41a12f2055ac830';
const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const root = realpathSync(mkdtempSync(join(tmpdir(), 'rook-rollback-')));
const old = join(root, 'previous');
const env = {
  HOME: root,
  TMPDIR: root,
  PATH: process.env.PATH,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  PI_CODING_AGENT_DIR: join(root, 'empty'),
};
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 30000,
  }).trim();
function smoke(cwd, count) {
  const paths = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8')).pi.extensions;
  assert.equal(paths.length, count);
  assert.equal(paths.includes('./pi/rook/src/index.ts'), count === 1);
  execFileSync(
    process.execPath,
    [
      'pi/pi-guardian/eval/host-smoke.mjs',
      '--pi-version=1.10.0',
      '--sdk-dist=' + join(repo, 'pi/rook/node_modules/@earendil-works'),
    ],
    { cwd, env, timeout: 30000, stdio: 'inherit' },
  );
}
try {
  assert.equal(
    git(repo, 'status', '--porcelain', '--', 'package.json', 'pi'),
    '',
    'Commit reviewed changes before rehearsal',
  );
  const revision = git(repo, 'rev-parse', 'HEAD');
  smoke(repo, 1);
  git(root, 'clone', '-q', '--local', '--no-checkout', '--no-hardlinks', repo, old);
  git(old, 'checkout', '--detach', '-q', base);
  assert.equal(git(old, 'rev-parse', 'HEAD'), base);
  smoke(old, 5);
  assert.equal(git(repo, 'rev-parse', 'HEAD'), revision);
  console.log('Separate Pi 1.10.0 profiles passed: ' + revision + ' -> ' + base);
} finally {
  rmSync(root, { recursive: true, force: true });
}
