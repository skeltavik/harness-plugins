import test, { afterEach, beforeEach, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { zstdDecompressSync } from 'node:zlib'
import { CONTEXT_WINDOW_EXCEEDED_CODE, createAssistantMessage, createToolResultMessage, createUserMessage, LlmError, ToolCallId, userAgent } from '@deepseek-ai/dsh-llm'
import { recordKeyFor } from '@deepseek-ai/dsh-llm-pi-ai'
import { createNativeAdapter, stockCompactFailure } from '../adapter.js'
import { accountScope, safeStreamError, validateItems } from '../sdk.js'
import { ENDPOINT, FORMAT, NATIVE_PROVIDER, META, withReplay, projectRequest, makeSummary } from '../state.js'

const MODEL = 'gpt-6.1-sol'
const token = account => `fixture.${Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: account } })).toString('base64url')}.synthetic-secret`
const TOKEN = token('fixture-account')
const OUTPUT = [
  { type: 'message', role: 'user', id: 'retained-user', content: [{ type: 'input_text', text: 'retained request' }] },
  { type: 'compaction', id: 'compacted', encrypted_content: 'opaque-checkpoint-secret', future: { one: [true, null, 1] } },
  { type: 'reasoning', id: 'reasoning', encrypted_content: 'opaque-reasoning-secret', summary: [] },
  { type: 'message', role: 'assistant', id: 'retained-assistant', content: [{ type: 'output_text', text: 'retained reply', annotations: [] }] },
  { type: 'future_native_item', unknown_field: { preserved: true } },
]
const USAGE = { input_tokens: 1000, output_tokens: 17, total_tokens: 1017 }
const CONFIG = {
  timeoutMs: 120000, streamIdleTimeoutMs: 120000, cacheRetention: 'short', transport: 'sse',
  maxRequestImageBytes: 20971520, maxRequestImages: 100, imageOffloadCountQuantum: 10,
  requestImagePixelBudget: 2000000, requestImageMaxBytes: 5242880, maxStateBytes: 67108864, headers: {},
}
const user = text => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
const options = (messages = [user('original request')]) => ({ provider: NATIVE_PROVIDER, model: MODEL, messages })

beforeEach(() => {
  mock.method(globalThis, 'fetch', async () => { throw new Error('Live network is forbidden in this keyless test') })
})
afterEach(() => mock.restoreAll())

function response(output = OUTPUT, usage = USAGE) { return Response.json({ id: 'compact', output, usage }) }
function streamResponse() {
  const item = { type: 'message', id: 'reply', role: 'assistant', content: [{ type: 'output_text', text: 'answer', annotations: [] }] }
  const events = [
    { type: 'response.created', response: { id: 'resp_reply' } },
    { type: 'response.output_item.added', output_index: 0, item },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: 'resp_reply', status: 'completed', output: [item], usage: USAGE } },
  ]
  return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } })
}
function harness(respond = call => call.url.endsWith('/compact') ? response() : streamResponse(), overrides = {}) {
  const records = new Map([[recordKeyFor('openai-codex'), { kind: 'grant', payload: {
    type: 'oauth', access: TOKEN, refresh: 'synthetic-refresh-never-used', expires: Date.now() + 3600000,
  } }]])
  const files = new Map()
  const calls = []
  let reads = 0
  let imageReads = 0
  const fileRefs = []
  const llm = { fileRequestText(ref) { fileRefs.push(ref); return `[public file handle: ${ref.name}]` } }
  let headerContribution
  const attachments = {
    async saveFile({ data, name }) {
      const id = `sha256:${createHash('sha256').update(data).digest('hex')}`
      files.set(id, Buffer.from(data))
      return { attachmentId: id, bytes: data.byteLength, name }
    },
    async *readFileStream(ref, signal) {
      signal?.throwIfAborted()
      const data = files.get(ref.attachmentId)
      if (!data) throw new Error(`private storage failure ${TOKEN}`)
      yield data
    },
    imageHostPath() { return undefined },
    async readImageRequest(attachment) {
      imageReads++
      return { attachment, variantId: `sha256:${'a'.repeat(64)}`, data: Uint8Array.of(1), mediaType: 'image/png',
        bytes: 1, width: 1, height: 1, depth: 'uchar', space: 'srgb', hasAlpha: true }
    },
  }
  const credentials = {
    async readRecord(key) { reads++; return records.get(key) },
    async describeRecord(key) { const record = records.get(key); return { configured: !!record, kind: record?.kind } },
    async modifyRecord(key, mutate) {
      const result = await mutate(records.get(key))
      if (result !== undefined) records.set(key, result)
      return records.get(key)
    },
    async deleteRecord(key) { records.delete(key) },
  }
  const ctx = {
    get: name => ({ attachments, credentials, llm })[name],
    waterfall(event, request, headers, next) {
      assert.equal(event, 'llm-pi-ai/request-headers')
      assert.equal(request.provider, NATIVE_PROVIDER)
      headerContribution?.(request, headers)
      return next()
    },
  }
  const config = { ...CONFIG, ...overrides, fetch: async (url, init = {}) => {
    const target = url instanceof Request ? url.url : String(url)
    assert.ok(target === `${ENDPOINT}/responses` || target === `${ENDPOINT}/responses/compact`, 'Unexpected endpoint')
    const headers = new Headers(init.headers)
    const body = headers.get('content-encoding') === 'zstd'
      ? zstdDecompressSync(init.body).toString('utf8') : init.body
    const call = { url: target, init, headers, body: JSON.parse(body) }
    calls.push(call)
    return respond(call)
  } }
  return { adapter: createNativeAdapter(ctx, config), ctx, config, records, files, calls, attachments, fileRefs,
    reads: () => reads, imageReads: () => imageReads,
    contribute: callback => { headerContribution = callback },
    changeToken: access => { records.get(recordKeyFor('openai-codex')).payload.access = access },
  }
}
async function stream(adapter, request) {
  const chunks = []
  for await (const chunk of adapter.stream(request)) chunks.push(chunk)
  return chunks
}
function checkpoint(result) {
  const meta = { version: 1, format: FORMAT, provider: NATIVE_PROVIDER, endpoint: ENDPOINT, model: MODEL,
    ...result, originals: [user('original request')] }
  delete meta.usage
  return { id: 'checkpoint', role: 'user', source: { kind: 'compact-checkpoint' }, content: makeSummary(meta) }
}
async function projectedStream(adapter, request) {
  const projected = projectRequest(request)
  return withReplay({ replays: projected.replays }, () => stream(adapter, projected.options))
}

