/** A stock LlmAdapter route backed by an owned, canonical pi-ai provider wrapper. */
import { LlmAdapter, LlmError, projectToolUpdates, resolveImageAttachmentAccess, resolveRetryPolicy } from '@deepseek-ai/dsh-llm'
import { PiAiAdapter } from '@deepseek-ai/dsh-llm-pi-ai'
import { CANONICAL_PROVIDER, createAuth } from './auth.js'
import { createWrappedProvider, nativeError, safeNativeError, safeStreamError } from './sdk.js'
import { NATIVE_PROVIDER, projectRequest, replayContext } from './state.js'

function canonicalOptions(options, operation) {
  if (options.provider !== NATIVE_PROVIDER) throw nativeError('UNSUPPORTED')
  return { ...options, provider: CANONICAL_PROVIDER, messages: options.messages.map((message) => {
    if (message.role !== 'assistant') return message
    const { replayState, ...source } = message.source
    const scope = replayState?.response?.dshNativeCodexAccountScope
    const exact = source.provider === NATIVE_PROVIDER && source.model === options.model && typeof scope === 'string'
    if (exact) operation.assistantScopes.add(scope)
    return { ...message, source: exact
      ? { ...source, provider: CANONICAL_PROVIDER, ...(replayState === undefined ? {} : { replayState }) }
      : source }
  }) }
}

function publicModel(model) { return { ...model, provider: NATIVE_PROVIDER } }

/** Preserve handling-relevant stock admission facts without exposing its diagnostic text or causes. */
export function stockCompactFailure(reason, signal) {
  const failure = reason.failure ?? {}
  const code = failure.code
  const status = failure.status
  if (signal?.aborted || reason.kind === 'aborted' || code === 'ABORTED') return nativeError('ABORTED', status)
  if (code === 'IMAGE_OFFLOAD_REQUIRED' && Number.isSafeInteger(failure.offloadImages) && failure.offloadImages > 0) {
    return new LlmError('Native compact input exceeds the image budget; durable image offload is required before retrying.',
      'IMAGE_OFFLOAD_REQUIRED', { offloadImages: failure.offloadImages })
  }
  if (['AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL', 'NO_CREDENTIAL_STORE'].includes(code)
    || status === 401 || status === 403) return nativeError('AUTH', status)
  if (['TIMEOUT', 'LLM_STREAM_IDLE_TIMEOUT'].includes(code)) return nativeError('TIMEOUT', status)
  if (code === 'RATE_LIMIT' || status === 429) return nativeError('RATE_LIMIT', status)
  if (code === 'SERVER' || (Number.isInteger(status) && status >= 500)) return nativeError('SERVER', status)
  if (code === 'TRANSPORT') return nativeError('TRANSPORT', status)
  if (code === 'MALFORMED_RESPONSE') return nativeError('MALFORMED_RESPONSE', status)
  // Only the actual compact transport wrapper may declare HTTP 405 unsupported.
  if (code === 'INVALID_REQUEST' || (Number.isInteger(status) && status >= 400)) return nativeError('INVALID_REQUEST', status)
  return nativeError('FAILED', status)
}

function inheritedOperation() {
  const current = replayContext.getStore()
  return { ...current, replays: new Map(current?.replays ?? []), assistantScopes: new Set() }
}

/**
 * Construct the alias adapter without changing stock adapters, providers, or session formats.
 * @param {import('@deepseek-ai/cordis').Context} ctx Plugin context with stock credentials and attachment services.
 * @param {object} config Schema-resolved runtime configuration; endpoint and internal provider identity are fixed.
 * @returns {import('@deepseek-ai/dsh-llm').LlmAdapter & {compact(options: object): Promise<object>}} Owned adapter plus native compact capability.
 */
