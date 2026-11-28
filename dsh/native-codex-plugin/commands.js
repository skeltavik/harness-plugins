/** Human commands over the stock compaction lifecycle, with an explicit portable-summary action. */
import { CommandDefinitionId } from '@deepseek-ai/dsh-commands/brand'
import { ManualCompactionError } from '@deepseek-ai/dsh-compaction'
import { findNativeFailure, nativeMeta } from './state.js'

export const name = 'native-codex-commands'
export const inject = ['commands', 'compaction']

function expectedFailure(error) {
  switch (error.code) {
    case 'busy': return 'Compaction is unavailable because this process has an active compaction, or the agent is not idle.'
    case 'cancelled': return 'Compaction cancelled.'
    case 'changed': return 'The history selected for compaction changed before it could be replaced. The attempt is recorded in the session log.'
    case 'summary': return 'Compaction did not produce a usable checkpoint. The attempt is recorded in the session log.'
    case 'commit': return 'Compaction did not finish cleanly; some session history may have changed. Inspect the current session state before retrying.'
    case 'persistence': return 'Compaction finished, but the session could not be saved.'
    default: throw new TypeError(`Unknown manual compaction error code: ${String(error.code)}`)
  }
}

function methodLabel(summary) {
  if (nativeMeta(summary) !== undefined) return 'native'
  const fallback = summary.find(block => block.type === 'text' && block.text.startsWith('[Summary fallback: '))
  return fallback === undefined ? 'summary' : `summary fallback: ${fallback.text.slice(19, -1)}`
}

async function execute(ctx, invocation, portable) {
  const command = portable ? 'compact-portable' : 'compact'
  if (invocation.rawInput.trim().length > 0) return { kind: 'error', text: `Usage: /${command} (no arguments)` }
  try {
    const result = portable
      ? await ctx.compaction.compactPortable(invocation.agent, invocation.signal, invocation.commandId)
      : await ctx.compaction.compactNow(invocation.agent, invocation.signal, invocation.commandId)
    if (result === null) return { kind: 'success', text: 'No compactable history yet.' }
    return {
      kind: 'success',
      text: `Compacted ${result.shadowedSeqs.length} history items (~${result.shadowedTokenCount} tokens, ${methodLabel(result.summary)}).`,
      sourceEventSeq: result.summarySeq,
    }
  } catch (error) {
    if (invocation.signal.aborted) return { kind: 'error', text: 'Compaction cancelled.' }
    const native = findNativeFailure(error)
    if (native !== undefined) {
      const status = native.failure.status
      return { kind: 'error', text: `${native.message}${status === undefined ? '' : ` (HTTP ${status})`} [${native.code}]` }
    }
    if (error instanceof ManualCompactionError) return { kind: 'error', text: expectedFailure(error) }
    throw error
  }
}

/** Register only in a preset that omits the stock /compact plugin. */
export function apply(ctx) {
  const active = new Set()
  const handler = portable => invocation => {
    const operation = execute(ctx, invocation, portable)
    active.add(operation)
    const retire = () => { active.delete(operation) }
    operation.then(retire, retire)
    return operation
  }
  ctx.effect(function* () {
    yield async () => { await Promise.allSettled(active) }
    yield ctx.commands.register({
      definitionId: CommandDefinitionId('@local/dsh-native-codex/compact'),
      name: 'compact',
      description: 'Compact older history with the selected route',
      handler: handler(false),
    })
    yield ctx.commands.register({
      definitionId: CommandDefinitionId('@local/dsh-native-codex/compact-portable'),
      name: 'compact-portable',
      description: 'Create a portable text summary before switching routes',
      handler: handler(true),
    })
  }, 'native-codex command lifecycle')
}
