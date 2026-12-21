import { test } from 'node:test';
import assert from 'node:assert/strict';
import compact from '../src/index.ts';

function fixture(compaction) {
  const handlers = {}, branch = [], notes = [];
  const model = { provider: 'openai-codex', api: 'openai-codex-responses', id: 'gpt-6.3-astra',
    contextWindow: 272000, baseUrl: 'https://chatgpt.com/backend-api' };
  const ctx = { model, isIdle: () => true, ui: { notify: text => notes.push(text) },
    modelRegistry: { isUsingOAuth: () => true },
    sessionManager: { getBranch: () => branch, getSessionId: () => 'test', getLeafId: () => null } };
  compact({
    getSettings: () => ({ compaction }),
    on: (name, handler) => { handlers[name] = handler; },
    registerCommand: (_, command) => { handlers.command = command.handler; },
    appendEntry: (customType, data) => branch.push({ type: 'custom', customType, data }),
  });
  const payload = { model: model.id, stream: true, store: false, input: [{ role: 'user', content: 'fixture' }] };
  async function threshold() {
    handlers.turn_start({}, ctx);
    const req = await handlers.before_provider_request({ payload }, ctx);
    return req.context_management[0].compact_threshold;
  }
  return { threshold, handlers, notes, ctx, payload, command: cmd => handlers.command(cmd, ctx) };
}

test('inline headroom covers the three observed pre-checkpoint usage spikes', async () => {
  const f = fixture();
  const threshold = await f.threshold();
  assert.equal(threshold, 230054);
  for (const beforeReplay of [256991, 258959, 257051]) {
    const overshoot = beforeReplay - 244800;
    assert.ok(threshold + overshoot < 255616);
  }
  await f.command('status');
  assert.match(f.notes.at(-1), /230054 tokens .*Pi limit 255616/);
});

test('honor model, global and disabled Pi settings while keeping manual caps', async () => {
  const settings = { reserveTokens: 32000 };
  const f = fixture(settings);
  assert.equal(await f.threshold(), 216000);
  settings.modelOverrides = { 'openai-codex/gpt-6.3-astra': { reserveTokens: 20000 } };
  assert.equal(await f.threshold(), 226800);
  await f.command('threshold 100000');
  assert.equal(await f.threshold(), 100000);
  await f.command('threshold auto');
  settings.enabled = false;
  assert.equal(await f.threshold(), 244800);
});

test('V2 diagnostics survive the next request without revealing provider text', async () => {
  const f = fixture();
  f.ctx.modelRegistry.complete = async (model, _, opts) => {
    opts.onPayload(f.payload, model);
    throw Error('private provider text');
  };
  const result = await f.handlers.session_before_compact({
    reason: 'threshold', branchEntries: [], signal: new AbortController().signal,
    preparation: { messagesToSummarize: f.payload.input, turnPrefixMessages: [], tokensBefore: 300000 },
  }, f.ctx);
  assert.deepEqual(result, { cancel: true });
  await f.threshold();
  await f.command('status');
  assert.match(f.notes.at(-1), /threshold: checkpoint request, \d+ KiB/);
  assert.doesNotMatch(f.notes.join(' '), /private provider text/);
});
