import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fingerprint, validateInputBudget, Capture, replay } from '../src/protocol.ts';

test('budget-only validation preserves exact UTF-8 bounds and v1 checkpoint digests', () => {
  const cases = [
    [], [null, true, 3.5, ''], ['é🙂\n\t"\\', '\ud800'],
    [{ type: 'message', content: [{ text: '日本語' }, { text: '' }] }],
    Array.from({ length: 64 }, (_, i) => ({ id: i, output: '🌍'.repeat(i), flags: [true, false] })),
  ];
  for (const input of cases) {
    const json = JSON.stringify(input);
    const size = Buffer.byteLength(json);
    const hash = createHash('sha256').update(json).digest('hex');
    assert.deepEqual(fingerprint(input, size), { bytes: size, hash });
    assert.doesNotThrow(() => validateInputBudget(input, size));
    if (input.length) {
      assert.throws(() => fingerprint(input, size - 1), /byte budget/);
      assert.throws(() => validateInputBudget(input, size - 1), /byte budget/);
    }
  }
});

test('budget validation and fingerprint reject the same invalid structures', () => {
  const deep = Array.from({ length: 66 }).reduce(child => ({ child }), 'x');
  const circular = {}; circular.self = circular;
  for (const [input, pattern] of [
    [[deep], /Oversized provider item/], [[circular], /Oversized provider item/], [[1n], /BigInt/],
  ]) {
    assert.throws(() => fingerprint(input, 1024), pattern);
    assert.throws(() => validateInputBudget(input, 1024), pattern);
  }
});

test('checkpoint verification still depends on the full digest, not equal serialized lengths', () => {
  const cp = { type: 'compaction', encrypted_content: 'synthetic' };
  const input = [{ role: 'user', content: 'abc' }];
  const modified = [{ role: 'user', content: 'xyz' }];
  const capture = new Capture();
  capture.observe({ type: 'response.completed', response: { status: 'completed', output: [cp] } });
  const saved = capture.save('fixture', input, 'v2');
  assert.ok(saved);
  assert.equal(fingerprint(input).bytes, fingerprint(modified).bytes);
  assert.deepEqual(replay(saved, input), [cp]);
  assert.equal(replay(saved, modified), undefined);
});
