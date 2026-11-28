/** Native Codex summarization through the stock compaction transaction and public entry points. */
import z from '@deepseek-ai/schemastery'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { ENDPOINT, FORMAT, NATIVE_PROVIDER as PROVIDER, expandOriginals, findNativeFailure, makeSummary, policyContext } from './state.js'

function conversationTarget(input, agent) {
  return input?.requestHeader?.config ?? agent.session.requestHeader()?.config ?? agent.options
}

function selectedOriginals(input, session) {
  const rootSeq = session.surface.nodes[0]
  const rootEvent = rootSeq === undefined ? undefined : session.eventAt(rootSeq)
  const root = rootEvent === undefined ? null : session.deriveEventMessage(rootEvent)
  return expandOriginals(input.messages.filter(message => (
    root?.role !== 'system' || message.id !== root.id
  )))
}

function fallbackReason(error) {
  if (!(error instanceof LlmError)) return undefined
  if (error.failure.status !== undefined) {
    return error.code === 'NATIVE_COMPACTION_UNSUPPORTED' && error.failure.status === 405
      ? 'unsupported-operation' : undefined
  }
  if (error.code === 'NATIVE_COMPACTION_UNSUPPORTED_CONTENT') return 'unsupported-content'
  if (error.code === 'NATIVE_COMPACTION_UNSUPPORTED') return 'unsupported-route'
  return undefined
}

export default class NativeCompactionEngine extends BasicCompactionEngine {
  static inject = [...BasicCompactionEngine.inject, 'nativeCodex']

  static Config = z.intersect([
    BasicCompactionEngine.Config,
    z.object({ nativeFallback: z.union(['error', 'summary']).default('error') }),
  ])

  constructor(ctx, config = {}) {
    const { nativeFallback = 'error', ...stockConfig } = config
    if (nativeFallback !== 'error' && nativeFallback !== 'summary') {
      throw new TypeError('nativeFallback must be error or summary')
    }
    super(ctx, stockConfig)
    this.nativeFallback = nativeFallback
  }

  compactIfNeeded(agent, trigger, signal) {
    return policyContext.run({ ...policyContext.getStore(), allowNative: true }, () => (
      super.compactIfNeeded(agent, trigger, signal)
    ))
  }

  compactNow(agent, signal, sourceCommandId) {
    return policyContext.run({ ...policyContext.getStore(), allowNative: true }, () => (
      super.compactNow(agent, signal, sourceCommandId)
    ))
  }

  /** Explicitly produce a portable text checkpoint while preserving stock idle admission and durability. */
  compactPortable(agent, signal, sourceCommandId) {
    return policyContext.run({ portable: true, allowNative: false }, () => (
      super.compactNow(agent, signal, sourceCommandId)
    ))
  }

  async compactRegion(start, end, agent, signal) {
    const policy = policyContext.getStore()
    const target = conversationTarget(undefined, agent)
    if (target?.provider === PROVIDER && policy?.allowNative !== true && policy?.portable !== true) {
      if (this.nativeFallback === 'error') {
        throw new LlmError(
          'Native compaction cannot safely reduce an unclassified or model-switch request. '
          + 'Run /compact-portable on the old model or choose a larger context window.',
          'NATIVE_COMPACTION_INCOMPATIBLE_TARGET',
        )
      }
      return policyContext.run({ portable: true, allowNative: false, fallbackReason: 'incompatible-target' }, () => (
        super.compactRegion(start, end, agent, signal)
      ))
    }
    return super.compactRegion(start, end, agent, signal)
  }

  async summarize(input, agent, signal) {
    const policy = policyContext.getStore()
    const summarizeText = async (reason) => {
      let result
      try {
        result = await super.summarize(input, agent, signal)
      } catch (error) {
        signal?.throwIfAborted()
        const current = policyContext.getStore()
        const failure = findNativeFailure(error)
        if (current?.portable !== true || current.originals === true
          || !['NATIVE_COMPACTION_INVALID_STATE', 'NATIVE_COMPACTION_INCOMPATIBLE_ACCOUNT'].includes(failure?.code)) throw error
        const recovered = await policyContext.run({ ...current, originals: true }, () => (
          super.summarize(input, agent, signal)
        ))
        signal?.throwIfAborted()
        // Two stream calls cannot carry the stock marker for exactly one call.
        const { llmStreamCall: _singleCall, ...unmarked } = recovered
        result = unmarked
      }
      return reason === undefined ? result : {
        ...result,
        summary: [{ type: 'text', text: `[Summary fallback: ${reason}]` }, ...result.summary],
      }
    }
    if (policy?.portable === true) return summarizeText(policy.fallbackReason)
    const target = conversationTarget(input, agent)
    if (target?.provider !== PROVIDER) return super.summarize(input, agent, signal)
    const originals = selectedOriginals(input, agent.session)
    let result
    try {
      if (expandOriginals(input.messages).some(message => message.content.some(block => (
        block.type === 'image' && block.offloaded !== true
      )))) {
        throw new LlmError(
          'Native Codex compaction does not accept active images in the selected history; '
          + 'use /compact-portable or explicitly enable summary fallback.',
          'NATIVE_COMPACTION_UNSUPPORTED_CONTENT',
        )
      }
      result = await this.ctx.nativeCodex.compact({
        provider: PROVIDER,
        model: target.model,
        messages: input.messages,
        ...input.tools === undefined ? {} : { tools: input.tools },
        toolHistory: agent.session.toolHistory(),
        sessionId: agent.session.id,
        purpose: 'compaction',
        ...signal === undefined ? {} : { signal },
      })
      signal?.throwIfAborted()
    } catch (error) {
      signal?.throwIfAborted()
      const reason = fallbackReason(error)
      if (this.nativeFallback !== 'summary' || reason === undefined) throw error
      return policyContext.run({ ...policy, portable: true, allowNative: false }, () => summarizeText(reason))
    }
    return {
      summary: makeSummary({
        version: 1,
        format: FORMAT,
        provider: PROVIDER,
        model: target.model,
        endpoint: ENDPOINT,
        stateRef: result.stateRef,
        tokenCount: result.tokenCount,
        accountScope: result.accountScope,
        originals,
      }),
      provider: PROVIDER,
      model: target.model,
      ...result.usage === undefined ? {} : { usage: result.usage },
    }
  }
}
