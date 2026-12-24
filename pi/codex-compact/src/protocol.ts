import { createHash } from 'node:crypto';

export type Item = Record<string, unknown>;
export const object = (x: unknown): x is Item => !!x && typeof x === 'object' && !Array.isArray(x);
export const items = (x: unknown): x is Item[] => Array.isArray(x) && x.every(object);
// Same v1 digest as JSON.stringify(array), without allocating a transcript-sized string.
// Only JSON data is accepted. Bound each item independently before serialization.
function measure(input: readonly unknown[], limit: number, hash?: ReturnType<typeof createHash>) {
  hash?.update('[');
  let bytes = 2;
  for (let i = 0; i < input.length; i++) {
    let remaining = 32 * 1024 * 1024;
    const inspect = (v: unknown, depth: number) => {
      if (depth > 64 || --remaining < 0) throw Error('Oversized provider item');
      if (typeof v === 'string') remaining -= v.length;
      else if (v && typeof v === 'object') {
        for (const [k, child] of Object.entries(v)) {
          remaining -= k.length;
          inspect(child, depth + 1);
        }
      }
      if (remaining < 0) throw Error('Oversized provider item');
    };
    inspect(input[i], 0);
    const json = JSON.stringify(input[i]) ?? 'null';
    if (i) { hash?.update(','); bytes++; }
    bytes += Buffer.byteLength(json);
    if (bytes > limit) throw Error('Projected history exceeds byte budget');
    hash?.update(json);
  }
  hash?.update(']');
  return bytes;
}

export function fingerprint(input: readonly unknown[], limit = Infinity) {
  const hash = createHash('sha256');
  const bytes = measure(input, limit, hash);
  return { bytes, hash: hash.digest('hex') };
}

// Budget-only callers need the same serialization and structural checks,
// but not a SHA-256 digest. Checkpoint creation and replay still hash.
export function validateInputBudget(input: readonly unknown[], limit: number): void {
  measure(input, limit);
}
const digest = (items: readonly unknown[]) => fingerprint(items).hash;
const validCheckpoint = (x: unknown): x is Item => object(x) && x.type === 'compaction' &&
  typeof x.encrypted_content === 'string' && x.encrypted_content.trim().length > 0 && x.encrypted_content.length <= 8_388_608;

// A checkpoint covers a prefix of Pi's *unmodified* wire input. The ordinary
// transcript stays intact for branches, provider changes and recovery.
export type Saved = {
  scope?: string;
  model: string;
  mode: 'inline' | 'v2';
  count: number;
  hash: string;
  covered: string[];
  checkpoint: Item;
  update?: Item;
};

// Pi serializes visible assistant output again on the next request, but not
// compaction items. Match only output already absorbed by the last checkpoint.
function anchor(x: Item): string | undefined {
  if (typeof x.id !== 'string' || !x.id) return;
  if (x.type === 'reasoning') return digest([x.type, x.id]);
  if (x.type === 'message' && x.role === 'assistant' && items(x.content) && x.content.every(c => c.type === 'output_text')) {
    return digest([x.type, x.id, x.content.map(c => c.text).join('')]);
  }
}

export function replay(saved: Saved, input: Item[]): Item[] | undefined {
  const { count, checkpoint, covered, update } = saved;
  if (!Number.isSafeInteger(count) || count < 1 || count > input.length || !validCheckpoint(checkpoint) ||
      !Array.isArray(covered) || covered.length > input.length - count ||
      (update !== undefined && (!object(update) || update.type !== 'configuration_update'))) return;
  if (digest(input.slice(0, count)) !== saved.hash) return;
  for (let i = 0; i < covered.length; i++) {
    if (typeof covered[i] !== 'string' || anchor(input[count + i]) !== covered[i]) return;
  }
  // Reassert the leading system/developer instructions. Inline checkpoints
  // already retain additional_tools; V2 also gets the initial tool declarations.
  let end = 0;
  while (end < count && ['developer', 'system'].includes(String(input[end].role))) end++;
  const header = input.slice(0, end).filter(x => saved.mode === 'v2' || x.type !== 'additional_tools');
  return [...header, checkpoint, ...(update ? [update] : []), ...input.slice(count + covered.length)];
}

export class Capture {
  private output: Item[] = [];
  private completed = false;
  private invalid = false;
  private response?: string;

  observe(data: unknown) {
    if (!object(data)) return;
    if (data.type === 'response.created') {
      // A retry or a WebSocket -> SSE fallback starts a new stream.
      this.output = [];
      this.completed = this.invalid = false;
      this.response = object(data.response) && typeof data.response.id === 'string' ? data.response.id : undefined;
    } else if (data.type === 'response.output_item.done') {
      if (!object(data.item) || this.completed) this.invalid = true;
      else this.output.push(data.item);
    } else if (data.type === 'response.done' || data.type === 'response.completed') {
      const r = data.response;
      if (!object(r) || (r.status && r.status !== 'completed') || r.error ||
          (this.response && r.id !== this.response)) this.invalid = true;
      else {
        // Codex can omit checkpoints from terminal output. Prefer ordered done
        // events, except when the terminal array is the sole checkpoint source.
        if (!this.output.some(i => i.type === 'compaction') && items(r.output)) this.output = r.output;
        this.completed = true;
      }
    } else if (['response.failed', 'response.incomplete', 'error'].includes(String(data.type))) this.invalid = true;
  }

  remoteCheckpoint(): Item | undefined {
    if (this.completed && !this.invalid && this.output.length === 1 && validCheckpoint(this.output[0])) {
      return this.output[0];
    }
  }

  save(model: string, input: Item[], mode: Saved['mode']): Saved | undefined {
    if (!this.completed || this.invalid || !input.length || (mode === 'v2' && !this.remoteCheckpoint())) return;
    const last = this.output.findLastIndex(i => i.type === 'compaction');
    const checkpoint = this.output[last];
    if (!validCheckpoint(checkpoint)) return;
    const covered: string[] = [];
    for (const x of this.output.slice(0, last)) {
      if (x.type === 'compaction' || x.type === 'configuration_update') continue;
      const id = anchor(x);
      if (!id) return; // Never detach pending tool outputs from their calls.
      covered.push(id);
    }
    const suffix = this.output.slice(last + 1);
    const update = suffix[0]?.type === 'configuration_update' ? suffix.shift() : undefined;
    // Pi itself replays these blocks, including the tool call/result pairs.
    if (suffix.some(i => !['reasoning', 'message', 'function_call', 'custom_tool_call'].includes(String(i.type)))) return;
    return { model, mode, count: input.length, hash: digest(input), covered, checkpoint, update };
  }
}
