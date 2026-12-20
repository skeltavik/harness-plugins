import { constants } from 'node:buffer';
import assert from 'node:assert/strict';
import { Capture, replay, fingerprint } from '../../../codex-compact/src/protocol.ts';
const input = Array(514).fill({
  type: 'input_image',
  image_url: 'data:image/png;base64,' + 'x'.repeat(1024 * 1024),
});
const checkpoint = { type: 'compaction', encrypted_content: 'synthetic' };
const capture = new Capture();
capture.observe({ type: 'response.completed', response: { status: 'completed', output: [checkpoint] } });
const start = performance.now();
const saved = capture.save('synthetic', input, 'inline');
assert.deepEqual(replay(saved, input), [checkpoint]);
assert.throws(() => fingerprint(input, 64 * 1024 * 1024), /byte budget/);
const minimumLength = input.length * 1024 * 1024;
assert.ok(minimumLength > constants.MAX_STRING_LENGTH);
console.log({
  minimumLength,
  limit: constants.MAX_STRING_LENGTH,
  elapsedMs: performance.now() - start,
  peakKiB: process.resourceUsage().maxRSS,
});