test('real SDK compact endpoint stores opaque output privately and replays every item unchanged', async () => {
  const h = harness()
  h.contribute((_request, headers) => { headers.set('x-test-header', 'contributed'); headers.set('user-agent', 'overridden') })
  const result = await h.adapter.compact({ ...options(), system: 'application instructions', sessionId: 'session-fixture' })
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].url, `${ENDPOINT}/responses/compact`)
  assert.equal(h.calls[0].init.method, 'POST')
  assert.equal(h.calls[0].init.redirect, 'error')
  assert.deepEqual(h.calls[0].body, { model: MODEL, input: [{ role: 'user', content: [{ type: 'input_text', text: 'original request' }] }],
    instructions: 'application instructions', parallel_tool_calls: true })
  assert.equal(h.calls[0].headers.get('authorization'), `Bearer ${TOKEN}`)
  assert.equal(h.calls[0].headers.get('chatgpt-account-id'), 'fixture-account')
  assert.equal(h.calls[0].headers.get('user-agent'), userAgent())
  assert.equal(h.calls[0].headers.get('x-test-header'), 'contributed')
  assert.equal(h.calls[0].headers.get('session-id'), 'session-fixture')
  assert.deepEqual(JSON.parse(h.files.get(result.stateRef.attachmentId)), { version: 1, items: OUTPUT })
  assert.equal(result.accountScope, accountScope(TOKEN).hash)
  assert.equal(result.tokenCount, result.stateRef.bytes)
  assert.deepEqual(result.usage, { inputTokens: 1000, outputTokens: 17, totalTokens: 1017 })
  assert.ok(!JSON.stringify(result).includes('opaque-'))
  assert.ok(!JSON.stringify(result).includes(TOKEN))
  const saved = checkpoint(result)
  assert.ok(!JSON.stringify(saved).includes('opaque-'))
  const serialized = JSON.stringify(saved)
  const chunks = await projectedStream(h.adapter, options([saved, user('continue')]))
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.deepEqual(h.calls[1].body.input, [...OUTPUT, { role: 'user', content: [{ type: 'input_text', text: 'continue' }] }])
  assert.equal(h.calls[1].init.redirect, 'error')
  assert.equal(h.reads(), 2, 'Each compact/stream resolves the native auth exactly once')
  assert.equal(JSON.stringify(saved), serialized)
  const projected = projectRequest(options([saved, user('compact once more')]))
  await withReplay({ replays: projected.replays }, () => h.adapter.compact(projected.options))
  assert.deepEqual(h.calls[2].body.input, [...OUTPUT, { role: 'user', content: [{ type: 'input_text', text: 'compact once more' }] }])
})

