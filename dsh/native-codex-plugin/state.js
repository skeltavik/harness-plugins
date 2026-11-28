import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { LlmError } from '@deepseek-ai/dsh-llm';

export const NATIVE_PROVIDER = 'codex-native';
export const META = 'dshNativeCodex';
export const FORMAT = 'codex-responses-compact/v1';
export const ENDPOINT = 'https://chatgpt.com/backend-api/codex';
export const replayContext = new AsyncLocalStorage();
export const policyContext = new AsyncLocalStorage();
export const withReplay = (context, fn) => replayContext.run(context, fn);

/** Walk error objects, not the stock errorChain() diagnostic string. */
export function findNativeFailure(error) {
  const pending = [error];
  const seen = new Set();
  while (pending.length > 0 && seen.size < 32) {
    const item = pending.shift();
    if (!(item instanceof Error) || seen.has(item)) continue;
    seen.add(item);
    if (item instanceof LlmError && item.code.startsWith('NATIVE_COMPACTION_')) return item;
    if (item.cause !== undefined) pending.push(item.cause);
    if (item instanceof AggregateError) pending.push(...item.errors.slice(0, 32));
  }
  return undefined;
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const invalid = () => new LlmError('Native Codex checkpoint metadata is invalid or from an unsupported version; original session events are preserved.', 'NATIVE_COMPACTION_METADATA');

/** Read only namespaced data; never search user text for native instructions. */
export function nativeMeta(messageOrBlocks) {
  const blocks = Array.isArray(messageOrBlocks) ? messageOrBlocks : messageOrBlocks?.content;
  if (!Array.isArray(blocks)) return undefined;
  if (!Array.isArray(messageOrBlocks)
    && (messageOrBlocks.role !== 'user' || messageOrBlocks.source?.kind !== 'compact-checkpoint')) return undefined;
  const found = blocks.filter(block => record(block) && Object.hasOwn(block, META));
  if (found.length === 0) return undefined;
  if (found.length !== 1 || found[0].type !== 'text') throw invalid();
  const meta = found[0][META];
  if (!record(meta) || meta.version !== 1 || meta.format !== FORMAT || meta.provider !== NATIVE_PROVIDER
    || meta.endpoint !== ENDPOINT || typeof meta.model !== 'string' || meta.model.length === 0
    || typeof meta.accountScope !== 'string' || meta.accountScope.length === 0 || !positive(meta.tokenCount)
    || (meta.invalidated !== undefined && meta.invalidated !== true)
    || !record(meta.stateRef) || typeof meta.stateRef.attachmentId !== 'string'
    || !meta.stateRef.attachmentId.startsWith('sha256:') || !positive(meta.stateRef.bytes)
    || typeof meta.stateRef.name !== 'string'
    || !Array.isArray(meta.originals) || meta.originals.length === 0) throw invalid();
  const pending = new Set();
  for (const original of meta.originals) {
    if (!record(original) || !['system', 'developer', 'user', 'assistant', 'tool'].includes(original.role)
      || typeof original.id !== 'string' || !record(original.source) || !Array.isArray(original.content)) throw invalid();
    for (const block of original.content) {
      if (!record(block) || typeof block.type !== 'string') throw invalid();
      // V1 never creates checkpoints hiding retained images from stock offload.
      if (block.type === 'image' && block.offloaded !== true) throw invalid();
      if (original.role === 'assistant' && block.type === 'tool-call') {
        if (typeof block.id !== 'string' || pending.has(block.id)) throw invalid();
        pending.add(block.id);
      }
    }
    if (original.role === 'tool') {
      if (!pending.delete(original.toolCallId)) throw invalid();
    }
  }
  if (pending.size !== 0) throw invalid();
  return meta;
}

export function isCompatible(meta, provider, model) {
  return meta !== undefined && meta.invalidated !== true && meta.version === 1 && meta.format === FORMAT
    && meta.endpoint === ENDPOINT && meta.provider === provider && meta.model === model;
}

/** Backups are structured originals, never another portable checkpoint or native payload. */
export function expandOriginals(messages, depth = 0) {
  if (depth > 32) throw invalid();
  return messages.flatMap(message => {
    const meta = nativeMeta(message);
    return meta === undefined ? [message] : expandOriginals(meta.originals, depth + 1);
  });
}

/** A disabled plugin must not turn provider-private replay data into ordinary prompt text. */
function portableMessage(message) {
  const content = message.content.map(block => {
    switch (block.type) {
      case 'text': case 'reasoning': return { type: block.type, text: block.text };
      case 'image': return { type: 'image', attachment: block.attachment, ...block.offloaded === true ? { offloaded: true } : {} };
      case 'file': return { type: 'file', attachment: block.attachment };
      case 'tool-call': return { type: 'tool-call', id: block.id, name: block.name, arguments: block.arguments };
      case 'tool-addition': return { type: 'tool-addition', toolName: block.toolName };
      case 'tool-removal': return { type: 'tool-removal', toolName: block.toolName };
      default: throw invalid();
    }
  });
  return {
    id: message.id, role: message.role, content,
    ...message.role === 'tool' ? { toolCallId: message.toolCallId, ...message.isError === undefined ? {} : { isError: message.isError } } : {},
  };
}

/** The visible fallback is complete model-visible history, not an invented text summary. */
export function makeSummary(meta) {
  const originals = expandOriginals(meta.originals);
  const canonical = { ...meta, originals };
  const blocks = [
    { type: 'text', text: '[Native Codex compaction]', [META]: canonical },
    { type: 'text', text: 'Lossless portable transcript of the compacted history (native plugin restores the structured roles):\n'
      + JSON.stringify(originals.map(portableMessage)) },
  ];
  nativeMeta(blocks);
  return blocks;
}

function withoutPrivateReplay(message) {
  if (message.role !== 'assistant' || message.source?.replayState === undefined) return message;
  const { replayState: _private, ...source } = message.source;
  return { ...message, source };
}

/** Detached adapter representation; final wire items come exclusively from the immutable referenced object. */
export function projectRequest(options) {
  const replays = new Map();
  const forceOriginals = policyContext.getStore()?.originals === true;
  let changed = false;
  const messages = options.messages.flatMap(message => {
    const meta = nativeMeta(message);
    if (meta === undefined) {
      const projected = forceOriginals ? withoutPrivateReplay(message) : message;
      if (projected !== message) changed = true;
      return [projected];
    }
    changed = true;
    if (forceOriginals) return expandOriginals(meta.originals).map(withoutPrivateReplay);
    if (!isCompatible(meta, options.provider, options.model)) return expandOriginals(meta.originals);
    const marker = `__DSH_NATIVE_CODEX_${randomUUID()}__`;
    replays.set(marker, meta);
    return [{ ...message, content: [{ type: 'text', text: marker }] }];
  });
  return { options: changed ? { ...options, messages } : options, replays };
}
