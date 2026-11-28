import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Context } from '@deepseek-ai/cordis';
import {
  LlmAdapter, createUserMessage, createAssistantMessage, createToolResultMessage, ToolCallId,
  markAgentLoopRequest, isAgentLoopRequest,
} from '@deepseek-ai/dsh-llm';
import { Session, SessionId } from '@deepseek-ai/dsh-session';
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection';
import { estimateMessage } from '@deepseek-ai/dsh-token-meter/estimate';
import NativeRuntime from '../runtime.js';
import NativeMeter from '../meter.js';
import { makeSummary, nativeMeta, projectRequest, expandOriginals, policyContext, replayContext, FORMAT, ENDPOINT, META, findNativeFailure } from '../state.js';
import { LlmError } from '@deepseek-ai/dsh-llm';
import * as nativePlugin from '../index.js';

const user = text => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] });
function metadata(originals = [user('Original request '.repeat(300))]) {
  return { version: 1, format: FORMAT, endpoint: ENDPOINT, provider: 'codex-native', model: 'gpt-6.1-sol',
    accountScope: 'fixture-account-hash', tokenCount: 32,
    stateRef: { attachmentId: `sha256:${'a'.repeat(64)}`, bytes: 128, name: 'native-codex-context.json' }, originals };
}
function checkpoint(meta = metadata()) {
  return createUserMessage({ source: { kind: 'compact-checkpoint', compactionId: 'fixture-compact' }, content: makeSummary(meta) });
}
class CaptureAdapter extends LlmAdapter {
  seen = [];
  async resolveModel(provider, model) { return { provider, id: model, name: model, context: { contextWindow: 100000 } }; }
  async *stream(options) {
    await Promise.resolve();
    this.seen.push({ options, scope: replayContext.getStore() });
    yield { type: 'finish', reason: { kind: 'stop' } };
  }
}
async function stack(t) {
  const ctx = new Context(); t.after(() => ctx.fiber.dispose());
  new SessionProjectionRegistry(ctx);
  new NativeRuntime(ctx);
  const adapter = new CaptureAdapter();
  ctx.llm.registerAdapter(['codex-native', 'other'], adapter);
  await ctx.plugin(NativeMeter);
  return { ctx, adapter };
}
async function consume(stream) { for await (const _chunk of stream) {} }

test('portable text never includes provider-private replay state; structured originals remain exact', () => {
  const original = createAssistantMessage({ source: { provider: 'old', model: 'm', replayState: { response: 'PRIVATE_REASONING_STATE' } },
    content: [{ type: 'text', text: 'Important answer' }] });
  const meta = metadata([original]); const blocks = makeSummary(meta);
  assert(!blocks.map(block => block.text).join('\n').includes('PRIVATE_REASONING_STATE'));
  assert.equal(nativeMeta(blocks).originals[0].source.replayState.response, 'PRIVATE_REASONING_STATE');
  assert(!JSON.stringify(meta).includes('encrypted_content'));
});

test('compatible state becomes a request-local sentinel, never raw opaque JSON or the fallback transcript', () => {
  const message = checkpoint(); const options = { provider: 'codex-native', model: 'gpt-6.1-sol', messages: [message] };
  const before = JSON.stringify(options); const result = projectRequest(options);
  assert.equal(JSON.stringify(options), before);
  assert.equal(result.options.messages.length, 1);
  assert.equal(result.options.messages[0].content.length, 1);
  assert.equal(result.replays.get(result.options.messages[0].content[0].text), nativeMeta(message));
});

test('different model, provider, or explicitly invalidated state restores original message identities', () => {
  const meta = metadata(); const message = checkpoint(meta);
  for (const [provider, model] of [['other', 'gpt-6.1-sol'], ['codex-native', 'other-model']]) {
    const result = projectRequest({ provider, model, messages: [message] });
    assert.deepEqual(result.options.messages, meta.originals); assert.equal(result.replays.size, 0);
  }
  assert.deepEqual(projectRequest({ provider: 'codex-native', model: meta.model,
    messages: [checkpoint({ ...meta, invalidated: true })] }).options.messages, meta.originals);
});

