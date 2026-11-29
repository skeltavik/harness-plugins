/** Public pi-ai/OpenAI SDK bridge for native compact requests and exact attachment-backed replay. */
import { createHash } from 'node:crypto'
import OpenAI from 'openai'
import { CONTEXT_WINDOW_EXCEEDED_CODE, isQuotaExceededError, LlmError, QUOTA_EXCEEDED_CODE } from '@deepseek-ai/dsh-llm'
import { openaiCodexProvider } from '@earendil-works/pi-ai/providers/openai-codex'
import { AssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream'
import { convertResponsesMessages } from '@earendil-works/pi-ai/api/openai-responses-shared'
import { createGrammarToolInputProperties } from '@earendil-works/pi-ai/api/constrained-sampling'
import { clampOpenAIPromptCacheKey } from '@earendil-works/pi-ai/api/openai-prompt-cache'
import { getDeclaredTools, getInitialSystemMessage, resolveTranscript } from '@earendil-works/pi-ai/utils/transcript'
import { getSystemMessageText } from '@earendil-works/pi-ai/utils/text'
import { isContextOverflow } from '@earendil-works/pi-ai/utils/overflow'
import { ENDPOINT, NATIVE_PROVIDER, isCompatible, replayContext } from './state.js'

const ALLOWED_TOOL_PROVIDERS = new Set(['openai', 'openai-codex', 'opencode'])
const SAFE_MESSAGES = {
  UNSUPPORTED: 'Native Codex compaction is not supported by this model or endpoint.',
  AUTH: 'Native Codex authentication failed; sign in to OpenAI Codex and retry.',
  ABORTED: 'Native Codex operation was cancelled; the existing context is unchanged.',
  TIMEOUT: 'Native Codex operation timed out; the existing context is unchanged.',
  SERVER: 'The Codex server rejected native compaction; retry later. Existing context is unchanged.',
  RATE_LIMIT: 'Codex rate-limited native compaction; retry later. Existing context is unchanged.',
  INVALID_REQUEST: 'Codex rejected the native compact request; verify the selected model and account.',
  TRANSPORT: 'The native Codex connection failed; retry the operation. Existing context is unchanged.',
  MALFORMED_RESPONSE: 'Codex returned an invalid native checkpoint; the existing context is unchanged.',
  INVALID_STATE: 'The saved native checkpoint could not be verified; restore portable context before retrying.',
  INCOMPATIBLE_ACCOUNT: 'The native checkpoint belongs to a different Codex account; restore portable context before retrying.',
  FAILED: 'Native Codex could not complete the operation; check the provider configuration and retry.',
}

/** Construct a safe, machine-routable failure without retaining provider bodies or thrown causes. */
export function nativeError(kind, status) {
  return new LlmError(SAFE_MESSAGES[kind] ?? SAFE_MESSAGES.FAILED, `NATIVE_COMPACTION_${kind}`,
    Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : undefined)
}

/** Redact errors at the external SDK/storage boundary; never classify generic 400/404 or 5xx as unsupported. */
export function safeNativeError(error, signal) {
  if (signal?.aborted) return nativeError('ABORTED')
  if (error instanceof LlmError && error.code.startsWith('NATIVE_COMPACTION_')) {
    return nativeError(error.code.slice('NATIVE_COMPACTION_'.length), error.failure?.status)
  }
  const status = error?.status
  if (status === 405) return nativeError('UNSUPPORTED', status)
  if (status === 401 || status === 403) return nativeError('AUTH', status)
  if (status === 429) return nativeError('RATE_LIMIT', status)
  if (Number.isInteger(status) && status >= 500 && status <= 599) return nativeError('SERVER', status)
  if (Number.isInteger(status) && status >= 400 && status <= 499) return nativeError('INVALID_REQUEST', status)
  if (error instanceof SyntaxError) return nativeError('MALFORMED_RESPONSE')
  if (error instanceof OpenAI.APIConnectionTimeoutError) return nativeError('TIMEOUT')
  if (error instanceof OpenAI.APIUserAbortError) return nativeError('ABORTED')
  if (error instanceof OpenAI.APIConnectionError) return nativeError('TRANSPORT')
  return nativeError('FAILED')
}

const STREAM_MESSAGES = {
  [CONTEXT_WINDOW_EXCEEDED_CODE]: 'Codex request exceeds the model context window.',
  [QUOTA_EXCEEDED_CODE]: 'Codex account quota is exhausted; check the provider account.',
  AUTH: 'Codex authentication failed; sign in to OpenAI Codex and retry.',
  ABORTED: 'Codex request was cancelled.',
  TIMEOUT: 'Codex request timed out; retry the request.',
  SERVER: 'Codex server failed to complete the request; retry later.',
  RATE_LIMIT: 'Codex rate-limited the request; retry later.',
  INVALID_REQUEST: 'Codex rejected the request; verify the model and account configuration.',
  TRANSPORT: 'Codex connection failed; retry the request.',
  MALFORMED_RESPONSE: 'Codex returned an invalid response; retry the request.',
  EMPTY_RESPONSE: 'Codex returned an empty response; retry the request.',
  PI_AI_ERROR: 'Codex request failed; check the provider account and retry.',
}

/** Keep stock inference recovery and retry codes while replacing every external diagnostic with fixed safe text. */
export function safeStreamError(error, signal) {
  const facts = error instanceof LlmError ? error.failure : error ?? {}
  const status = facts.status
  let code = typeof facts.code === 'string' ? facts.code : undefined
  if (signal?.aborted) code = 'ABORTED'
  if (code?.startsWith('NATIVE_COMPACTION_') && Object.hasOwn(STREAM_MESSAGES, code.slice('NATIVE_COMPACTION_'.length))) {
    code = code.slice('NATIVE_COMPACTION_'.length)
  }
  if (Object.hasOwn(STREAM_MESSAGES, code)) {
    return new LlmError(STREAM_MESSAGES[code], code,
      Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : undefined)
  }
  if (code?.startsWith('NATIVE_COMPACTION_') && error instanceof LlmError) return safeNativeError(error, signal)
  if (status === 401 || status === 403) code = 'AUTH'
  else if (status === 429) code = 'RATE_LIMIT'
  else if (Number.isInteger(status) && status >= 500 && status <= 599) code = 'SERVER'
  else if (Number.isInteger(status) && status >= 400 && status <= 499) code = 'INVALID_REQUEST'
  else if (error instanceof OpenAI.APIConnectionTimeoutError) code = 'TIMEOUT'
  else if (error instanceof OpenAI.APIUserAbortError) code = 'ABORTED'
  else if (error instanceof OpenAI.APIConnectionError) code = 'TRANSPORT'
  else code = 'PI_AI_ERROR'
  return new LlmError(STREAM_MESSAGES[code], code,
    Number.isInteger(status) && status >= 100 && status <= 599 ? { status } : undefined)
}

function streamEventFailure(message, status, model, signal) {
  if (message.stopReason === 'aborted') return safeStreamError({ code: 'ABORTED', status }, signal)
  if (status === 401 || status === 403 || status === 429 || (Number.isInteger(status) && status >= 500)) {
    return safeStreamError({ status }, signal)
  }
  // Classify the original SDK error before removing provider text that may echo opaque request items.
  if (isContextOverflow(message, model.contextWindow)) {
    return safeStreamError({ code: CONTEXT_WINDOW_EXCEEDED_CODE, status }, signal)
  }
  if (isQuotaExceededError(message.errorMessage ?? '')) {
    return safeStreamError({ code: QUOTA_EXCEEDED_CODE, status }, signal)
  }
  return safeStreamError({ status }, signal)
}

/** Hash stable account identity instead of retaining a credential or binding state to a rotating token. */
export function accountScope(token) {
  let accountId
  try {
    const parts = token.split('.')
    if (parts.length !== 3) throw new Error('invalid credential')
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
    accountId = payload?.['https://api.openai.com/auth']?.chatgpt_account_id
  } catch {
    throw nativeError('AUTH')
  }
  if (typeof accountId !== 'string' || accountId.length === 0) throw nativeError('AUTH')
  return { accountId, hash: createHash('sha256').update(`dsh-native-codex-account-v1\0${accountId}`).digest('hex') }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function firstPartyFetch(config, endpoint, signal) {
  return async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : String(input))
    if (target.href !== endpoint) throw nativeError('INVALID_REQUEST')
    try {
      // Redirects can resend the complete encrypted input even when Fetch strips Authorization.
      return await (config.fetch ?? globalThis.fetch)(input, { ...init, redirect: 'error' })
    } catch (error) {
      const operation = replayContext.getStore()
      if (operation && operation.mode !== 'compact') {
        const failure = error instanceof LlmError ? safeStreamError(error, signal)
          : safeStreamError({ code: init?.signal?.aborted ? 'TIMEOUT' : 'TRANSPORT' }, signal)
        operation.error = failure
        throw failure
      }
      throw error
    }
  }
}

