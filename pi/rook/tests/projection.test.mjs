import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, model } from './fake-provider/index.mjs';
import { attach } from '../src/pi/runtime.ts';

const text = (value) => [{ type: 'text', text: value }];
function pair(manager, id) {
  const call = manager.appendMessage({
    role: 'assistant',
    api: model.api,
    provider: model.provider,
    model: model.id,
    timestamp: Date.now(),
    stopReason: 'toolUse',
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { ...model.cost, total: 0 },
    },
    content: [{ type: 'toolCall', id, name: 'read', arguments: { path: id + '.txt' } }],
  });
  const result = manager.appendMessage({
    role: 'toolResult',
    toolCallId: id,
    toolName: 'read',
    timestamp: Date.now(),
    isError: false,
    content: text('original-' + id),
  });
  return { call, result };
}

test('Pi refuses a text summary routed elsewhere and persists no boundary or retry', async (t) => {
  let api;
  const f = await fixture(t, ['stop', 'stop'], {
    extensions: [
      (pi, dir) => {
        api = attach(pi, dir);
      },
    ],
  });
  await f.session.prompt('A'.repeat(4096));
  let attempts = 0,
    sent = 0;
  f.runtime.streamSimple = (m, _, options) => ({
    result: async () => {
      attempts++;
      await options.onPayload({}, { ...m, baseUrl: 'https://other.invalid' });
      sent++;
      return { stopReason: 'stop', content: text('wrong route') };
    },
  });
  await assert.rejects(f.session.compact());
  assert.equal(attempts, 1);
  assert.equal(sent, 0);
  assert.equal(api.blocked(), true);
  assert.equal(
    f.manager.getBranch().some((e) => e.type === 'compaction'),
    false,
  );
  await f.session.prompt('do not retry');
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.errors, []);
});

for (const timing of ['before', 'after'])
  test(
    'split turn keeps edited tool pairs and projected notices, edits ' + timing + ' the cut',
    async (t) => {
      let preparation;
      const f = await fixture(t, ['stop'], {
        extensions: [
          (pi, dir) => {
            pi.on('session_before_compact', (e) => {
              preparation = e.preparation;
            });
            attach(pi, dir);
          },
        ],
      });
      const m = f.manager;
      const user = (content) => m.appendMessage({ role: 'user', timestamp: Date.now(), content });
      const removed = user('omitted-history');
      const notice = m.appendCustomMessageEntry('subagent-notify', 'original-notice', true);
      const prompt = user('original-instruction');
      const prefix = pair(m, 'prefix');
      const edits = () => {
        m.appendContextEdit(removed, null);
        m.appendContextEdit(notice, { content: 'review-only' });
        m.appendContextEdit(prompt, { content: 'superseded-instruction' });
        m.appendContextEdit(prompt, { content: 'corrected-instruction' });
        m.appendContextEdit(prefix.result, { content: text('edited-prefix') });
      };
      if (timing === 'before') edits();
      const kept = pair(m, 'kept');
      if (timing === 'after') edits();
      m.appendContextEdit(kept.result, { content: text('edited-kept') });
      const summaries = [];
      f.runtime.streamSimple = (_, context) => ({
        result: async () => {
          summaries.push(context.messages[0].content);
          return { stopReason: 'stop', content: text('compact handoff') };
        },
      });
      await f.session.compact();
      assert.equal(preparation.isSplitTurn, true);
      assert.equal(summaries.length, 1);
      const summary = summaries[0];
      assert.doesNotMatch(summary, /omitted-history|original-|superseded-|edited-kept|kept\.txt/);
      assert.match(summary, /corrected-instruction/);
      assert.match(summary, /prefix\.txt/);
      assert.match(summary, /edited-prefix/);
      assert.match(summary, /<pi_subagents_notice[^>]*>\s*review-only\s*<\/pi_subagents_notice>/);
      const boundary = m.getBranch().find((e) => e.type === 'compaction');
      assert.equal(boundary.firstKeptEntryId, preparation.firstKeptEntryId);
      assert.equal(m.getEntry(kept.result).message.content[0].text, 'original-kept');
      await f.session.reload();
      await f.session.prompt('next');
      assert.equal(f.requests.length, 1);
      const input = f.requests[0].input;
      const calls = input.filter(
        (x) => x.role === 'assistant' && x.content.some((c) => c.type === 'toolCall'),
      );
      const results = input.filter((x) => x.role === 'toolResult');
      assert.equal(calls.length, 1);
      assert.equal(calls[0].content[0].id, 'kept');
      assert.equal(results.length, 1);
      assert.equal(results[0].toolCallId, 'kept');
      assert.deepEqual(results[0].content, text('edited-kept'));
      assert.match(JSON.stringify(input), /compact handoff/);
      assert.doesNotMatch(JSON.stringify(input), /original-|omitted-history|superseded-|edited-prefix/);
      assert.deepEqual(f.errors, []);
    },
  );