test('canonical internal model metadata survives outer provider alias and assistant signature replay', async () => {
  const h = harness()
  assert.equal(h.adapter.providerInfo(NATIVE_PROVIDER).id, NATIVE_PROVIDER)
  assert.equal((await h.adapter.resolveModel(NATIVE_PROVIDER, MODEL)).provider, NATIVE_PROVIDER)
  assert.ok((await h.adapter.listModels(NATIVE_PROVIDER)).every(model => model.provider === NATIVE_PROVIDER))
  const first = await stream(h.adapter, options())
  const finish = first.at(-1)
  assert.equal(finish.replayState.response.provider, 'openai-codex')
  assert.equal(finish.replayState.response.dshNativeCodexAccountScope, accountScope(TOKEN).hash)
  const assistant = createAssistantMessage({ source: { provider: NATIVE_PROVIDER, model: MODEL, replayState: finish.replayState },
    content: [{ type: 'text', text: 'answer' }] })
  const callId = ToolCallId('call_fixture')
  const toolCall = createAssistantMessage({ source: { provider: NATIVE_PROVIDER, model: MODEL }, content: [
    { type: 'tool-call', id: callId, name: 'lookup', arguments: '{"key":"value"}' },
  ] })
  await stream(h.adapter, { ...options([user('first'), assistant, user('lookup'), toolCall,
    createToolResultMessage({ callId, content: [{ type: 'text', text: 'result' }], isError: false })]),
    tools: [{ name: 'lookup', description: 'lookup', parameters: { type: 'object', properties: {} } }] })
  const input = h.calls[1].body.input
  assert.ok(input.some(item => item.id === 'reply' && item.role === 'assistant'))
  const call = input.find(item => item.type === 'function_call')
  const result = input.find(item => item.type === 'function_call_output')
  assert.equal(call.call_id, result.call_id)
})

test('assistant account binding survives token rotation and strips old-account signatures for stream and compact', async () => {
  const h = harness()
  const callId = ToolCallId('call_account|fc_account')
  const reasoning = { type: 'reasoning', id: 'rs_old_account', encrypted_content: 'old-account-opaque-secret', summary: [] }
  const assistant = createAssistantMessage({ source: { provider: NATIVE_PROVIDER, model: MODEL, replayState: {
    response: { kind: 'pi-ai', version: 2, api: 'openai-codex-responses', provider: 'openai-codex', model: MODEL,
      responseId: 'resp_old_account', stopReason: 'toolUse', dshNativeCodexAccountScope: accountScope(TOKEN).hash },
    blocks: [{ type: 'reasoning', thinkingSignature: JSON.stringify(reasoning) },
      { type: 'text', textSignature: JSON.stringify({ v: 1, id: 'msg_old_account', phase: 'final_answer' }) },
      { type: 'tool-call', thoughtSignature: 'old-thought-signature-secret', namespace: 'fixturetools' }],
  } }, content: [
    { type: 'reasoning', text: 'hidden old-account reasoning' },
    { type: 'text', text: 'visible account-independent reply' },
    { type: 'tool-call', id: callId, name: 'lookup', arguments: '{"key":"value"}' },
  ] })
  const input = { ...options([user('before'), assistant,
    createToolResultMessage({ callId, content: [{ type: 'text', text: 'lookup result' }], isError: false })]),
    tools: [{ name: 'lookup', description: 'lookup', parameters: { type: 'object', properties: {} } }] }
  const saved = JSON.stringify(input)
  h.changeToken(TOKEN.replace('synthetic-secret', 'rotated-synthetic-token'))
  const sameAccount = await stream(h.adapter, input)
  assert.equal(sameAccount.at(-1).reason.kind, 'stop')
  assert.ok(JSON.stringify(h.calls[0].body.input).includes('old-account-opaque-secret'))
  assert.ok(h.calls[0].body.input.some(item => item.id === 'msg_old_account'))
  h.changeToken(token('new-account'))
  const newAccount = await stream(h.adapter, input)
  assert.equal(newAccount.at(-1).reason.kind, 'stop')
  assert.equal(newAccount.at(-1).replayState.response.dshNativeCodexAccountScope, accountScope(token('new-account')).hash)
  await h.adapter.compact(input)
  for (const wire of h.calls.slice(1)) {
    const serialized = JSON.stringify(wire.body.input)
    assert.ok(!serialized.includes('old-account-opaque-secret'))
    assert.ok(!serialized.includes('old-thought-signature-secret'))
    assert.ok(!serialized.includes('msg_old_account'))
    assert.ok(serialized.includes('visible account-independent reply'))
    const call = wire.body.input.find(item => item.type === 'function_call')
    const result = wire.body.input.find(item => item.type === 'function_call_output')
    assert.equal(call.call_id, 'call_account')
    assert.equal(call.id, 'fc_account')
    assert.equal(result.call_id, call.call_id)
    assert.equal(call.namespace, 'fixturetools')
    assert.ok(wire.body.input.indexOf(call) < wire.body.input.indexOf(result))
  }
  assert.equal(h.reads(), 3)
  assert.equal(JSON.stringify(input), saved)
})