/** Validate JSON losslessly before persisting opaque wire items, including future item fields. */
export function validateItems(items, kind = 'MALFORMED_RESPONSE') {
  if (!Array.isArray(items) || items.length === 0) throw nativeError(kind)
  const pending = [...items]
  const visited = new WeakSet()
  for (const item of items) {
    if (!isRecord(item) || typeof item.type !== 'string') throw nativeError(kind)
  }
  while (pending.length) {
    const value = pending.pop()
    if (value === null || typeof value === 'string' || typeof value === 'boolean') continue
    if (typeof value === 'number' && Number.isFinite(value)) continue
    if (!Array.isArray(value) && (!isRecord(value) || Object.getPrototypeOf(value) !== Object.prototype)) throw nativeError(kind)
    if (visited.has(value)) throw nativeError(kind)
    visited.add(value)
    for (const member of Array.isArray(value) ? value : Object.values(value)) pending.push(member)
  }
  if (!items.some(item => item.type === 'compaction' && typeof item.encrypted_content === 'string' && item.encrypted_content.length > 0)) {
    throw nativeError(kind)
  }
  return items
}

async function readItems(ctx, meta, signal, maxStateBytes) {
  if (!Number.isSafeInteger(meta.stateRef.bytes) || meta.stateRef.bytes <= 0 || meta.stateRef.bytes > maxStateBytes) {
    throw nativeError('INVALID_STATE')
  }
  const attachments = ctx.get('attachments')
  if (!attachments) throw nativeError('INVALID_STATE')
  try {
    const chunks = []
    let bytes = 0
    const hash = createHash('sha256')
    for await (const chunk of attachments.readFileStream(meta.stateRef, signal)) {
      signal?.throwIfAborted()
      bytes += chunk.byteLength
      if (bytes > meta.stateRef.bytes) throw nativeError('INVALID_STATE')
      hash.update(chunk)
      chunks.push(chunk)
    }
    if (bytes !== meta.stateRef.bytes || `sha256:${hash.digest('hex')}` !== meta.stateRef.attachmentId) throw nativeError('INVALID_STATE')
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)))
    if (!isRecord(value) || value.version !== 1) throw nativeError('INVALID_STATE')
    return validateItems(value.items, 'INVALID_STATE')
  } catch (error) {
    if (signal?.aborted) throw nativeError('ABORTED')
    throw nativeError('INVALID_STATE')
  }
}

