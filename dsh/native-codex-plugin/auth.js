/** Adapt the existing stock Codex credential record to pi-ai's public authentication interface. */
import { recordKeyFor } from '@deepseek-ai/dsh-llm-pi-ai'
import { LlmError } from '@deepseek-ai/dsh-llm'
import { replayContext } from './state.js'

export const CANONICAL_PROVIDER = 'openai-codex'

function store(ctx) {
  const credentials = ctx.get('credentials')
  if (!credentials) {
    throw new LlmError('Native Codex requires the existing credentials service; sign in to OpenAI Codex first.', 'NATIVE_COMPACTION_AUTH')
  }
  return credentials
}

function authFailure() {
  const failure = new LlmError('Native Codex authentication failed; sign in to OpenAI Codex and retry.', 'NATIVE_COMPACTION_AUTH')
  const operation = replayContext.getStore()
  if (operation) operation.error = failure
  return failure
}

function fromRecord(record) {
  if (record === undefined) return undefined
  if (record.kind === 'grant') return record.payload
  return { type: 'api_key', ...(record.key === undefined ? {} : { key: record.key }),
    ...(record.env === undefined ? {} : { env: { ...record.env } }) }
}

function toRecord(credential) {
  if (credential.type === 'api_key') {
    return { kind: 'api-key', ...(credential.key === undefined ? {} : { key: credential.key }),
      ...(credential.env === undefined ? {} : { env: { ...credential.env } }) }
  }
  // OAuth providers may include undefined optional members; persistence receives their exact JSON representation.
  return { kind: 'grant', payload: JSON.parse(JSON.stringify(credential)) }
}

/**
 * Build instance-local auth without importing stock internals or reading ambient credential files.
 * OAuth refresh remains owned by pi-ai under the credential service's cross-process record lock.
 * @param {import('@deepseek-ai/cordis').Context} ctx Plugin context with the existing credentials service.
 * @returns {import('@deepseek-ai/dsh-llm-pi-ai').PiAiAdapterOptions['auth']} Auth injected into the stock adapter.
 */
export function createAuth(ctx) {
  return {
    credentials: {
      async read(provider) {
        if (provider !== CANONICAL_PROVIDER) return undefined
        try {
          const credential = fromRecord(await store(ctx).readRecord(recordKeyFor(CANONICAL_PROVIDER)))
          if (credential === undefined) { authFailure(); return undefined }
          if (credential.type !== 'oauth' || typeof credential.access !== 'string' || typeof credential.refresh !== 'string'
            || !Number.isFinite(credential.expires)) throw authFailure()
          return credential
        } catch {
          throw authFailure()
        }
      },
      async list() {
        const info = await store(ctx).describeRecord(recordKeyFor(CANONICAL_PROVIDER))
        return info.configured ? [{ providerId: CANONICAL_PROVIDER, type: info.kind === 'grant' ? 'oauth' : 'api_key' }] : []
      },
      async modify(provider, mutate) {
        if (provider !== CANONICAL_PROVIDER) throw new LlmError('This plugin only owns the canonical Codex credential route.', 'NATIVE_COMPACTION_AUTH')
        try {
          const next = await store(ctx).modifyRecord(recordKeyFor(CANONICAL_PROVIDER), async (record) => {
            const credential = await mutate(fromRecord(record))
            return credential === undefined ? undefined : toRecord(credential)
          })
          return fromRecord(next)
        } catch {
          throw authFailure()
        }
      },
      async delete(provider) {
        if (provider === CANONICAL_PROVIDER) await store(ctx).deleteRecord(recordKeyFor(CANONICAL_PROVIDER))
      },
    },
    authContext: {
      async env() { return undefined },
      async fileExists() { return false },
    },
  }
}
