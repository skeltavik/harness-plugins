import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context, Service } from '@deepseek-ai/cordis'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import Commands, { CommandId } from '@deepseek-ai/dsh-commands'
import { ManualCompactionError } from '@deepseek-ai/dsh-compaction'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import { createAssistantMessage, createSystemMessage, createUserMessage, LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import SessionStore, { Session, SessionId } from '@deepseek-ai/dsh-session'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import NativeEngine from '../engine.js'
import * as commands from '../commands.js'
import NativeRuntime from '../runtime.js'
import NativeMeter from '../meter.js'
import { expandOriginals, nativeMeta, policyContext, replayContext } from '../state.js'

const SIGNAL = new AbortController().signal
const ROUTE = { provider: 'codex-native', model: 'conversation' }
const DESTINATION = { provider: 'ordinary', model: 'small' }
const REF = { attachmentId: `sha256:${'a'.repeat(64)}`, bytes: 128, name: 'native-context.json' }

class Adapter extends LlmAdapter {
  requests = []
  destinationWindow = 2_000
  error
  failureFor
  policies = []
  replaySizes = []

  resolveModel(provider, model) {
    return Promise.resolve({ provider, id: model, name: model,
      context: { contextWindow: model === 'small' ? this.destinationWindow : 100_000 } })
  }

  async * stream(options) {
    this.requests.push(options)
    this.policies.push(policyContext.getStore())
    this.replaySizes.push(replayContext.getStore()?.replays.size ?? 0)
    const failure = this.failureFor?.(options) ?? this.error
    if (failure !== undefined) throw failure
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'Portable text checkpoint.' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

class NativeService extends Service {
  requests = []
  error
  gate
  started

  constructor(ctx) { super(ctx, 'nativeCodex') }

  async compact(options) {
    this.requests.push(options)
    this.started?.()
    if (this.gate !== undefined) await this.gate
    if (this.error !== undefined) throw this.error
    return { stateRef: REF, accountScope: 'test-account', tokenCount: 12,
      usage: { inputTokens: 900, outputTokens: 12 } }
  }
}

async function harness(t, config = {}) {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  await ctx.plugin(NativeRuntime)
  await ctx.plugin(SessionStore)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(NativeMeter)
  await ctx.plugin(NativeService)
  const adapter = new Adapter()
  ctx.llm.registerAdapter(['codex-native', 'ordinary', 'summary'], adapter)
  await ctx.plugin(NativeEngine, { auto: false, headroomTokens: 0, maxTokens: 256,
    thresholdRatio: 0.5, retainTokens: 0, ...config })
  const flushes = []
  ctx.on('session/flush', session => { flushes.push(session.id) })
  return { ctx, adapter, engine: ctx.compaction, native: ctx.nativeCodex, flushes }
}

let nextSession = 0
function conversation(ctx, { open = false, provider = ROUTE.provider, model = ROUTE.model, imageAt, imageOffloaded = false,
  tailImage = false, privateReplay = false } = {}) {
  const session = ctx.sessions.create(SessionId(`plugin-engine-${++nextSession}`))
  for (let turn = 1; turn <= 3; turn += 1) {
    session.append('turn/start', { turn })
    if (turn === 1) session.append('system/message', {
      turn, step: 1, message: createSystemMessage('The existing system head stays outside the checkpoint.'),
    }, { surfaceOp: 'append' })
    const content = [{ type: 'text', text: `Original task ${turn}: ${'history '.repeat(200)}` }]
    if (imageAt === turn) content.push({ ...image(), ...imageOffloaded ? { offloaded: true } : {} })
    session.append('user/message', createUserMessage({ content, source: { kind: 'user' } }), { surfaceOp: 'append' })
    session.append('step/start', { turn, step: 1 })
    if (turn === 1) session.append('request/header', { header: { config: { provider, model } }, reason: 'initial' })
    session.append('assistant/message', {
      turn, step: 1, stream: [], message: createAssistantMessage({
        content: [{ type: 'text', text: `Original answer ${turn}: ${'answer '.repeat(180)}` },
          ...tailImage && turn === 3 ? [image()] : []],
        source: { provider, model, ...privateReplay ? { replayState: { response: { id: `private-response-${turn}` } } } : {} },
      }),
    }, { surfaceOp: 'append' })
    session.append('step/end', { turn, step: 1 })
    session.append('turn/end', { turn, reason: { kind: 'completed' } })
  }
  if (open) session.append('turn/start', { turn: 4 })
  return session
}

function image() {
  return { type: 'image', attachment: { attachmentId: `sha256:${'b'.repeat(64)}`,
    mediaType: 'image/png', bytes: 10, width: 1, height: 1 } }
}

function owner(session) {
  let active = false
  return {
    id: session.id, session, options: { provider: 'ordinary', model: 'agent-option' },
    runMaintenance(task) {
      if (active) throw new Error('agent already has a maintenance task')
      active = true
      return Promise.resolve(task(SIGNAL)).finally(() => { active = false })
    },
  }
}

function events(session, type) { return session.snapshotEvents().filter(event => event.type === type) }
function switchTo(ctx, agent, config = DESTINATION) {
  return agentEvents(ctx, agent).waterfall('agent/request', { turn: 4, step: 1, signal: SIGNAL }, () => Promise.resolve(config))
}

test('uses the stock installed Basic engine and validates only the new plugin setting', () => {
  assert.ok(NativeEngine.prototype instanceof BasicCompactionEngine)
  assert.ok(!import.meta.resolve('@deepseek-ai/dsh-compaction-basic').includes('/dsh-native-compaction/'))
  assert.equal(NativeEngine.Config({}).nativeFallback, 'error')
  assert.equal(NativeEngine.Config({ nativeFallback: 'summary', auto: false }).nativeFallback, 'summary')
  assert.throws(() => NativeEngine.Config({ nativeFallback: 'silent' }), /nativeFallback/)
})

test('native manual compaction uses the routed model, stock bracket, head/tail retention and flush', async t => {
  const { ctx, engine, native, adapter, flushes } = await harness(t, {
    summarizationProvider: 'summary', summarizationModel: 'override',
  })
  const session = conversation(ctx)
  const original = session.deriveMessages()
  const tail = session.surface.nodes.at(-1)
  const result = await engine.compactNow(owner(session), SIGNAL, CommandId('native-command'))
  const meta = nativeMeta(result.summary)
  assert.equal(native.requests.length, 1)
  assert.equal(adapter.requests.length, 0)
  assert.equal(native.requests[0].provider, ROUTE.provider)
  assert.equal(native.requests[0].model, ROUTE.model)
  assert.equal(native.requests[0].purpose, 'compaction')
  assert.ok(!JSON.stringify(native.requests[0].messages).includes('You are now acting as a compaction engine'))
  assert.deepEqual(meta.originals, original.slice(1, -1))
  assert.deepEqual(meta.stateRef, REF)
  assert.equal(meta.originals.some(message => message.role === 'system'), false)
  assert.equal(result.sourceCommandId, 'native-command')
  assert.equal(session.surface.nodes.at(-1), tail)
  assert.equal(events(session, 'compaction/start').length, 1)
  assert.equal(events(session, 'compaction/end').length, 1)
  assert.equal(events(session, 'compaction/start')[0].data.turn, null)
  assert.equal(events(session, 'compaction/summary')[0].data.llmStreamCall, undefined)
  assert.equal(events(session, 'compaction/summary')[0].data.rawOutput, undefined)
  assert.deepEqual(flushes, [session.id])
  assert.equal(native.requests[0].messages[0].id, original[0].id)
  const restored = Session.create(SessionId('stock-reader'), session.snapshotEvents())
  assert.ok(JSON.stringify(restored.deriveMessages()).includes('Original task 1'))
})

test('normal non-native routes still use the stock summary override', async t => {
  const { ctx, engine, native, adapter } = await harness(t, { summarizationProvider: 'summary', summarizationModel: 'writer' })
  await engine.compactNow(owner(conversation(ctx, { provider: 'ordinary' })), SIGNAL)
  assert.equal(native.requests.length, 0)
  assert.equal(adapter.requests[0].provider, 'summary')
  assert.equal(adapter.requests[0].model, 'writer')
})

test('portable manual compaction deliberately uses a text summary on the original route', async t => {
  const { ctx, engine, native, adapter } = await harness(t)
  const session = conversation(ctx)
  await engine.compactNow(owner(session), SIGNAL)
  const result = await engine.compactPortable(owner(session), SIGNAL)
  assert.equal(native.requests.length, 1)
  assert.equal(adapter.requests.length, 1)
  assert.equal(nativeMeta(result.summary), undefined)
  assert.equal(events(session, 'compaction/summary').at(-1).data.llmStreamCall, true)
  assert.equal(adapter.requests[0].provider, ROUTE.provider)
  assert.equal(adapter.requests[0].messages.some(message => nativeMeta(message) !== undefined), false)
})

for (const code of ['NATIVE_COMPACTION_INVALID_STATE', 'NATIVE_COMPACTION_INCOMPATIBLE_ACCOUNT']) {
  test(`portable summaries recover once from local native replay failures (${code})`, async t => {
    const { ctx, engine, native, adapter } = await harness(t)
    const session = conversation(ctx, { privateReplay: true })
    const originals = session.deriveMessages()
    await engine.compactNow(owner(session), SIGNAL)
    const nativeSummary = JSON.stringify(events(session, 'compaction/summary')[0])
    adapter.failureFor = options => adapter.requests.length === 1 && JSON.stringify(options.messages).includes('__DSH_NATIVE_CODEX_')
      ? new LlmError('Native replay is unavailable; original history is preserved.', code) : undefined
    const result = await engine.compactPortable(owner(session), SIGNAL)
    assert.equal(native.requests.length, 1)
    assert.equal(adapter.requests.length, 2)
    assert.deepEqual(adapter.replaySizes, [1, 0])
    assert.equal(adapter.policies[0].portable, true)
    assert.equal(adapter.policies[0].originals, undefined)
    assert.equal(adapter.policies[1].originals, true)
    assert.deepEqual(adapter.requests[1].messages.slice(0, -1).map(message => message.id), originals.slice(0, -1).map(message => message.id))
    assert.ok(adapter.requests[1].messages.some(message => message.role === 'assistant'))
    assert.equal(adapter.requests[1].messages.some(message => message.role === 'assistant' && message.source.replayState !== undefined), false)
    assert.equal(JSON.stringify(adapter.requests[1].messages).includes('__DSH_NATIVE_CODEX_'), false)
    assert.equal(nativeMeta(result.summary), undefined)
    assert.equal(Object.hasOwn(events(session, 'compaction/summary').at(-1).data, 'llmStreamCall'), false)
    assert.equal(JSON.stringify(events(session, 'compaction/summary')[0]), nativeSummary)
    assert.equal(policyContext.getStore(), undefined)
  })
}

for (const [code, status] of [
  ['NATIVE_COMPACTION_AUTH', 401], ['NATIVE_COMPACTION_TRANSPORT', undefined],
  ['NATIVE_COMPACTION_TIMEOUT', undefined], ['NATIVE_COMPACTION_REQUEST', 503],
]) test(`portable summaries do not retry operational failures (${code})`, async t => {
  const { ctx, engine, native, adapter } = await harness(t)
  const session = conversation(ctx)
  await engine.compactNow(owner(session), SIGNAL)
  const before = [...session.surface.nodes]
  adapter.error = new LlmError('Safe operational failure.', code, status === undefined ? {} : { status })
  await assert.rejects(engine.compactPortable(owner(session), SIGNAL), error => error.code === 'summary' && error.cause.code === code)
  assert.equal(native.requests.length, 1)
  assert.equal(adapter.requests.length, 1)
  assert.equal(adapter.policies[0].originals, undefined)
  assert.deepEqual([...session.surface.nodes], before)
})

test('portable recovery stops after its single originals attempt fails', async t => {
  const { ctx, engine, adapter } = await harness(t)
  const session = conversation(ctx)
  await engine.compactNow(owner(session), SIGNAL)
  const before = [...session.surface.nodes]
  adapter.error = new LlmError('Native replay unavailable.', 'NATIVE_COMPACTION_INVALID_STATE')
  await assert.rejects(engine.compactPortable(owner(session), SIGNAL), error => error.cause.code === 'NATIVE_COMPACTION_INVALID_STATE')
  assert.equal(adapter.requests.length, 2)
  assert.deepEqual(adapter.replaySizes, [1, 0])
  assert.deepEqual([...session.surface.nodes], before)
  assert.equal(events(session, 'compaction/summary').length, 1)
})

test('ordinary native compaction does not automatically recover local replay errors as a summary', async t => {
  const { ctx, engine, native, adapter } = await harness(t, { nativeFallback: 'summary' })
  const session = conversation(ctx)
  await engine.compactNow(owner(session), SIGNAL)
  native.error = new LlmError('Native replay unavailable.', 'NATIVE_COMPACTION_INVALID_STATE')
  await assert.rejects(engine.compactNow(owner(session), SIGNAL), error => error.cause === native.error)
  assert.equal(native.requests.length, 2)
  assert.equal(adapter.requests.length, 0)
})

test('cancellation prevents a portable originals recovery call', async t => {
  const { ctx, engine, adapter } = await harness(t)
  const session = conversation(ctx)
  await engine.compactNow(owner(session), SIGNAL)
  const controller = new AbortController()
  const reason = new Error('cancel before originals recovery')
  adapter.failureFor = () => {
    controller.abort(reason)
    return new LlmError('Native replay unavailable.', 'NATIVE_COMPACTION_INVALID_STATE')
  }
  await assert.rejects(engine.compactPortable(owner(session), controller.signal), error => error === reason)
  assert.equal(adapter.requests.length, 1)
})

test('a recovered model-switch summary keeps its fallback marker without a single-call declaration', async t => {
  const { ctx, engine, adapter } = await harness(t, { auto: true, nativeFallback: 'summary' })
  const session = conversation(ctx)
  await engine.compactNow(owner(session), SIGNAL)
  session.append('turn/start', { turn: 4 })
  adapter.failureFor = () => adapter.requests.length === 1
    ? new LlmError('The native account changed.', 'NATIVE_COMPACTION_INCOMPATIBLE_ACCOUNT') : undefined
  assert.deepEqual(await switchTo(ctx, owner(session)), DESTINATION)
  const summary = events(session, 'compaction/summary').at(-1).data
  assert.match(summary.summary[0].text, /\[Summary fallback: incompatible-target\]/)
  assert.equal(Object.hasOwn(summary, 'llmStreamCall'), false)
  assert.equal(adapter.requests.length, 2)
  assert.deepEqual(adapter.replaySizes, [1, 0])
})

for (const fallback of ['error', 'summary']) test(`selected active images require explicit summary fallback (${fallback})`, async t => {
  const { ctx, engine, native, adapter } = await harness(t, { nativeFallback: fallback })
  const session = conversation(ctx, { imageAt: 1 })
  const before = [...session.surface.nodes]
  const operation = engine.compactNow(owner(session), SIGNAL)
  if (fallback === 'error') {
    await assert.rejects(operation, error => error.code === 'summary' && error.cause.code === 'NATIVE_COMPACTION_UNSUPPORTED_CONTENT')
    assert.deepEqual([...session.surface.nodes], before)
  } else {
    const result = await operation
    assert.match(result.summary[0].text, /\[Summary fallback: unsupported-content\]/)
    assert.equal(adapter.requests.length, 1)
  }
  assert.equal(native.requests.length, 0)
})

test('an image outside the selected span stays untouched and does not block native compaction', async t => {
  const { ctx, engine, native } = await harness(t)
  const session = conversation(ctx, { tailImage: true })
  const tail = session.deriveMessages().at(-1)
  await engine.compactNow(owner(session), SIGNAL)
  assert.equal(native.requests.length, 1)
  assert.deepEqual(session.deriveMessages().at(-1), tail)
})

test('already-offloaded selected images do not block native compaction', async t => {
  const { ctx, engine, native } = await harness(t)
  const session = conversation(ctx, { imageAt: 1, imageOffloaded: true })
  assert.ok(nativeMeta((await engine.compactNow(owner(session), SIGNAL)).summary))
  assert.equal(native.requests.length, 1)
  assert.equal(native.requests[0].messages.flatMap(message => message.content).find(block => block.type === 'image').offloaded, true)
})

test('unclassified direct native reductions reject before opening a transaction', async t => {
  const { ctx, engine, native } = await harness(t)
  const session = conversation(ctx, { open: true })
  const seq = session.seq
  await assert.rejects(engine.compactRegion(session.surface.nodes[1], session.surface.nodes.at(-2), owner(session), SIGNAL),
    error => error.code === 'NATIVE_COMPACTION_INCOMPATIBLE_TARGET' && /compact-portable/.test(error.message))
  assert.equal(session.seq, seq)
  assert.equal(native.requests.length, 0)
})

test('later native checkpoints flatten previous originals without duplicating the system head', async t => {
  const { ctx, engine, native } = await harness(t)
  const session = conversation(ctx)
  const original = session.deriveMessages().slice(1)
  await engine.compactNow(owner(session), SIGNAL)
  session.append('turn/start', { turn: 4 })
  const input = createUserMessage({ content: [{ type: 'text', text: 'More requested work. '.repeat(100) }], source: { kind: 'user' } })
  session.append('user/message', input, { surfaceOp: 'append' })
  session.append('step/start', { turn: 4, step: 1 })
  session.append('assistant/message', { turn: 4, step: 1, stream: [], message: createAssistantMessage({
    content: [{ type: 'text', text: 'Newest retained answer.' }], source: ROUTE,
  }) }, { surfaceOp: 'append' })
  session.append('step/end', { turn: 4, step: 1 })
  session.append('turn/end', { turn: 4, reason: { kind: 'completed' } })
  const result = await engine.compactNow(owner(session), SIGNAL)
  const meta = nativeMeta(result.summary)
  assert.equal(native.requests.length, 2)
  assert.deepEqual(meta.originals, [...original, input])
  assert.equal(meta.originals.some(message => nativeMeta(message) !== undefined), false)
  assert.deepEqual(expandOriginals(session.deriveMessages()).slice(1, -1), meta.originals)
})

for (const fallback of ['error', 'summary']) test(`unsupported static native capability needs explicit fallback (${fallback})`, async t => {
  const { ctx, engine, native, adapter } = await harness(t, { nativeFallback: fallback })
  native.error = new LlmError('This model does not support native compaction.', 'NATIVE_COMPACTION_UNSUPPORTED')
  const operation = engine.compactNow(owner(conversation(ctx)), SIGNAL)
  if (fallback === 'summary') assert.match((await operation).summary[0].text, /unsupported-route/)
  else await assert.rejects(operation, error => error.cause === native.error)
  assert.equal(adapter.requests.length, fallback === 'summary' ? 1 : 0)
})

for (const status of [400, 401, 403, 404, 405, 429, 500, 503]) test(`only HTTP405 can trigger configured fallback (HTTP${status})`, async t => {
  const { ctx, engine, native, adapter } = await harness(t, { nativeFallback: 'summary' })
  native.error = new LlmError('Native request failed.', 'NATIVE_COMPACTION_UNSUPPORTED', { status })
  const operation = engine.compactNow(owner(conversation(ctx)), SIGNAL)
  if (status === 405) assert.match((await operation).summary[0].text, /unsupported-operation/)
  else await assert.rejects(operation, error => error.cause === native.error)
  assert.equal(adapter.requests.length, status === 405 ? 1 : 0)
})

test('transport failures and cancellation never become a summary fallback', async t => {
  const { ctx, engine, native, adapter } = await harness(t, { nativeFallback: 'summary' })
  native.error = new LlmError('Transport failed.', 'TRANSPORT')
  await assert.rejects(engine.compactNow(owner(conversation(ctx)), SIGNAL), error => error.cause === native.error)
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  native.error = undefined
  native.gate = gate.promise
  native.started = () => started.resolve()
  const controller = new AbortController()
  const reason = new Error('cancel native operation')
  const session = conversation(ctx)
  const before = [...session.surface.nodes]
  const operation = engine.compactNow(owner(session), controller.signal)
  await started.promise
  controller.abort(reason)
  gate.resolve()
  await assert.rejects(operation, error => error === reason)
  assert.equal(adapter.requests.length, 0)
  assert.deepEqual([...session.surface.nodes], before)
  assert.equal(events(session, 'compaction/end').length, 1)
})

test('stock idle admission stays reserved and ALS portable policy does not leak to another session', async t => {
  const { ctx, engine, native, adapter } = await harness(t)
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  native.gate = gate.promise
  native.started = () => started.resolve()
  const first = owner(conversation(ctx))
  const operation = engine.compactNow(first, SIGNAL)
  await started.promise
  assert.throws(() => engine.compactNow(first, SIGNAL), error => error instanceof ManualCompactionError && error.code === 'busy')
  assert.equal(policyContext.getStore(), undefined)
  const second = await engine.compactPortable(owner(conversation(ctx)), SIGNAL)
  assert.equal(nativeMeta(second.summary), undefined)
  assert.equal(adapter.requests.length, 1)
  gate.resolve()
  assert.ok(nativeMeta((await operation).summary))
})

for (const fallback of ['error', 'summary']) test(`stock model-switch reduction is classified conservatively (${fallback})`, async t => {
  const { ctx, engine, native, adapter } = await harness(t, { auto: true, nativeFallback: fallback })
  const session = conversation(ctx)
  const agent = owner(session)
  await engine.compactNow(agent, SIGNAL)
  session.append('turn/start', { turn: 4 })
  const before = session.seq
  if (fallback === 'error') {
    await assert.rejects(switchTo(ctx, agent), error => error.code === 'MODEL_SWITCH_COMPACTION_FAILED'
      && /compact-portable/.test(error.message))
    assert.equal(session.seq, before)
    assert.equal(adapter.requests.length, 0)
  } else {
    assert.deepEqual(await switchTo(ctx, agent), DESTINATION)
    assert.equal(adapter.requests.length, 1)
    assert.match(events(session, 'compaction/summary').at(-1).data.summary[0].text, /incompatible-target/)
  }
  assert.equal(native.requests.length, 1)
  assert.equal(session.requestHeader().config.provider, ROUTE.provider)
})

test('a roomy destination needs no compaction and existing automatic pressure/overflow listeners remain single', async t => {
  const { ctx, engine, native, adapter } = await harness(t, { auto: true, thresholdRatio: 0.01 })
  const pressured = conversation(ctx, { open: true })
  await agentEvents(ctx, owner(pressured)).waterfall('agent/pre-step', {
    turn: 4, step: 1, messages: [], modelSelection: ROUTE, signal: SIGNAL,
  }, () => Promise.resolve({ kind: 'enter', messages: [] }))
  assert.equal(native.requests.length, 1)
  const overflow = conversation(ctx, { open: true })
  assert.deepEqual(await agentEvents(ctx, owner(overflow)).waterfall('agent/request-error', {
    turn: 4, step: 1, provider: ROUTE.provider, retryPolicy: undefined, signal: SIGNAL,
    failure: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'context exceeded' },
  }, () => Promise.resolve(undefined)), { kind: 'retry' })
  assert.equal(native.requests.length, 2)
  adapter.destinationWindow = 1_000_000
  const before = pressured.seq
  assert.deepEqual(await switchTo(ctx, owner(pressured)), DESTINATION)
  assert.equal(pressured.seq, before)
  assert.equal(native.requests.length, 2)
})

test('native command failures expose the safe HTTP status and native code instead of a generic summary error', async t => {
  const { ctx, native } = await harness(t)
  await ctx.plugin(Commands)
  await ctx.plugin(commands)
  native.error = new LlmError('Safe native authentication failure.', 'NATIVE_COMPACTION_AUTH', { status: 401 })
  const result = await ctx.commands.execute(owner(conversation(ctx)), '/compact', [], SIGNAL)
  assert.equal(result.result.kind, 'error')
  assert.match(result.result.text, /HTTP 401/)
  assert.match(result.result.text, /NATIVE_COMPACTION_AUTH/)
  assert.doesNotMatch(result.result.text, /usable checkpoint|useful summary/)
})

test('commands report stock busy and cancellation results without a second compaction attempt', async t => {
  const { ctx, native } = await harness(t)
  await ctx.plugin(Commands)
  const fiber = ctx.plugin(commands)
  await fiber
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  t.after(() => gate.resolve())
  native.gate = gate.promise
  native.started = () => started.resolve()
  const agent = owner(conversation(ctx))
  const controller = new AbortController()
  const pending = ctx.commands.execute(agent, '/compact', [], controller.signal)
  await started.promise
  const busy = await ctx.commands.execute(agent, '/compact', [], SIGNAL)
  assert.equal(busy.result.kind, 'error')
  assert.match(busy.result.text, /not idle/)
  const reason = new Error('cancel command')
  const rejected = assert.rejects(pending, error => error === reason)
  controller.abort(reason)
  gate.resolve()
  await rejected
  const cancelled = await ctx.commands.find(agent, 'compact').handler({
    agent, commandId: CommandId('cancelled-handler'), rawInput: '', attachments: [], signal: controller.signal,
  })
  assert.equal(cancelled.kind, 'error')
  assert.match(cancelled.text, /cancelled/i)
  await fiber.dispose()
  assert.equal(native.requests.length, 1)
  assert.equal(events(agent.session, 'compaction/start').length, 1)
  assert.equal(events(agent.session, 'compaction/end').length, 1)
})

test('commands retain stock error outcomes, correlation, usage checks, and disposal', async t => {
  const { ctx } = await harness(t)
  await ctx.plugin(Commands)
  const fiber = ctx.plugin(commands)
  await fiber
  const agent = owner(conversation(ctx))
  assert.equal(ctx.commands.list(agent).filter(command => command.name === 'compact').length, 1)
  assert.equal(ctx.commands.list(agent).filter(command => command.name === 'compact-portable').length, 1)
  const invalid = await ctx.commands.execute(agent, '/compact unexpected', [], SIGNAL)
  assert.match(invalid.result.text, /Usage: \/compact/)
  const native = await ctx.commands.execute(agent, '/compact', [], SIGNAL)
  assert.equal(native.result.kind, 'success')
  assert.match(native.result.text, /native/)
  assert.equal(events(agent.session, 'compaction/start')[0].data.sourceCommandId, native.commandId)
  const portable = await ctx.commands.execute(agent, '/compact-portable', [], SIGNAL)
  assert.equal(portable.result.kind, 'success')
  assert.match(portable.result.text, /summary/)
  await fiber.dispose()
  assert.equal(ctx.commands.find(agent, 'compact'), undefined)
  assert.equal(ctx.commands.find(agent, 'compact-portable'), undefined)
})