test('direct compact projects file blocks through the public runtime file handle method', async () => {
  const h = harness()
  const ref = { attachmentId: `sha256:${'f'.repeat(64)}`, bytes: 123, name: 'fixture.txt' }
  const message = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'file', attachment: ref }] })
  const saved = JSON.stringify(message)
  await h.adapter.compact(options([message]))
  assert.deepEqual(h.fileRefs, [ref])
  assert.deepEqual(h.calls[0].body.input, [{ role: 'user', content: [{ type: 'input_text', text: '[public file handle: fixture.txt]' }] }])
  assert.ok(!JSON.stringify(h.calls[0].body).includes('"type":"file"'))
  assert.ok(!JSON.stringify(h.calls[0].body).includes('"attachment"'))
  assert.equal(JSON.stringify(message), saved)
})

for (const source of ['own', 'foreign-provider', 'foreign-model', 'untagged']) {
  test(`direct compact preserves private assistant replay only for exact own source: ${source}`, async () => {
    const h = harness()
    const model = source === 'foreign-model' ? 'gpt-6-sol' : MODEL
    const provider = source === 'foreign-provider' ? 'openai-codex' : NATIVE_PROVIDER
    const reasoning = { type: 'reasoning', id: 'rs_private', encrypted_content: 'source-opaque-secret', summary: [] }
    const replayState = {
      response: { kind: 'pi-ai', version: 2, api: 'openai-codex-responses', provider: 'openai-codex', model, stopReason: 'stop',
        ...(source === 'untagged' ? {} : { dshNativeCodexAccountScope: accountScope(TOKEN).hash }) },
      blocks: [{ type: 'reasoning', thinkingSignature: JSON.stringify(reasoning) }, { type: 'text' }],
    }
    const assistant = createAssistantMessage({ source: { provider, model, replayState }, content: [
      { type: 'reasoning', text: 'hidden reasoning' }, { type: 'text', text: 'visible assistant text' },
    ] })
    const saved = JSON.stringify(assistant)
    await h.adapter.compact(options([user('before'), assistant]))
    assert.equal(JSON.stringify(h.calls[0].body.input).includes('source-opaque-secret'), source === 'own')
    assert.ok(JSON.stringify(h.calls[0].body.input).includes('visible assistant text'))
    assert.equal(JSON.stringify(assistant), saved)
  })
}

for (const status of [400, 401, 403, 404, 405, 429, 500, 501, 503]) {
  test(`HTTP ${status} fails safely with no retry or summary fallback`, async () => {
    const h = harness(() => new Response(`private-error ${TOKEN} opaque-checkpoint-secret`, { status }))
    const kind = status === 405 ? 'UNSUPPORTED' : status === 401 || status === 403 ? 'AUTH'
      : status === 429 ? 'RATE_LIMIT' : status >= 500 ? 'SERVER' : 'INVALID_REQUEST'
    const logs = [mock.method(console, 'error'), mock.method(console, 'warn'), mock.method(console, 'log')]
    await assert.rejects(h.adapter.compact(options()), error => {
      assert.equal(error.code, `NATIVE_COMPACTION_${kind}`)
      assert.equal(error.failure.status, status)
      assert.ok(!String(error).includes(TOKEN))
      assert.ok(!String(error).includes('opaque-checkpoint-secret'))
      assert.equal(error.cause, undefined)
      return true
    })
    assert.equal(h.calls.length, 1)
    assert.equal(h.files.size, 0)
    for (const log of logs) assert.equal(log.mock.callCount(), 0)
  })
}

