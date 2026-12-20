import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { fingerprint, object } from '../../../codex-compact/src/protocol.ts';

export class Diagnostics {
  rawBytes = 0;
  projectedBytes = 0;
  observed = 0;
  usage = 0;
  boundary = 'none';
  record(raw: unknown, transformed: unknown) {
    if (!object(raw)) return;
    const history = raw.input ?? raw.messages ?? raw.contents;
    if (!Array.isArray(history)) return;
    this.rawBytes = fingerprint(history, transformed ? Infinity : 64 * 1024 * 1024).bytes;
    this.projectedBytes =
      object(transformed) && Array.isArray(transformed.input)
        ? fingerprint(transformed.input).bytes
        : this.rawBytes;
  }
  view(ctx: ExtensionContext) {
    const usage = ctx.getContextUsage();
    return [
      'Pi projection estimate: ' +
        (usage?.tokens ?? 'unknown') +
        ' / ' +
        (ctx.model?.contextWindow ?? 'unknown'),
      'Durable output cap: ' +
        (ctx.model ? Math.min(8192, ctx.model.maxTokens) : 'unknown') +
        ' tokens, plus 4096 safety margin',
      'Last nonzero provider usage: ' +
        (this.observed ? this.usage + ' at ' + new Date(this.observed).toISOString() : 'unknown'),
      'Last observed input bytes: ' +
        this.rawBytes +
        ' → ' +
        this.projectedBytes +
        ' (before transport encoding)',
      'Last boundary this session: ' + this.boundary,
    ].join('\n');
  }
}
