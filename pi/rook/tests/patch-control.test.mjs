import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from './fake-provider/index.mjs';
import { fake } from './fake-provider/durable.mjs';
import { bridge, call } from './fixtures/control.mjs';

test('agent can review the exact long patch via bounded pages before integration', async (t) => {
  const before = 'unchanged\n',
    after = 'import "/auto";\n' + '🧪x'.repeat(6500) + '\n/next-prompt\n';
  const transport = fake({ text: JSON.stringify({ content: after }) });
  const api = bridge(transport);
  const f = await fixture(t, [], { tools: ['rook'], extensions: [api.extension] });
  const file = join(f.cwd, 'test.ts');
  writeFileSync(file, before);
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
        ...args,
      ],
      {
        cwd: f.cwd,
        env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
      },
    );
  git('init', '-q');
  git('add', 'test.ts');
  git('commit', '-qm', 'base');
  await call(f, { action: 'goal', objective: 'Offline review' });
  await call(f, { action: 'add', taskId: 'a', title: 'Review a proposal' });
  const proposal = await call(f, { action: 'propose', files: ['test.ts'] });
  const patchId = proposal.match(/patchId: ([a-f0-9-]{36})/)?.[1];
  assert.ok(patchId);
  let offset = 0,
    patch = '',
    digest;
  for (let i = 0; i < 8; i++) {
    const page = await call(f, { action: 'diff', patchId, offset });
    assert.ok(page.length < 16000);
    assert.ok(page.isWellFormed());
    const end = page.lastIndexOf('\n');
    patch += page.slice(0, end);
    const footer = page.slice(end + 1);
    if (footer.startsWith('Digest: ')) {
      digest = footer.slice(8);
      break;
    }
    assert.equal(footer, 'Next offset: ' + patch.length);
    assert.ok(patch.length > offset);
    offset = patch.length;
  }
  assert.ok(offset > 0);
  assert.match(patch, /import "\/auto";/);
  assert.match(patch, /\+\/next-prompt/);
  assert.equal(digest, createHash('sha256').update(patch).digest('hex'));
  await assert.rejects(call(f, { action: 'diff', patchId, offset: patch.length + 1 }), /offset/);
  await assert.rejects(call(f, { action: 'integrate', patchId, digest }, false), /not approved/);
  assert.equal(readFileSync(file, 'utf8'), before);
  await call(f, { action: 'integrate', patchId, digest });
  assert.equal(readFileSync(file, 'utf8'), after);
  assert.deepEqual(transport.calls, ['generate']);
  assert.deepEqual(f.requests, []);
  assert.deepEqual(f.errors, []);
});
