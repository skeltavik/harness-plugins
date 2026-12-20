// Synthetic parser tests only. These rows are NOT elapsed-time evidence.
// An intentionally impossible all-zero Git ID is scoped to the disposable test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const revision = '0'.repeat(40);
const script = fileURLToPath(new URL('./stress/verify-soak.mjs', import.meta.url));
function fixture() {
  return Array.from({ length: 289 }, (_, i) => {
    const cycles = Math.min(i + 1, 288);
    return {
      mode: '--24h',
      version: '1.10.0',
      revision,
      started: '2000-01-01T00:00:00.000Z',
      cycles,
      foreground: cycles * 12,
      jobs: cycles * 2,
      summaries: cycles * 4,
      boundaries: cycles * 2,
      maxInputBytes: 120000,
      maxJobBytes: 560,
      peakKiB: 180000,
      elapsedMs: i * 300000,
      ...(i === 288 ? { result: '24h passed' } : {}),
    };
  });
}
test('endurance verifier checks timing, counters, high-water marks and terminal consistency', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rook-parser-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'synthetic.jsonl');
  const check = (rows) => {
    writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
    const result = spawnSync(process.execPath, [script, file, revision], { encoding: 'utf8', timeout: 4000 });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result;
  };
  const rows = fixture();
  const valid = check(rows);
  assert.equal(valid.status, 0, valid.stderr);
  assert.deepEqual(JSON.parse(valid.stdout), rows.at(-1));
  for (const [name, mutate] of [
    ['accelerated', (r) => (r[0].mode = '--accelerated')],
    ['missing completion', (r) => r.pop()],
    ['wrong revision', (r) => (r[12].revision = '1'.repeat(40))],
    ['missing interval', (r) => (r[6].elapsedMs += 60000)],
    ['too short', (r) => r[288].elapsedMs--],
    ['duplicate job', (r) => r[63].jobs++],
    ['duplicate cycle', (r) => (r[7] = r[6])],
    ['missing boundary', (r) => (r[7].boundaries = r[6].boundaries)],
    ['more than eight chunks per boundary', (r) => r.slice(7).forEach((row) => (row.summaries += 13))],
    ['boundary without summary', (r) => r.slice(7).forEach((row) => (row.summaries -= 3))],
    [
      'more boundaries than turns',
      (r) =>
        r.slice(7).forEach((row) => {
          row.boundaries += 11;
          row.summaries += 11;
        }),
    ],
    ['retrograde maximum', (r) => r[7].maxInputBytes--],
    ['counter coercion', (r) => (r[7].maxJobBytes = '560')],
    ['fractional timestamp', (r) => (r[7].elapsedMs += 0.1)],
    ['invalid RSS', (r) => (r[5].peakKiB = -1)],
    ['inconsistent terminal row', (r) => r.at(-1).summaries++],
    ['early success', (r) => (r[7].result = '24h passed')],
    [
      'future finish',
      (r) => r.forEach((row) => (row.started = new Date(Date.now() + 86400000).toISOString())),
    ],
  ]) {
    const altered = fixture();
    mutate(altered);
    const result = check(altered);
    assert.equal(result.status, 1, name + ' was not rejected');
    assert.match(result.stderr, /AssertionError/, name);
    assert.equal(result.stdout, '', name);
  }
});
