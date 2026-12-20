import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from './fake-provider/index.mjs';
import { fake } from './fake-provider/durable.mjs';
import { attach } from '../src/pi/runtime.ts';
import compact from '../../codex-compact/src/index.ts';
import { incident } from './fixtures/incident-20-dec/index.mjs';

const rook = (pi, dir) => {
  attach(pi, dir);
};
const reply = { content: [{ type: 'text', text: 'handoff' }], stopReason: 'stop' };
test('explicit cross-conversation link requires approval and preserves evidence without redispatch', async (t) => {
  let api;
  const f = await fixture(t, [], {
    extensions: [
      (pi, dir) => {
        api = attach(pi, dir);
      },
    ],
  });
  for (const cmd of ['goal existing', 'add a inspect', 'add b after:a verify', 'accept a checked'])
    await api.handle(cmd, f.session.extensionRunner.createContext());
  const id = api.state().id;
  await f.session.extensionRunner.emit({ type: 'session_tree' });
  assert.equal(api.state(), undefined);
  const runner = f.session.extensionRunner;
  const ctx = runner.createCommandContext();
  const open = (confirm) => api.handle('open ' + id, { ...ctx, hasUI: true, ui: { ...ctx.ui, confirm } });
  await open(async () => false);
  assert.equal(api.state(), undefined);
  await open(async () => true);
  assert.equal(api.state()?.id, id);
  await f.session.reload();
  assert.equal(api.state().phase, 'paused');
  assert.equal(api.state().tasks[0].evidence, 'checked');
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.errors, []);
});
test('tree navigation severs the previous run marker across reload, with zero submissions', async (t) => {
  let api;
  const f = await fixture(t, ['stop', 'stop'], {
    extensions: [
      (pi, dir) => {
        api = attach(pi, dir);
      },
    ],
  });
  await api.handle('goal parent', f.session.extensionRunner.createContext());
  await f.session.prompt('first');
  const target = f.manager.getBranch().at(-1).id;
  await api.handle('add a private', f.session.extensionRunner.createContext());
  await f.session.prompt('second');
  await f.session.navigateTree(target, { summarize: false });
  assert.equal(api.state(), undefined);
  await f.session.reload();
  assert.equal(api.state(), undefined);
  assert.deepEqual(f.errors, []);
  assert.equal(f.requests.length, 2);
});
test(
  'a queued user message during Pi recovery is preserved and does not trigger a Rook job',
  { timeout: 5000 },
  async (t) => {
    const transport = fake();
    let api;
    const f = await fixture(t, ['length', 'stop', 'stop'], {
      extensions: [
        (pi, dir) => {
          api = attach(pi, dir, () => transport.models);
        },
      ],
    });
    await api.handle('goal test', f.session.extensionRunner.createContext());
    await api.handle('add t task', f.session.extensionRunner.createContext());
    let queued = false;
    f.runtime.streamSimple = () => ({
      result: async () => {
        if (!queued) {
          queued = true;
          await f.session.followUp('operator input');
        }
        return reply;
      },
    });
    await f.session.prompt('fixture '.repeat(400));
    assert.ok(queued);
    assert.ok(f.trace.includes('session_compact'));
    assert.equal(
      f.manager
        .getEntries()
        .filter(
          (e) =>
            e.type === 'message' &&
            e.message.role === 'user' &&
            JSON.stringify(e.message.content).includes('operator input'),
        ).length,
      1,
    );
    assert.deepEqual(transport.calls, []);
    assert.deepEqual(f.errors, []);
    assert.ok(f.requests.length >= 2 && f.requests.length <= 3);
  },
);
test('Rook persists a bounded image preview, not the original tool output, through the real Pi tool hook', async (t) => {
  const large = 'x'.repeat(100000);
  const tool = {
    reason: 'toolUse',
    content: [{ type: 'toolCall', id: 'read', name: 'read', arguments: { path: 'image.png' } }],
  };
  const f = await fixture(t, [tool, 'stop'], {
    tools: ['read'],
    extensions: [
      (pi) => {
        pi.on('tool_result', () => ({ content: [{ type: 'image', mimeType: 'image/png', data: large }] }));
      },
      rook,
    ],
  });
  writeFileSync(join(f.cwd, 'image.png'), 'synthetic');
  await f.session.prompt('read');
  const result = f.manager.getBranch().find((e) => e.type === 'message' && e.message.role === 'toolResult');
  assert.match(JSON.stringify(result), /Local artifact/);
  assert.ok(!JSON.stringify(result).includes(large));
  assert.ok(!JSON.stringify(f.requests).includes(large));
  assert.deepEqual(f.errors, []);
});
test('known duplicate owner prevents dispatch without invoking the competing command', async (t) => {
  const transport = fake();
  let api;
  const f = await fixture(t, [], {
    extensions: [
      (pi) => {
        pi.registerCommand('goal', { description: 'conflict fixture', handler: async () => assert.fail() });
      },
      (pi, dir) => {
        api = attach(pi, dir, () => transport.models);
      },
    ],
  });
  for (const cmd of ['goal fixture', 'add t task', 'doctor', 'run'])
    await api.handle(cmd, f.session.extensionRunner.createContext());
  assert.deepEqual(transport.calls, []);
  assert.deepEqual(f.errors, []);
});
test('compare one identical incident stream on separate legacy and Rook profiles', async (t) => {
  const compare = async (extension) => {
    const script = incident();
    const f = await fixture(t, script, { extensions: [extension] });
    const summaries = [];
    f.runtime.streamSimple = (_, ctx) => {
      summaries.push(Buffer.byteLength(JSON.stringify(ctx)));
      return { result: async () => ({ stopReason: 'length', content: [] }) };
    };
    await f.session.prompt('A'.repeat(200));
    await f.session.prompt('next');
    assert.deepEqual(f.errors, []);
    // Pi native maintenance shares the agent stream; Rook uses the registry.
    // Count both at transport, without confusing a summary with a continuation.
    const foreground = f.requests.filter((r) => {
      if (!String(r.input[0].content).includes('context summarization assistant')) return true;
      summaries.push(Buffer.byteLength(JSON.stringify(r)));
      return false;
    });
    const stats = {
      requests: foreground.length,
      summaries,
      bytes: foreground.map((r) => Buffer.byteLength(JSON.stringify(r))),
      toolActions: f.manager
        .getEntries()
        .filter((e) => e.type === 'message' && e.message.role === 'toolResult').length,
      recoveryFailed: f.trace.includes('session_compact_failed'),
      remaining: script.length,
    };
    await f.session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
    return stats;
  };
  const old = await compare(compact),
    replacement = await compare(rook);
  t.diagnostic(JSON.stringify({ old, replacement }));
  for (const stats of [old, replacement]) {
    assert.equal(stats.requests, 2);
    assert.equal(stats.toolActions, 0);
    assert.equal(stats.summaries.length, 1);
    assert.equal(stats.recoveryFailed, true);
  }
  assert.equal(old.remaining, 811); // one additional scripted response used by native summarization
  assert.equal(replacement.remaining, 812);
  assert.deepEqual(replacement.bytes, old.bytes);
});
