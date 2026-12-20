// Validate a retained, unedited stdout log. This is a consistency check, not
// attestation: provenance and the running revision still require human review.
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';

const [path, revision] = process.argv.slice(2);
assert.match(revision ?? '', /^[a-f0-9]{40}$/, 'Pass a log and the full runtime commit SHA');
assert.ok(statSync(path).size < 1024 * 1024, 'Unexpected log size');
const rows = readFileSync(path, 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line));
assert.equal(rows[0]?.mode, '--24h', 'Not an endurance log');
const start = Date.parse(rows[0].started);
assert.ok(Number.isFinite(start));
assert.equal(rows.length, 289, 'Need all 288 progress records and a separate completion record');
let prior;
for (const [i, row] of rows.entries()) {
  const cycles = Math.min(i + 1, 288);
  assert.equal(row.mode, '--24h');
  assert.equal(row.version, '1.10.0');
  assert.equal(row.revision, revision);
  assert.equal(row.started, new Date(start).toISOString());
  for (const field of ['elapsedMs', 'boundaries', 'summaries', 'maxInputBytes', 'maxJobBytes', 'peakKiB']) {
    assert.ok(Number.isSafeInteger(row[field]) && row[field] >= 0, 'Invalid ' + field);
    if (prior) assert.ok(row[field] >= prior[field], 'Decreasing ' + field);
  }
  assert.equal(row.cycles, cycles);
  assert.equal(row.foreground, 12 * cycles);
  assert.equal(row.jobs, 2 * cycles);
  assert.ok(row.maxInputBytes > 0 && row.maxInputBytes < 160000);
  assert.ok(row.maxJobBytes > 0 && row.maxJobBytes < 16000);
  assert.ok(Math.abs(row.elapsedMs - i * 300000) < 60000, 'Missed interval');
  assert.ok(row.peakKiB > 0);
  if (i < 288) {
    assert.equal(row.result, undefined);
    assert.ok(row.boundaries > (prior?.boundaries ?? 0));
    assert.ok(row.summaries > (prior?.summaries ?? 0));
    const boundaries = row.boundaries - (prior?.boundaries ?? 0);
    const summaries = row.summaries - (prior?.summaries ?? 0);
    assert.ok(boundaries <= 12, 'More boundaries than successful foreground turns');
    assert.ok(summaries >= boundaries && summaries <= 8 * boundaries, 'Unexpected text summary count');
  } else {
    assert.equal(row.result, '24h passed');
    assert.ok(row.elapsedMs >= 86400000);
    assert.ok(start + row.elapsedMs <= Date.now() + 1000, 'Future completion');
    assert.deepEqual(
      { ...row, result: undefined, elapsedMs: 0 },
      { ...prior, result: undefined, elapsedMs: 0 },
    );
  }
  prior = row;
}
console.log(JSON.stringify(prior));
