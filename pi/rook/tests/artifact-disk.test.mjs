import test from 'node:test';
import assert from 'node:assert/strict';
import { linkSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Type } from 'typebox';
import { fixture } from './fake-provider/index.mjs';
import { Artifacts, detailsFit } from '../src/context/bounds.ts';
import { attach } from '../src/pi/runtime.ts';

const tool = (name, args) => ({
  reason: 'toolUse',
  content: [{ type: 'toolCall', id: 'fixture-' + name, name, arguments: args }],
});
const rows = (file) =>
  readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
const lastResult = (file) =>
  rows(file).findLast((e) => e.type === 'message' && e.message.role === 'toolResult').message;

test('private details budget includes UTF-8, escaping and repeated references without invoking accessors', () => {
  let reads = 0;
  const item = { nested: 'x'.repeat(8800) };
  const cycle = {};
  cycle.self = cycle;
  assert.ok(detailsFit({ count: 42, info: ['normal', true, null, {}] }));
  for (const rejected of [
    cycle,
    {
      get secret() {
        reads++;
        return 'hidden';
      },
    },
    {
      toJSON() {
        reads++;
        return 'hidden';
      },
    },
    { text: '🧪'.repeat(17000) },
    { escaped: '\u0000'.repeat(12000) },
    Array(9).fill(item),
    new Array(100000),
    42n,
  ]) {
    assert.equal(detailsFit(rejected), false);
  }
  assert.equal(reads, 0);
});

test('a linked artifact is rejected without revealing its filesystem path', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'rook-link-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const store = new Artifacts(dir);
  const id = store.put('synthetic');
  linkSync(join(dir, id), join(dir, 'copy'));
  assert.throws(() => store.read(id), { message: 'Invalid or unavailable artifact in this session' });
});
async function session(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rook-artifact-disk-')));
  let close;
  t.after(async () => {
    await close?.();
    rmSync(root, { recursive: true, force: true });
  });
  return async function run(script, output, file) {
    await close?.();
    const cleanup = [];
    const f = await fixture({ after: (fn) => cleanup.push(fn) }, script, {
      disk: { root, file },
      extensions: [
        (pi, dir) => {
          pi.registerTool({
            name: 'fixture_output',
            label: 'Fixture',
            description: 'Synthetic result',
            parameters: Type.Object({}),
            execute: async () => output,
          });
          attach(pi, dir);
        },
      ],
      tools: ['fixture_output', 'read_artifact'],
    });
    close = async () => {
      await f.session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
      for (const fn of cleanup) await fn();
      close = undefined;
    };
    await f.session.prompt('fixture');
    assert.deepEqual(f.errors, []);
    assert.equal(f.requests.length, 2);
    return { f, path: f.manager.getSessionFile() };
  };
}

test('Pi JSONL keeps only a bounded preview and reopens its artifact in the issuing session', async (t) => {
  const run = await session(t);
  const marker = 'synthetic-reopen-marker';
  const big = 'a'.repeat(85000) + marker + 'b'.repeat(10000);
  const { f, path } = await run([tool('fixture_output', {}), 'stop'], {
    content: [{ type: 'text', text: big }],
    details: { copy: big },
  });
  const original = readFileSync(path, 'utf8');
  assert.ok(!original.includes(marker));
  assert.ok(!JSON.stringify(f.requests).includes(marker));
  const result = lastResult(path);
  const id = result.content[0].text.match(/Local artifact ([a-f0-9]{64})/)?.[1];
  assert.ok(id);
  assert.equal(result.toolCallId, 'fixture-fixture_output');
  assert.equal(result.details.bounded, true);
  const request = () => [tool('read_artifact', { id, offset: 85000 }), 'stop'];
  const reopened = await run(request(), undefined, path);
  assert.equal(reopened.path, path);
  assert.ok(readFileSync(path, 'utf8').startsWith(original));
  assert.equal(lastResult(path).content[0].text, big.slice(85000, 85000 + 8192));
  assert.ok(JSON.stringify(reopened.f.requests[1]).includes(marker));
  const other = await run(request());
  assert.notEqual(other.path, path);
  assert.equal(lastResult(other.path).isError, true);
  assert.ok(
    !JSON.stringify(lastResult(other.path)).includes(other.f.agentDir),
    'private profile path persisted in tool error',
  );
  assert.ok(!JSON.stringify(other.f.requests).includes(other.f.agentDir), 'private profile path in request');
  assert.ok(!readFileSync(other.path, 'utf8').includes(marker));
  assert.ok(!JSON.stringify(other.f.requests).includes(marker));
});

test('Pi JSONL cannot grow through private details behind a small visible tool result', async (t) => {
  const run = await session(t);
  const content = [{ type: 'text', text: 'bounded visible text' }];
  const script = () => [tool('fixture_output', {}), 'stop'];
  const small = await run(script(), { content, details: { count: 17 } });
  assert.deepEqual(lastResult(small.path).details, { count: 17 });
  const hidden = 'non-model metadata '.repeat(24000);
  const { f, path } = await run(script(), {
    content,
    details: { nested: [{ hidden }] },
    structuredContent: { hidden },
  });
  const result = lastResult(path);
  assert.deepEqual(result.content, content);
  assert.equal(result.isError, false);
  assert.ok(
    !readFileSync(path, 'utf8').includes('non-model metadata'),
    'large details persisted in session JSONL',
  );
  assert.ok(!JSON.stringify(f.requests).includes('non-model metadata'));
  assert.ok(!Object.hasOwn(result, 'structuredContent'));
  assert.deepEqual(result.details, { bounded: true });
});
