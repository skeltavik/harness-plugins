// Adapted from pi-ssh 0.4.0 (MIT, see LICENSE). A channel is never a new login.
import { spawn } from 'node:child_process';
import { dirname } from 'node:path';
import type { BashOperations, EditOperations, ReadOperations, WriteOperations } from '@earendil-works/pi-coding-agent';

export type Connection = {
  profile: string; signal: AbortSignal;
  console?: (job:unknown, cancel:AbortSignal) => Promise<{ok:boolean;message:string}>;
};
const maxBytes = 32 * 1024 * 1024;

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

export function channelArgs(profile: string, command: string) {
  if (!/^\/[A-Za-z0-9_./-]+\/pi-ssh-[a-zA-Z0-9]+\/config$/.test(profile) || profile.split('/').includes('..')) {
    throw new Error('Invalid SSH profile');
  }
  // Even if the socket disappears between calls, never try a direct login.
  return ['-F', profile, '-T', '-o', 'ControlMaster=no', '-o', 'BatchMode=yes',
    '-o', 'IdentityAgent=none', '-o', 'ForwardAgent=no', '-o', 'ProxyCommand=/usr/bin/false', '--', 'session', command];
}

type Options = { input?: string; timeout?: number; onData?: (data: Buffer) => void };
export function channel({profile, signal}: Connection, command: string, options: Options = {}) {
  const {input, timeout = 300, onData} = options;
  return new Promise<{exitCode: number | null; output: Buffer}>((resolve, reject) => {
    if (signal.aborted) return reject(new Error('aborted'));
    if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 2147483) return reject(new Error('Invalid timeout'));
    const child = spawn('/usr/bin/ssh', channelArgs(profile, command), {
      env: {PATH:'/usr/bin:/bin', LANG:'C.UTF-8'}, stdio: 'pipe',
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let stderr = '';
    let failure: Error | undefined;
    const fail = (error: Error) => {
      failure ??= error;
      child.kill('SIGKILL');
    };
    const cancel = () => fail(new Error('aborted'));
    const timer = setTimeout(() => fail(new Error(`timeout:${timeout}`)), timeout * 1000);
    signal.addEventListener('abort', cancel, {once:true});
    child.once('error', error => { failure ??= error; });
    child.stdin.on('error', error => { failure ??= error; });
    child.stdout.on('data', (data: Buffer) => {
      if (failure) return;
      if (onData) return onData(data);
      size += data.length;
      if (size > maxBytes + 1) return fail(new Error('Remote file exceeds 32 MiB'));
      chunks.push(data);
    });
    child.stderr.on('data', (data: Buffer) => {
      if (onData) onData(data);
      else if (stderr.length < 4096) stderr += data.toString('utf8', 0, 4096 - stderr.length);
    });
    child.once('close', exitCode => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (failure) return reject(failure);
      if (!onData && exitCode !== 0) return reject(new Error(stderr.trim() || `Remote operation failed (${exitCode})`));
      resolve({exitCode, output:Buffer.concat(chunks)});
    });
    child.stdin.end(input);
  });
}

export function createRemoteBashOps(connection: Connection): BashOperations {
  return { exec: (command, _cwd, {onData, timeout}) => channel(connection, command, {onData, timeout}) };
}

export function remoteFileOps(connection: Connection, path: string, run = channel) {
  if (!path.startsWith('/') || path.includes('\0')) throw new Error('Use an absolute remote path');
  const file = shellQuote(path);
  // Bind all steps of an edit to the original connection and exact remote filename.
  const exec = async (script: string, input?: string) => {
    const {output} = await run(connection, `exec sh -c ${shellQuote(script)}`, {input});
    return output;
  };
  const read: ReadOperations = {
    access: async () => { await exec(`test -r ${file}`); },
    readFile: async () => {
      // Reject shell startup messages rather than writing them back during edits.
      const bytes = await exec(`printf '\\000' && cat ${file}`);
      if (bytes[0] !== 0) throw new Error('Unexpected SSH shell output');
      return bytes.subarray(1);
    },
    detectImageMimeType: async () => {
      const type = (await exec(`file -b --mime-type ${file} 2>/dev/null || :`)).toString().trim();
      return ['image/jpeg','image/png','image/gif','image/webp'].includes(type) ? type : null;
    },
  };
  const write: WriteOperations = {
    mkdir: async () => { await exec(`mkdir -p ${shellQuote(dirname(path))}`); },
    writeFile: async (_path, content) => {
      // Don't truncate the destination on an interrupted stdin upload. Keep existing modes and symlinks.
      await exec(`set -e
        tmp=$(mktemp) || exit 1
        trap 'rm -f "$tmp"' EXIT
        cat > "$tmp"
        test "$(wc -c < "$tmp")" -eq ${Buffer.byteLength(content)}
        cat "$tmp" > ${file}`, content);
    },
  };
  const edit: EditOperations = {
    readFile: read.readFile,
    writeFile: write.writeFile,
    access: async () => { await exec(`test -r ${file} && test -w ${file}`); },
  };
  return {read, write, edit};
}
