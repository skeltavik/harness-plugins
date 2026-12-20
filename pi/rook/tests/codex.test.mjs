import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fingerprint, replay, Capture } from '../../codex-compact/src/protocol.ts';
import { Codex, checkpoint } from '../src/providers/codex.ts';
import { compactText, project } from '../src/context/projection.ts';
import { buildSessionProjection, convertToLlm } from '@earendil-works/pi-coding-agent';

const cp = { type: 'compaction', encrypted_content: 'synthetic' };
const done = { type: 'response.completed', response: { status: 'completed', output: [cp] } };
const body = (input) => ({ model: 'model', store: false, stream: true, input });
function fixture() {
  const branch = [],
    c = new Codex();
  c.reset('A');
  const ctx = {
    model: {
      provider: 'openai-codex',
      api: 'openai-codex-responses',
      baseUrl: 'https://chatgpt.com/backend-api',
      id: 'model',
      contextWindow: 272000,
    },
    sessionManager: {
      getBranch: () => branch,
      getSessionId: () => 'session',
      getLeafId: () => branch.at(-1)?.id ?? null,
    },
    modelRegistry: { isUsingOAuth: () => true },
  };
  const save = (input) => {
    c.start();
    c.prepare(body(input), ctx);
    c.observe('openai-codex', 'model', done);
    const result = c.finish(
      { outcome: 'completed', message: { role: 'assistant', stopReason: 'stop' }, entries: [] },
      ctx,
    );
    branch.push({ ...result.entries[0], id: 'checkpoint' });
  };
  return { c, branch, ctx, save };
}
test('legacy prefix digest remains byte-identical with Unicode and incremental tool updates', () => {
  const capture = new Capture();
  capture.observe(done);
  const items = [];
  for (let i = 0; i < 38; i++) {
    items.push({
      role: 'user',
      content: 'λ🙂 ' + i,
      type: i % 2 ? 'additional_tools' : 'message',
      tools: i % 2 ? [{ name: 'read' }] : undefined,
    });
    assert.equal(fingerprint(items).hash, createHash('sha256').update(JSON.stringify(items)).digest('hex'));
    assert.deepEqual(replay(capture.save('model', items, 'inline'), items), [cp]);
  }
  assert.throws(() => fingerprint([{ text: 'x'.repeat(33 * 1024 * 1024) }]), /Oversized/);
});
test('checkpoint scopes include model, operator label, selected branch and session', () => {
  const { c, ctx, save, branch } = fixture();
  const input = [{ role: 'user', content: 'task' }];
  save(input);
  c.start();
  assert.throws(() => c.prepare(body([{ role: 'user', content: 'changed' }]), ctx), /mismatch/);
  assert.deepEqual(c.prepare(body(input), ctx).input, [cp]);
  ctx.model.id = 'other';
  assert.deepEqual(c.prepare({ ...body(input), model: 'other' }, ctx).input, input);
  ctx.model.id = 'model';
  c.reset('B');
  c.start();
  assert.deepEqual(c.prepare(body(input), ctx).input, input);
  c.reset('A');
  c.start();
  ctx.sessionManager.getSessionId = () => 'other';
  assert.deepEqual(c.prepare(body(input), ctx).input, input);
  ctx.sessionManager.getSessionId = () => 'session';
  branch.length = 0;
  assert.deepEqual(c.prepare(body(input), ctx).input, input);
  c.reset();
  c.start();
  assert.equal(c.prepare(body(input), ctx), undefined);
});
test('V2 validates the destination, request shape and branch again at both send boundaries', async () => {
  for (const phase of [1, 2])
    for (const change of [
      'route',
      'leaf',
      'label',
      'oauth',
      'model',
      'store',
      'continuation',
      'checkpoint',
    ]) {
      const { c, ctx, save, branch } = fixture();
      const input = { role: 'user', content: 'private fixture' };
      branch.push({ type: 'message', id: 'start', parentId: null, message: { ...input, timestamp: 0 } });
      save([input]);
      branch.at(-1).parentId = 'start';
      branch.push({
        type: 'message',
        id: 'keep',
        parentId: 'checkpoint',
        message: { role: 'user', content: 'tail', timestamp: 1 },
      });
      const event = {
        reason: 'overflow',
        signal: new AbortController().signal,
        branchEntries: branch,
        preparation: { firstKeptEntryId: 'keep', tokensBefore: 234000 },
      };
      let sent = 0;
      ctx.modelRegistry.complete = async (model, context, o) => {
        const raw = body(context.messages.map(({ timestamp, ...m }) => m));
        const resolved = { ...model };
        if (sent + 1 === phase) {
          if (change === 'route') resolved.baseUrl = 'https://other.invalid';
          if (change === 'leaf') ctx.sessionManager.getLeafId = () => 'other';
          if (change === 'label') c.reset('other');
          if (change === 'oauth') ctx.modelRegistry.isUsingOAuth = () => false;
          if (change === 'model') raw.model = 'other';
          if (change === 'store') raw.store = true;
          if (change === 'continuation') raw.previous_response_id = 'other';
          if (change === 'checkpoint') raw.input.unshift(cp);
        }
        o.onPayload(raw, resolved);
        sent++;
        o.onProviderStreamEvent?.(done);
        return { stopReason: 'stop', content: [{ type: 'text', text: 'untrusted' }] };
      };
      const valid = c.pin(ctx);
      await assert.rejects(c.compact(event, ctx, new Set(), valid), /Invalid V2/, change + ' phase ' + phase);
      assert.equal(sent, phase - 1, change);
      if (['route', 'leaf', 'label', 'oauth'].includes(change)) {
        ctx.modelRegistry.streamSimple = () => assert.fail('stale V2 fallback');
        event.preparation.messagesToSummarize = [branch[0].message];
        event.preparation.turnPrefixMessages = [];
        assert.deepEqual(await compactText(event, ctx, undefined, new Set(), valid), { cancel: true });
      }
    }
});
test('V2 reuses the foreground projection with nine notices, preserves the kept tail and only persists text', async () => {
  const { c, ctx, save, branch } = fixture();
  const hidden = new Set(['hidden']);
  const messages = [
    {
      role: 'system',
      toolsAdded: [{ name: 'hidden' }, { name: 'read' }],
      content: 'instructions',
      timestamp: 0,
    },
    ...Array.from({ length: 9 }, (_, i) => ({
      role: 'custom',
      customType: i < 8 ? 'subagent-incremental-child-notify' : 'subagent-notify',
      content: 'notice ' + i,
      timestamp: i + 1,
    })),
  ];
  for (const [i, message] of messages.entries())
    branch.push({
      id: String(i),
      timestamp: new Date(i).toISOString(),
      ...(i
        ? { type: 'custom_message', customType: message.customType, content: message.content }
        : { type: 'message', message }),
    });
  const wire = convertToLlm(project(messages, hidden)).map(({ timestamp, ...m }) => m);
  save(wire);
  assert.equal(branch.at(-1).customType, checkpoint);
  branch.push({ type: 'message', id: 'keep', message: { role: 'user', content: 'newest', timestamp: 20 } });
  const sent = [];
  ctx.modelRegistry.complete = async (_, context, o) => {
    const payload = o.onPayload(body(context.messages.map(({ timestamp, ...m }) => m)), ctx.model);
    sent.push(payload.input);
    o.onProviderStreamEvent?.(done);
    return { stopReason: 'stop', content: [{ type: 'text', text: 'handoff' }] };
  };
  const event = {
    reason: 'overflow',
    signal: new AbortController().signal,
    branchEntries: branch,
    preparation: { firstKeptEntryId: 'keep', tokensBefore: 249000 },
  };
  for (let i = 0; i < branch.length; i++) branch[i].parentId = branch[i - 1]?.id ?? null;
  assert.ok(buildSessionProjection(branch).entries.length > 1);
  const result = await c.compact(event, ctx, hidden);
  assert.equal(sent.length, 2, 'maintenance requests');
  assert.equal(result.compaction.summary, 'handoff');
  assert.equal(result.compaction.firstKeptEntryId, 'keep');
  assert.equal(sent.length, 2);
  assert.equal(sent[0].at(-1).type, 'compaction_trigger');
  assert.deepEqual(sent[0].at(-2), cp);
  assert.ok(!JSON.stringify(sent).includes('newest'));
  await assert.rejects(c.compact(event, ctx, new Set()), /mismatch/);
  assert.equal(sent.length, 2);
  for (const variant of ['invalid', 'empty', 'oversized', 'truncated', 'disconnected', 'skip1', 'skip2']) {
    let calls = 0;
    ctx.modelRegistry.complete = async (_, context, o) => {
      if (variant !== 'skip' + (calls + 1))
        o.onPayload(body(context.messages.map(({ timestamp, ...m }) => m)), ctx.model);
      calls++;
      if (variant === 'disconnected') throw Error('offline');
      if (variant !== 'invalid') o.onProviderStreamEvent?.(done);
      return {
        stopReason: variant === 'truncated' && calls === 2 ? 'length' : 'stop',
        content: [
          {
            type: 'text',
            text: variant === 'oversized' ? 'a'.repeat(24001) : variant === 'empty' ? ' ' : 'answer',
          },
        ],
      };
    };
    if (variant === 'disconnected') await assert.rejects(c.compact(event, ctx, hidden), /offline/);
    else assert.equal(await c.compact(event, ctx, hidden), undefined);
    assert.equal(calls, ['invalid', 'disconnected', 'skip1'].includes(variant) ? 1 : 2);
  }
});