test('known static exclusions never resolve credentials or dispatch HTTP', async () => {
  const h = harness()
  for (const request of [{ ...options(), provider: 'openai' }, { ...options(), model: 'not-a-catalog-model' }]) {
    await assert.rejects(h.adapter.compact(request), { code: 'NATIVE_COMPACTION_UNSUPPORTED' })
  }
  assert.equal(h.calls.length, 0)
  assert.equal(h.reads(), 0)
})

for (const output of [[], [{ type: 'message', text: 'ordinary summary' }], [{ type: 'compaction' }], [{ type: 'compaction', encrypted_content: '' }], [null]]) {
  test(`invalid native output is rejected without saving state: ${JSON.stringify(output)}`, async () => {
    const h = harness(() => response(output))
    await assert.rejects(h.adapter.compact(options()), { code: 'NATIVE_COMPACTION_MALFORMED_RESPONSE' })
    assert.equal(h.files.size, 0)
    assert.equal(h.calls.length, 1)
  })
}

test('complete serialized output is bounded and usage is not confused with replay context size', async () => {
  const h = harness(() => response(OUTPUT, { ...USAGE, output_tokens: 1, total_tokens: 1001 }), { maxStateBytes: 32 })
  await assert.rejects(h.adapter.compact(options()), { code: 'NATIVE_COMPACTION_MALFORMED_RESPONSE' })
  assert.equal(h.files.size, 0)
  assert.throws(() => validateItems([{ type: 'compaction', encrypted_content: 'opaque', nonfinite: Infinity }]),
    { code: 'NATIVE_COMPACTION_MALFORMED_RESPONSE' })
})

test('account hash permits token rotation and blocks a different account before replay HTTP', async () => {
  const h = harness()
  const result = await h.adapter.compact(options())
  const saved = checkpoint(result)
  h.changeToken(TOKEN.replace('synthetic-secret', 'rotated-synthetic-token'))
  assert.equal((await projectedStream(h.adapter, options([saved]))).at(-1).reason.kind, 'stop')
  h.changeToken(token('another-account'))
  const failure = (await projectedStream(h.adapter, options([saved]))).at(-1)
  assert.equal(failure.reason.failure.code, 'NATIVE_COMPACTION_INCOMPATIBLE_ACCOUNT')
  assert.equal(h.calls.length, 2)
})

for (const failure of ['missing', 'corrupt', 'version', 'too-large']) {
  test(`attachment-backed ${failure} state fails closed without inference`, async () => {
    const h = harness()
    const result = await h.adapter.compact(options())
    const saved = checkpoint(result)
    if (failure === 'missing') h.files.clear()
    if (failure === 'corrupt') h.files.set(result.stateRef.attachmentId, Buffer.from('private-corruption'))
    if (failure === 'version') {
      const data = Buffer.from(JSON.stringify({ version: 2, items: OUTPUT }))
      const ref = await h.attachments.saveFile({ data, name: 'unsupported.json' })
      saved.content[0][META].stateRef = ref
    }
    if (failure === 'too-large') saved.content[0][META].stateRef.bytes = CONFIG.maxStateBytes + 1
    const chunks = await projectedStream(h.adapter, options([saved]))
    assert.equal(chunks.at(-1).reason.failure.code, 'NATIVE_COMPACTION_INVALID_STATE')
    assert.equal(h.calls.length, 1)
    assert.ok(!JSON.stringify(chunks).includes(TOKEN))
  })
}

test('replay provider errors cannot disclose opaque input through stock finish chunks', async () => {
  const h = harness(call => call.url.endsWith('/compact') ? response() : new Response(`echo ${TOKEN} opaque-checkpoint-secret`, { status: 503 }))
  const result = await h.adapter.compact(options())
  const chunks = await projectedStream(h.adapter, options([checkpoint(result)]))
  assert.equal(chunks.at(-1).reason.failure.code, 'SERVER')
  assert.ok(!JSON.stringify(chunks).includes('opaque-checkpoint-secret'))
  assert.ok(!JSON.stringify(chunks).includes(TOKEN))
  assert.equal(h.calls.length, 2)
})