export function createNativeAdapter(ctx, config) {
  const piProvider = createWrappedProvider(ctx, config)
  const profile = {
    provider: CANONICAL_PROVIDER, displayName: 'Codex native', piProvider,
    streamIdleTimeoutMs: config.streamIdleTimeoutMs,
    timeoutMs: config.timeoutMs,
    maxRequestImageBytes: config.maxRequestImageBytes,
    maxRequestImages: config.maxRequestImages,
    imageOffloadCountQuantum: config.imageOffloadCountQuantum,
    requestImagePixelBudget: config.requestImagePixelBudget,
    requestImageMaxBytes: config.requestImageMaxBytes,
    cacheRetention: config.cacheRetention,
    transport: config.transport,
    headers: { ...config.headers },
    ...(config.reasoning === undefined ? {} : { reasoning: config.reasoning }),
    retryPolicy: resolveRetryPolicy(config.retryPolicy, 'native-codex.retryPolicy'),
    modelErrors: new Map(), configuredMaxTokens: new Map(),
  }
  const profiles = new Map([[CANONICAL_PROVIDER, profile]])
  const inner = new PiAiAdapter({
    profiles: () => profiles,
    auth: createAuth(ctx),
    resolveApiKey: async () => undefined,
    prepareHeaders: (request, headers) => ctx.waterfall('llm-pi-ai/request-headers',
      Object.freeze({ ...request, provider: NATIVE_PROVIDER }), headers, () => headers),
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (attachments, ref) => resolveImageAttachmentAccess(attachments,
      path => ctx.get('fs')?.processPathFromHostPath(path), ref),
  })
  const models = new Set(piProvider.getModels().map(model => model.id))

  class NativeAdapter extends LlmAdapter {
    supportsNative(provider, model) { return provider === NATIVE_PROVIDER && models.has(model) }

    providerInfo() { return { id: NATIVE_PROVIDER, name: 'Codex native' } }
    providerRetryPolicy(provider) {
      if (provider !== NATIVE_PROVIDER) throw nativeError('UNSUPPORTED')
      return inner.providerRetryPolicy(CANONICAL_PROVIDER)
    }
    imageRequestPricing(provider, model) {
      if (provider !== NATIVE_PROVIDER) throw nativeError('UNSUPPORTED')
      return inner.imageRequestPricing(CANONICAL_PROVIDER, model)
    }
    imageRequestTarget(provider, model, image) {
      if (provider !== NATIVE_PROVIDER) throw nativeError('UNSUPPORTED')
      return inner.imageRequestTarget(CANONICAL_PROVIDER, model, image)
    }
    async listModels(provider) {
      if (provider !== NATIVE_PROVIDER) throw nativeError('UNSUPPORTED')
      return (await inner.listModels(CANONICAL_PROVIDER)).map(publicModel)
    }
    async resolveModel(provider, model, signal) {
      if (provider !== NATIVE_PROVIDER) throw nativeError('UNSUPPORTED')
      return publicModel(await inner.resolveModel(CANONICAL_PROVIDER, model, signal))
    }
    async prepareCall(provider, model, signal) {
      if (provider !== NATIVE_PROVIDER) throw nativeError('UNSUPPORTED')
      const prepared = await inner.prepareCall(CANONICAL_PROVIDER, model, signal)
      return { model: publicModel(prepared.model), stream: options => this.runStream(options, prepared.stream, inheritedOperation()) }
    }
    stream(options) { return this.runStream(options, input => inner.stream(input), inheritedOperation()) }

    async *runStream(options, dispatch, operation) {
      const input = canonicalOptions(options, operation)
      let iterator
      try {
        iterator = replayContext.run(operation, () => dispatch(input)[Symbol.asyncIterator]())
        while (true) {
          const next = await replayContext.run(operation, () => iterator.next())
          if (next.done) return
          const chunk = next.value
          if (chunk.type === 'finish' && (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted')) {
            const failure = safeStreamError(operation.error ?? chunk.reason.failure, options.signal)
            yield { ...chunk, reason: { ...chunk.reason, failure: failure.failure } }
          } else if (chunk.type === 'finish' && chunk.replayState !== undefined && typeof operation.accountScope === 'string') {
            yield { ...chunk, replayState: { ...chunk.replayState,
              response: { ...chunk.replayState.response, dshNativeCodexAccountScope: operation.accountScope } } }
          } else yield chunk
        }
      } catch (error) {
        throw safeStreamError(error, options.signal)
      } finally {
        if (iterator?.return) {
          try { await replayContext.run(operation, () => iterator.return()) } catch (error) {
            // The owning stock adapter has already cancelled its provider; cleanup must not disclose its error body.
            void error
          }
        }
      }
    }

    async compact(options) {
      if (!this.supportsNative(options.provider, options.model)) throw nativeError('UNSUPPORTED')
      const projected = projectRequest(options)
      const operation = { ...inheritedOperation(), mode: 'compact' }
      for (const [marker, meta] of projected.replays) operation.replays.set(marker, meta)
      try {
        const info = await inner.resolveModel(CANONICAL_PROVIDER, options.model, options.signal)
        const messages = projected.options.messages.map(message => ({ ...message, content: message.content.map(block =>
          block.type === 'file' ? { type: 'text', text: ctx.get('llm').fileRequestText(block.attachment) } : block) }))
        const tools = projectToolUpdates(messages, projected.options.tools, info.toolUpdate, projected.options.toolHistory)
        const input = canonicalOptions({ ...projected.options, messages: tools.messages, tools: tools.tools }, operation)
        await replayContext.run(operation, async () => {
          for await (const chunk of inner.stream(input)) {
            if (operation.error) throw operation.error
            if (chunk.type === 'finish' && !operation.result) {
              throw stockCompactFailure(chunk.reason, options.signal)
            }
          }
        })
        if (operation.error) throw operation.error
        if (!operation.result) throw nativeError('FAILED')
        return operation.result
      } catch (error) {
        if (error instanceof LlmError && !error.code.startsWith('NATIVE_COMPACTION_')) {
          throw stockCompactFailure({ kind: 'error', failure: error.failure }, options.signal)
        }
        throw safeNativeError(error, options.signal)
      }
    }
  }
  return new NativeAdapter()
}
