import type { Duplex } from 'node:stream';
import { Socket } from 'node:net';
import { Refused } from './policy.ts';
import type { SaveAction } from './workflow.ts';

export type Dialog = { kind:'api_item_type'; vault:string; title:string; profile:string } |
  { kind:'api_profile'; options:string[] } |
  { kind: 'approve'; message: string } |
  { kind: 'viewer' | 'editor' | SaveAction; vault: string };
export type Ask = (request: Dialog) => Promise<string[]>;
export type Display = (request: Dialog, signal: AbortSignal) => Promise<Buffer | undefined>;

// FD 3 is a private socket pair inherited only by the Node bridge. The normal
// request/reply streams and the SSH event bus never carry private form input.
// One request at a time: JSON + LF toward Pi, status byte + US-separated fields
// + NUL toward the bridge. Neither delimiter is accepted as form input.
const accepted = 1, cancelled = 2, expired = 3, unavailable = 4;
const limit = 65536;
export function serveDialogs(pipe: Duplex, show: Display, signal: AbortSignal) {
  let request = '';
  let busy = false;
  const abort = new AbortController();
  const stop = () => { abort.abort(); pipe.destroy(); };
  signal.addEventListener('abort', stop, {once:true});
  pipe.once('close', () => { abort.abort(); signal.removeEventListener('abort', stop); });
  pipe.on('error', stop);
  pipe.setEncoding('utf8');
  pipe.on('data', async (chunk: string) => {
    if (busy || (request += chunk).length > 16384) return stop();
    if (!request.endsWith('\n')) return;
    busy = true;
    let fields: Buffer | undefined;
    let status = unavailable;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new AbortController();
    try {
      const dialog: Dialog = JSON.parse(request);
      request = '';
      timer = setTimeout(() => timeout.abort(), dialog.kind === 'approve' || dialog.kind === 'api_item_type' ? 90000 : 180000);
      fields = await show(dialog, AbortSignal.any([abort.signal, timeout.signal]));
      status = timeout.signal.aborted ? expired : !fields ? cancelled :
        fields.length <= limit && !fields.includes(0) ? accepted : unavailable;
    } catch { /* No errors or field data in diagnostics. */ }
    finally { clearTimeout(timer); }
    busy = false;
    try {
      if (abort.signal.aborted || !pipe.writable) return;
      const frame = Buffer.alloc(2 + (status === accepted ? fields!.length : 0));
      frame[0] = status;
      if (status === accepted) fields!.copy(frame, 1);
      pipe.write(frame, () => frame.fill(0));
    } catch { stop(); } finally { fields?.fill(0); }
  });
  if (signal.aborted) stop();
}

// No Pi SDK imports here: this code must run in a plain Node subprocess.
export function privateDialogs(signal: AbortSignal, open = (): Duplex => new Socket({fd:3,readable:true,writable:true})) {
  let pipe: Duplex | undefined;
  let busy = false;
  const close = () => pipe?.destroy();
  signal.addEventListener('abort', close, {once:true});
  const ask: Ask = async request => {
    if (signal.aborted || busy) throw new Refused('cancelled');
    busy = true;
    const bytes = Buffer.alloc(limit + 2);
    let used = 0;
    try {
      const stream = pipe ??= open();
      if (!stream.writable || stream.destroyed) throw new Refused('dialog');
      await new Promise<void>((resolve, reject) => {
        const finish = (ok: boolean) => {
          stream.off('data', data);
          stream.off('close', fail);
          stream.off('error', fail);
          stream.off('end', fail);
          if (ok) resolve(); else reject(new Refused('dialog'));
        };
        const fail = () => finish(false);
        const data = (chunk: Buffer) => {
          const end = chunk.indexOf(0);
          if (used + chunk.length > bytes.length || (end >= 0 && end !== chunk.length - 1)) {
            chunk.fill(0); fail(); close(); return;
          }
          used += chunk.copy(bytes, used);
          chunk.fill(0);
          if (end >= 0) finish(true);
        };
        stream.on('data',data).once('error',fail).once('end',fail).once('close',fail);
        stream.write(JSON.stringify(request) + '\n');
      });
      if (signal.aborted || bytes[0] === cancelled) throw new Refused('cancelled');
      if (bytes[0] === expired) throw new Refused('dialogTimeout');
      if (bytes[0] !== accepted || used < 2) throw new Refused('dialog');
      return bytes.toString('utf8', 1, used - 1).split('\x1f');
    } finally { bytes.fill(0); busy = false; }
  };
  return {ask, close};
}