test('repeated compaction recursively flattens structured originals without copying old state refs', () => {
  const first = metadata(); const nested = metadata([checkpoint(first), user('New turn')]);
  const flattened = expandOriginals([checkpoint(nested)]);
  assert.equal(flattened.length, 2);
  assert.equal(flattened[0].id, first.originals[0].id);
  assert(!JSON.stringify(flattened).includes('native-codex-context.json'));
});

test('malformed or ambiguous namespace data fails before dispatch', () => {
  assert.throws(() => nativeMeta([{ type: 'text', text: 'x', [META]: { version: 99 } }]), /invalid/);
  const blocks = makeSummary(metadata());
  assert.throws(() => nativeMeta([blocks[0], blocks[0]]), /invalid/);
  const ordinary = createUserMessage({ source: { kind: 'user' }, content: blocks });
  assert.equal(nativeMeta(ordinary), undefined);
  assert.equal(projectRequest({ provider: 'other', model: 'm', messages: [ordinary] }).options.messages[0], ordinary);
});

test('public stream retains loop immutability and scopes replay state only to its native dispatch', async t => {
  const { ctx, adapter } = await stack(t);
  const message = checkpoint(); const input = markAgentLoopRequest({ provider: 'codex-native', model: 'gpt-6.1-sol', messages: [message] });
  await consume(ctx.llm.stream(input));
  const captured = adapter.seen[0];
  assert(isAgentLoopRequest(captured.options)); assert(Object.isFrozen(captured.options));
  assert.equal(captured.scope.replays.size, 1); assert.equal(replayContext.getStore(), undefined);
  assert.equal(input.messages[0], message);
});

test('prepared call wrapping preserves captured config while restoring incompatible structured tool pairs', async t => {
  const { ctx, adapter } = await stack(t);
  const callId = ToolCallId('tool-call-1');
  const originals = [user('Inspect source'), createAssistantMessage({ source: { provider: 'codex-native', model: 'gpt-6.1-sol' },
    content: [{ type: 'tool-call', id: callId, name: 'read', arguments: '{"path":"test"}' }] }),
  createToolResultMessage({ callId, content: [{ type: 'text', text: 'file content' }] })];
  const call = await ctx.llm.prepareCall({ provider: 'other', model: 'model' });
  const input = { ...call.config, messages: [checkpoint(metadata(originals))] };
  await consume(call.stream(input));
  assert.equal(call.config.provider, 'other');
  assert.deepEqual(adapter.seen[0].options.messages.map(message => message.id), originals.map(message => message.id));
  assert.equal(adapter.seen[0].options.messages[1].content[0].id, adapter.seen[0].options.messages[2].toolCallId);
});

test('concurrent native streams do not share replay maps or leak ambient state', async t => {
  const { ctx, adapter } = await stack(t);
  await Promise.all([1, 2].map(index => consume(ctx.llm.stream({ provider: 'codex-native', model: 'gpt-6.1-sol',
    messages: [checkpoint(metadata([user('request-' + index)]))] }))));
  const [a, b] = adapter.seen;
  assert.notEqual(a.scope.replays, b.scope.replays);
  assert.notEqual([...a.scope.replays.keys()][0], [...b.scope.replays.keys()][0]);
  assert.equal(replayContext.getStore(), undefined);
});

test('native metering uses coherent estimated totals but preserves stock heuristic shadow prices', async t => {
  const { ctx } = await stack(t); const session = Session.create(SessionId('native-price'));
  session.append('request/header', { header: { config: { provider: 'codex-native', model: 'gpt-6.1-sol' } }, reason: 'initial' });
  const message = checkpoint(); session.append('user/message', message, { surfaceOp: 'append' });
  const native = ctx.tokenMeter.measure(session);
  assert.equal(native.surfaceTokens, 32); assert.equal(native.totalTokens, 32);
  assert.equal(native.baseline.kind, 'estimated');
  assert.equal(native.nodes[0].heuristicTokens, estimateMessage(message));
  assert.equal(ctx.tokenMeter.estimateMessage(message), 32);
  const portable = policyContext.run({ portable: true }, () => ctx.tokenMeter.measure(session));
  const expected = nativeMeta(message).originals.reduce((sum, original) => sum + estimateMessage(original), 0);
  assert.equal(portable.surfaceTokens, expected);
  const other = ctx.tokenMeter.measure(session, { config: { provider: 'other', model: 'other' } });
  assert.equal(other.surfaceTokens, expected);
  assert.equal(other.nodes[0].heuristicTokens, native.nodes[0].heuristicTokens);
  assert(Object.isFrozen(other)); assert(Object.isFrozen(other.nodes));
});

