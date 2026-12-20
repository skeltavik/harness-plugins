import { appendFileSync, mkdirSync, existsSync, lstatSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { fingerprint, object } from '../../../codex-compact/src/protocol.ts';

// Only the lifecycle observer supplies event names. No payloads or exception text.
export function activity(profile: string, limit = 256 * 1024) {
  const dir = join(profile, 'rook');
  const log = join(dir, 'activity.jsonl');
  return (name: string) => {
    if (
      !/^(session_(start|before_compact|compact|compact_failed)|before_agent_start|agent_(start|end|before_settle|settled)|turn_(start|end)|context_with_system|before_provider_request)$/.test(
        name,
      )
    )
      return;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (existsSync(log)) {
        const stat = lstatSync(log);
        if (!stat.isFile() || stat.nlink !== 1) return;
        if (stat.size >= limit) renameSync(log, log + '.1');
      }
      appendFileSync(log, JSON.stringify({ version: 1, time: Date.now(), event: name }) + '\n', {
        mode: 0o600,
      });
    } catch {
      /* Logging cannot influence scheduling or recovery. */
    }
  };
}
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