function markerOf(item) {
  if (!isRecord(item) || item.role !== 'user' || !Array.isArray(item.content) || item.content.length !== 1) return undefined
  const content = item.content[0]
  return content?.type === 'input_text' && typeof content.text === 'string' ? content.text : undefined
}

async function restoreInput(ctx, input, operation, model, token, signal, maxStateBytes) {
  if (!Array.isArray(input)) throw nativeError('INVALID_STATE')
  const replays = operation?.replays ?? new Map()
  const scope = accountScope(token)
  const remaining = new Set(replays.keys())
  const output = []
  for (const item of input) {
    const marker = markerOf(item)
    const meta = marker === undefined ? undefined : replays.get(marker)
    if (!meta) { output.push(item); continue }
    if (!remaining.has(marker) || !isCompatible(meta, NATIVE_PROVIDER, model.id)) throw nativeError('INVALID_STATE')
    if (meta.accountScope !== scope.hash) throw nativeError('INCOMPATIBLE_ACCOUNT')
    output.push(...await readItems(ctx, meta, signal, maxStateBytes))
    remaining.delete(marker)
  }
  if (remaining.size !== 0) throw nativeError('INVALID_STATE')
  return output
}

function usageOf(value) {
  if (value === undefined || value === null) return undefined
  if (!isRecord(value) || !['input_tokens', 'output_tokens'].every(key => Number.isSafeInteger(value[key]) && value[key] >= 0)) {
    throw nativeError('MALFORMED_RESPONSE')
  }
  const cached = value.input_tokens_details?.cached_tokens ?? 0
  if (!Number.isSafeInteger(cached) || cached < 0 || cached > value.input_tokens) throw nativeError('MALFORMED_RESPONSE')
  return { inputTokens: value.input_tokens - cached, outputTokens: value.output_tokens,
    ...(cached === 0 ? {} : { cacheReadTokens: cached }),
    ...(value.total_tokens === value.input_tokens + value.output_tokens ? { totalTokens: value.total_tokens } : {}) }
}