test('bounded native diagnostics traverse real causes and AggregateError rather than diagnostic characters', () => {
  const native = new LlmError('Safe sign-in guidance.', 'NATIVE_COMPACTION_AUTH', { status: 401 });
  const wrapped = new Error('wrapper', { cause: new AggregateError([new Error('other'), native]) });
  assert.equal(findNativeFailure(wrapped), native);
  const cycle = new Error('cycle'); cycle.cause = cycle;
  assert.equal(findNativeFailure(cycle), undefined);
  assert.equal(findNativeFailure('NATIVE_COMPACTION_AUTH'), undefined);
});

test('explicit originals recovery restores structured backups and suppresses every old assistant private replay', () => {
  const original = createAssistantMessage({ source: { provider: 'codex-native', model: 'gpt-6.1-sol',
    replayState: { response: { private: 'OLD_ACCOUNT_REASONING' } } }, content: [{ type: 'text', text: 'Visible original answer' }] });
  const tail = createAssistantMessage({ source: { provider: 'codex-native', model: 'gpt-6.1-sol',
    replayState: { response: { private: 'OLD_TAIL_REASONING' } } }, content: [{ type: 'text', text: 'Visible recent answer' }] });
  const options = { provider: 'codex-native', model: 'gpt-6.1-sol', messages: [checkpoint(metadata([original])), tail] };
  const result = policyContext.run({ portable: true, originals: true }, () => projectRequest(options));
  assert.deepEqual(result.options.messages.map(message => message.id), [original.id, tail.id]);
  assert.equal(result.replays.size, 0);
  assert(!JSON.stringify(result.options).includes('OLD_ACCOUNT_REASONING'));
  assert(!JSON.stringify(result.options).includes('OLD_TAIL_REASONING'));
  assert.equal(original.source.replayState.response.private, 'OLD_ACCOUNT_REASONING');
});

test('malformed backup tool pairs and hidden active images are refused', () => {
  const callId = ToolCallId('unanswered');
  const call = createAssistantMessage({ source: { provider: 'codex-native', model: 'gpt-6.1-sol' },
    content: [{ type: 'tool-call', id: callId, name: 'read', arguments: '{}' }] });
  assert.throws(() => makeSummary(metadata([call])), /invalid/);
  const image = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'image', attachment: {
    attachmentId: `sha256:${'b'.repeat(64)}`, bytes: 1, width: 1, height: 1, mediaType: 'image/png',
  } }] });
  assert.throws(() => makeSummary(metadata([image])), /invalid/);
});

test('native adapter capability and route are effect-owned and disappear on plugin unload', async t => {
  const { ctx } = await stack(t);
  // A separate fresh runtime is needed because stack() deliberately owns a fake native route.
  const isolated = new Context(); t.after(() => isolated.fiber.dispose());
  new NativeRuntime(isolated);
  isolated.provide('credentials', { readRecord() { throw new Error('Must not read a real credential while mounting'); } });
  isolated.provide('attachments', {});
  const fiber = await isolated.plugin(nativePlugin, {});
  assert(isolated.get('nativeCodex'));
  assert(isolated.llm.listProviders().some(provider => provider.id === 'codex-native'));
  assert(isolated.nativeCodex.supportsNative('codex-native', 'gpt-6.1-sol'));
  await fiber.dispose();
  assert.equal(isolated.get('nativeCodex'), undefined);
  assert(!isolated.llm.listProviders().some(provider => provider.id === 'codex-native'));
  assert(ctx.llm.listProviders().some(provider => provider.id === 'codex-native'));
});