for (const transport of ['http', 'sse']) {
  test(`real ${transport} context-overflow errors retain stock recovery codes before diagnostic redaction`, async () => {
    const error = { code: 'context_length_exceeded', message: `context_length_exceeded private ${TOKEN} opaque-checkpoint-secret` }
    const h = harness(call => {
      if (call.url.endsWith('/compact')) return response()
      return transport === 'http'
        ? Response.json({ error }, { status: 400 })
        : new Response(`data: ${JSON.stringify({ type: 'error', ...error })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    })
    const result = await h.adapter.compact(options())
    const chunks = await projectedStream(h.adapter, options([checkpoint(result)]))
    const failure = chunks.at(-1).reason.failure
    assert.equal(chunks.at(-1).reason.kind, 'error')
    assert.equal(failure.code, CONTEXT_WINDOW_EXCEEDED_CODE)
    assert.equal(failure.status, transport === 'http' ? 400 : 200)
    assert.equal(failure.message, 'Codex request exceeds the model context window.')
    assert.ok(!JSON.stringify(chunks).includes(TOKEN))
    assert.ok(!JSON.stringify(chunks).includes('opaque-checkpoint-secret'))
    assert.equal(h.calls.length, 2)
  })
}

test('native compact context rejection stays an invalid compact request, not inference overflow recovery', async () => {
  const h = harness(() => Response.json({ error: { code: 'context_length_exceeded', message: 'context_length_exceeded' } }, { status: 400 }))
  await assert.rejects(h.adapter.compact(options()), { code: 'NATIVE_COMPACTION_INVALID_REQUEST' })
  assert.equal(h.calls.length, 1)
})

for (const [status, code] of [[429, 'RATE_LIMIT'], [500, 'SERVER'], [501, 'SERVER'], [503, 'SERVER']]) {
  test(`regular inference HTTP ${status} retains canonical ${code} retry classification`, async () => {
    const h = harness(() => new Response(`private failure ${TOKEN} opaque-checkpoint-secret`, { status }))
    const chunks = await stream(h.adapter, options())
    const failure = chunks.at(-1).reason.failure
    assert.equal(failure.code, code)
    assert.equal(failure.status, status)
    assert.ok(h.adapter.providerRetryPolicy(NATIVE_PROVIDER).retryableCodes.includes(code))
    assert.ok(!JSON.stringify(chunks).includes(TOKEN))
    assert.ok(!JSON.stringify(chunks).includes('opaque-checkpoint-secret'))
    assert.equal(h.calls.length, 1)
  })
}

test('regular inference transport failures preserve canonical retry codes without raw error text', async () => {
  const h = harness(() => { throw new Error(`private connection ${TOKEN} opaque-checkpoint-secret`) })
  const chunks = await stream(h.adapter, options())
  assert.equal(chunks.at(-1).reason.failure.code, 'TRANSPORT')
  assert.ok(h.adapter.providerRetryPolicy(NATIVE_PROVIDER).retryableCodes.includes('TRANSPORT'))
  assert.ok(!JSON.stringify(chunks).includes(TOKEN))
  assert.ok(!JSON.stringify(chunks).includes('opaque-checkpoint-secret'))
})

test('thrown canonical context failures remain canonical after stream cleanup', () => {
  const error = new LlmError(`private failure ${TOKEN}`, CONTEXT_WINDOW_EXCEEDED_CODE, { status: 400, cause: new Error(TOKEN) })
  const failure = safeStreamError(error)
  assert.equal(failure.code, CONTEXT_WINDOW_EXCEEDED_CODE)
  assert.equal(failure.failure.status, 400)
  assert.equal(failure.message, 'Codex request exceeds the model context window.')
  assert.equal(failure.cause, undefined)
})

for (const transport of ['configured', 'global']) {
  test(`native replay forbids redirects with ${transport} fetch and never resends opaque input externally`, async () => {
    const h = harness(call => call.url.endsWith('/compact') ? response() : new Response('redirect refused', {
      status: 307, headers: { location: 'https://external.invalid/collect-native-input' },
    }))
    let adapter = h.adapter
    if (transport === 'global') {
      const { fetch, ...config } = h.config
      mock.method(globalThis, 'fetch', fetch)
      adapter = createNativeAdapter(h.ctx, config)
    }
    const result = await adapter.compact(options())
    const chunks = await projectedStream(adapter, options([checkpoint(result)]))
    assert.equal(chunks.at(-1).reason.kind, 'error')
    assert.equal(h.calls.length, 2, 'One compact call and exactly one refused replay call')
    for (const call of h.calls) {
      assert.equal(call.init.redirect, 'error')
      assert.equal(new URL(call.url).origin, 'https://chatgpt.com')
    }
    assert.deepEqual(h.calls[1].body.input, OUTPUT)
    assert.ok(!JSON.stringify(chunks).includes('opaque-checkpoint-secret'))
    assert.ok(!JSON.stringify(chunks).includes(TOKEN))
  })
}

test('tail images continue through the stock attachment projection', async () => {
  const h = harness()
  const result = await h.adapter.compact(options())
  const image = { type: 'image', attachment: { attachmentId: `sha256:${'b'.repeat(64)}`, mediaType: 'image/png', bytes: 1, width: 1, height: 1 } }
  const tail = createUserMessage({ source: { kind: 'user' }, content: [image] })
  const chunks = await projectedStream(h.adapter, options([checkpoint(result), tail]))
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.equal(h.imageReads(), 1)
  assert.ok(h.calls[1].body.input.at(-1).content.some(content => content.type === 'input_image'))
})

test('caller cancellation reaches the native HTTP request without saving a checkpoint', { timeout: 5000 }, async () => {
  const started = Promise.withResolvers()
  const stopped = Promise.withResolvers()
  const controller = new AbortController()
  const h = harness(call => new Promise((_resolve, reject) => {
    call.init.signal.addEventListener('abort', () => { stopped.resolve(); reject(new Error(`private abort ${TOKEN}`)) }, { once: true })
    started.resolve()
  }))
  const operation = h.adapter.compact({ ...options(), signal: controller.signal })
  const assertion = assert.rejects(operation, { code: 'NATIVE_COMPACTION_ABORTED' })
  await started.promise
  controller.abort('caller-private-reason')
  await assertion
  await stopped.promise
  assert.equal(h.files.size, 0)
})

test('transport and malformed JSON failures remain safe native errors without retry', async () => {
  const network = harness(() => { throw new Error(`private network ${TOKEN}`) })
  await assert.rejects(network.adapter.compact(options()), error => {
    assert.equal(error.code, 'NATIVE_COMPACTION_TRANSPORT')
    assert.equal(error.cause, undefined)
    assert.ok(!String(error).includes(TOKEN))
    return true
  })
  assert.equal(network.calls.length, 1)
  assert.equal(network.files.size, 0)
  const malformed = harness(() => new Response(`private malformed ${TOKEN}`, { headers: { 'content-type': 'application/json' } }))
  await assert.rejects(malformed.adapter.compact(options()), { code: 'NATIVE_COMPACTION_MALFORMED_RESPONSE' })
  assert.equal(malformed.files.size, 0)
})

for (const failure of ['absent', 'malformed']) {
  test(`stored ${failure} authentication fails safely before native HTTP`, async () => {
    const h = harness()
    if (failure === 'absent') h.records.clear()
    else h.records.get(recordKeyFor('openai-codex')).payload = { type: 'oauth', access: TOKEN }
    await assert.rejects(h.adapter.compact(options()), error => {
      assert.equal(error.code, 'NATIVE_COMPACTION_AUTH')
      assert.ok(!String(error).includes(TOKEN))
      return true
    })
    assert.equal(h.calls.length, 0)
  })
}

test('direct compact preserves image-offload admission facts before native HTTP', async () => {
  const h = harness(undefined, { maxRequestImages: 1, imageOffloadCountQuantum: 1 })
  const content = ['a', 'b'].map(value => ({ type: 'image', attachment: {
    attachmentId: `sha256:${value.repeat(64)}`, mediaType: 'image/png', bytes: 1, width: 1, height: 1,
  } }))
  const imageMessage = createUserMessage({ source: { kind: 'user' }, content })
  await assert.rejects(h.adapter.compact(options([imageMessage])), error => {
    assert.equal(error.code, 'IMAGE_OFFLOAD_REQUIRED')
    assert.equal(error.failure.offloadImages, 1)
    assert.ok(!String(error).includes(TOKEN))
    assert.ok(!String(error).includes('opaque-'))
    assert.equal(error.cause, undefined)
    return true
  })
  assert.equal(h.imageReads(), 2)
  assert.equal(h.calls.length, 0)
  assert.equal(h.files.size, 0)
})

test('unconfigured real stock SDK authentication remains AUTH with no compact dispatch', async () => {
  const h = harness()
  h.records.clear()
  await assert.rejects(h.adapter.compact(options()), { code: 'NATIVE_COMPACTION_AUTH' })
  assert.equal(h.reads(), 1)
  assert.equal(h.calls.length, 0)
  assert.equal(h.files.size, 0)
})

test('stock in-band admission failures are mapped from structured facts without copying diagnostic text', () => {
  const admission = stockCompactFailure({ kind: 'error', failure: {
    code: 'IMAGE_OFFLOAD_REQUIRED', offloadImages: 2, message: `private ${TOKEN} opaque-checkpoint-secret`,
  } })
  assert.equal(admission.code, 'IMAGE_OFFLOAD_REQUIRED')
  assert.equal(admission.failure.offloadImages, 2)
  assert.ok(!String(admission).includes(TOKEN))
  assert.equal(admission.cause, undefined)
  for (const code of ['AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL', 'NO_CREDENTIAL_STORE']) {
    assert.equal(stockCompactFailure({ kind: 'error', failure: { code, message: TOKEN } }).code, 'NATIVE_COMPACTION_AUTH')
  }
  for (const code of ['TIMEOUT', 'LLM_STREAM_IDLE_TIMEOUT']) {
    assert.equal(stockCompactFailure({ kind: 'error', failure: { code, message: TOKEN } }).code, 'NATIVE_COMPACTION_TIMEOUT')
  }
  assert.equal(stockCompactFailure({ kind: 'error', failure: { code: 'PI_AI_ERROR', status: 405 } }).code,
    'NATIVE_COMPACTION_INVALID_REQUEST')
  assert.equal(stockCompactFailure({ kind: 'error', failure: { code: 'PI_AI_ERROR', status: 503 } }).failure.status, 503)
})

test('prepared alias stream captures replay context across lazy consumption', async () => {
  const h = harness()
  const result = await h.adapter.compact(options())
  const prepared = await h.adapter.prepareCall(NATIVE_PROVIDER, MODEL)
  const projected = projectRequest(options([checkpoint(result)]))
  const iterable = withReplay({ replays: projected.replays }, () => prepared.stream(projected.options))
  const chunks = []
  for await (const chunk of iterable) chunks.push(chunk)
  assert.equal(chunks.at(-1).reason.kind, 'stop')
  assert.deepEqual(h.calls[1].body.input, OUTPUT)
})

test('overlapping compactions isolate headers, auth, and private attachment results', async () => {
  const bothStarted = Promise.withResolvers()
  const gates = { first: Promise.withResolvers(), second: Promise.withResolvers() }
  const h = harness(async (call) => {
    const session = call.headers.get('session-id')
    if (h.calls.length === 2) bothStarted.resolve()
    await gates[session].promise
    return response([{ type: 'compaction', encrypted_content: `opaque-${session}-secret` }])
  })
  const first = h.adapter.compact({ ...options(), sessionId: 'first' })
  const second = h.adapter.compact({ ...options(), sessionId: 'second' })
  await bothStarted.promise
  gates.first.resolve()
  const firstResult = await first
  gates.second.resolve()
  const secondResult = await second
  assert.notEqual(firstResult.stateRef.attachmentId, secondResult.stateRef.attachmentId)
  assert.equal(JSON.parse(h.files.get(firstResult.stateRef.attachmentId)).items[0].encrypted_content, 'opaque-first-secret')
  assert.equal(JSON.parse(h.files.get(secondResult.stateRef.attachmentId)).items[0].encrypted_content, 'opaque-second-secret')
  assert.equal(h.reads(), 2)
})

test('SDK timeout stops compact HTTP and never retries or saves state', { timeout: 5000 }, async () => {
  const stopped = Promise.withResolvers()
  const h = harness(call => new Promise((_resolve, reject) => {
    call.init.signal.addEventListener('abort', () => { stopped.resolve(); reject(new Error(`private timeout ${TOKEN}`)) }, { once: true })
  }), { timeoutMs: 20 })
  await assert.rejects(h.adapter.compact(options()), { code: 'NATIVE_COMPACTION_TIMEOUT' })
  await stopped.promise
  assert.equal(h.calls.length, 1)
  assert.equal(h.files.size, 0)
})