function messageOf(model, usage, errorMessage) {
  const input = usage?.inputTokens ?? 0
  const output = usage?.outputTokens ?? 0
  return {
    role: 'assistant', content: [], api: 'openai-codex-responses', provider: model.provider, model: model.id,
    usage: { input, output, cacheRead: usage?.cacheReadTokens ?? 0, cacheWrite: 0,
      totalTokens: usage?.totalTokens ?? input + output, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: errorMessage ? 'error' : 'stop', timestamp: Date.now(), ...(errorMessage ? { errorMessage } : {}),
  }
}

function withoutAssistantSignatures(context) {
  return { ...context, messages: context.messages.map((message) => {
    if (message.role !== 'assistant') return message
    const detached = { ...message, content: message.content.map((block) => {
      const content = { ...block }
      delete content.thinkingSignature
      delete content.textSignature
      delete content.thoughtSignature
      return content
    }) }
    delete detached.responseId
    return detached
  }) }
}

async function compact(ctx, config, model, context, options, operation, scope) {
  const compat = model.compat ?? {}
  const transcript = resolveTranscript(context, compat.supportsMidConvoSystemMessages)
  const initialSystem = getInitialSystemMessage(transcript.messages)
  // Compaction carries the leading text in instructions, not in input; preserve tool metadata.
  const inputTranscript = initialSystem ? {
    ...transcript, messages: [{ ...initialSystem, content: '', sections: undefined }, ...transcript.messages.slice(1)],
  } : transcript
  const input = convertResponsesMessages(model, inputTranscript, ALLOWED_TOOL_PROVIDERS, {
    supportsMidConvoSystemMessages: compat.supportsMidConvoSystemMessages ?? false,
    supportsAdditionalTools: compat.supportsAdditionalTools ?? false,
    supportsToolSearch: compat.supportsToolSearch ?? false,
    grammarToolInputProperties: createGrammarToolInputProperties(getDeclaredTools(transcript.messages), compat.supportsOpenAIGrammarTools ?? false),
    toolOptions: { strict: null, supportsStrictMode: compat.supportsStrictMode ?? true,
      supportsOpenAIGrammarTools: compat.supportsOpenAIGrammarTools ?? false },
  })
  const headers = new Headers({ originator: 'pi' })
  for (const [key, value] of Object.entries(model.headers ?? {})) headers.set(key, value)
  for (const [key, value] of Object.entries(options.headers ?? {})) {
    if (value === null) headers.delete(key)
    else headers.set(key, value)
  }
  headers.set('authorization', `Bearer ${options.apiKey}`)
  headers.set('chatgpt-account-id', scope.accountId)
  headers.set('openai-beta', 'responses=experimental')
  headers.set('accept', 'application/json')
  headers.delete('content-encoding')
  const sessionId = clampOpenAIPromptCacheKey(options.cacheRetention === 'none' ? undefined : options.sessionId)
  if (sessionId) { headers.set('session-id', sessionId); headers.set('x-client-request-id', sessionId) }
  const client = new OpenAI({ baseURL: ENDPOINT, apiKey: options.apiKey, organization: null, project: null, maxRetries: 0,
    timeout: options.timeoutMs ?? config.timeoutMs, defaultHeaders: Object.fromEntries(headers),
    fetch: firstPartyFetch(config, `${ENDPOINT}/responses/compact`), logLevel: 'off' })
  const body = { model: model.id, input: await restoreInput(ctx, input, operation, model, options.apiKey, options.signal, config.maxStateBytes),
    instructions: initialSystem ? getSystemMessageText(initialSystem) : '', parallel_tool_calls: true }
  const response = await client.responses.compact(body, { signal: options.signal })
  const items = validateItems(response.output)
  const usage = usageOf(response.usage)
  const data = Buffer.from(JSON.stringify({ version: 1, items }), 'utf8')
  const tokenCount = Math.max(8, data.byteLength)
  if (data.byteLength > config.maxStateBytes || !Number.isSafeInteger(tokenCount)) throw nativeError('MALFORMED_RESPONSE')
  const attachments = ctx.get('attachments')
  if (!attachments) throw nativeError('INVALID_STATE')
  options.signal?.throwIfAborted()
  const stateRef = await attachments.saveFile({ data, name: 'codex-native-checkpoint.json' })
  options.signal?.throwIfAborted()
  operation.result = { stateRef, accountScope: scope.hash, tokenCount, ...(usage ? { usage } : {}) }
  return messageOf(model, usage)
}

/** Create an owned wrapper provider; the stock provider and its model catalog are never mutated. */
export function createWrappedProvider(ctx, config) {
  const base = openaiCodexProvider()
  const models = base.getModels().map(model => ({ ...model, baseUrl: ENDPOINT }))
  const dispatch = (method, model, context, options = {}) => {
    const operation = replayContext.getStore()
    const events = new AssistantMessageEventStream()
    void (async () => {
      try {
        if (model.api !== 'openai-codex-responses' || model.baseUrl !== ENDPOINT || !models.some(known => known.id === model.id)) {
          throw nativeError('UNSUPPORTED')
        }
        const scope = accountScope(options.apiKey)
        if (operation) operation.accountScope = scope.hash
        // Native windows remain strict; only ordinary assistant replay may degrade across accounts.
        for (const meta of operation?.replays?.values() ?? []) {
          if (meta.accountScope !== scope.hash) throw nativeError('INCOMPATIBLE_ACCOUNT')
        }
        const staleAssistant = [...(operation?.assistantScopes ?? [])].some(hash => hash !== scope.hash)
        const requestContext = staleAssistant ? withoutAssistantSignatures(context) : context
        if (operation?.mode === 'compact') {
          const message = await compact(ctx, config, model, requestContext, options, operation, scope)
          events.push({ type: 'done', reason: 'stop', message })
        } else {
          const onPayload = async (payload, actualModel) => {
            try {
              const transformed = await options.onPayload?.(payload, actualModel) ?? payload
              if (!isRecord(transformed)) throw nativeError('INVALID_STATE')
              return { ...transformed, input: await restoreInput(ctx, transformed.input, operation, model,
                options.apiKey, options.signal, config.maxStateBytes) }
            } catch (error) {
              const failure = safeNativeError(error, options.signal)
              if (operation) operation.error = failure
              throw failure
            }
          }
          let responseStatus
          const source = base[method](model, requestContext, { ...options, onPayload,
            onResponse: async (response, actualModel) => {
              responseStatus = response.status
              await options.onResponse?.(response, actualModel)
            },
            fetch: firstPartyFetch(config, `${ENDPOINT}/responses`, options.signal) })
          for await (const event of source) {
            if (event.type === 'error') {
              const failure = operation?.error ?? streamEventFailure(event.error, responseStatus, model, options.signal)
              if (operation) operation.error = failure
              events.push({ ...event, error: { ...event.error, errorMessage: failure.message } })
            } else events.push(event)
          }
        }
      } catch (error) {
        const failure = operation?.mode === 'compact' ? safeNativeError(error, options.signal) : safeStreamError(error, options.signal)
        if (operation) operation.error = failure
        events.push({ type: 'error', reason: 'error', error: messageOf(model, undefined, failure.message) })
      } finally {
        events.end()
      }
    })()
    return events
  }
  return {
    id: base.id, name: base.name, baseUrl: ENDPOINT, auth: base.auth, getModels: () => models,
    stream: (model, context, options) => dispatch('stream', model, context, options),
    streamSimple: (model, context, options) => dispatch('streamSimple', model, context, options),
  }
}
