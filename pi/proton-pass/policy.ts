import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { validCommands, validName, type Command, type Plan } from './commands.ts';
import { validTarget, type Identity, type Request, type Status } from './workflow.ts';

export class Refused extends Error {
  code: Status;
  constructor(code: Status) { super(code); this.code = code; }
}
export function check(ok: unknown, code: Status): asserts ok {
  if (!ok) throw new Refused(code);
}

type Pin = {
  hosts: string[]; alias: string; fingerprint: string; port: number; knownHosts: string;
  commands?: Command[];
  HostKeyAlgorithms?: string; KexAlgorithms?: string;
};
export type Config = { vault: string; pins: Map<string, Pin> };
const algorithms = ['HostKeyAlgorithms', 'KexAlgorithms'] as const;
const fields = new Set(['hosts', 'alias', 'port', 'fingerprint', 'knownHosts', 'commands', ...algorithms]);
const host = (s: unknown) => typeof s === 'string' && validTarget(`user@${s}`, 22);

export function configuration(path: string): Config {
  // No fallback on a missing or invalid file: that could silently discard a pin.
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      check(st.isFile() && st.uid === process.getuid!() && !(st.mode & 0o077) && st.size <= 65536, 'config');
      const data = JSON.parse(readFileSync(fd, 'utf8'));
      check(Object.keys(data).length === 2 && typeof data.vault === 'string' && data.vault.trim() &&
        data.vault.length <= 256 && !/\p{C}/u.test(data.vault) && Array.isArray(data.pins), 'config');
      const pins = new Map<string, Pin>();
      for (const rule of data.pins) {
        check(Object.keys(rule).every(key => fields.has(key)) && host(rule.alias) &&
          Number.isInteger(rule.port) && rule.port >= 1 && rule.port <= 65535 &&
          typeof rule.fingerprint === 'string' && /^SHA256:[A-Za-z0-9+/]{43}$/.test(rule.fingerprint) &&
          typeof rule.knownHosts === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(rule.knownHosts), 'config');
        check(!('commands' in rule) || validCommands(rule.commands), 'config');
        for (const key of algorithms) {
          if (key in rule) check(typeof rule[key] === 'string' && rule[key].split(',').every((s: string) =>
            /^[A-Za-z0-9][A-Za-z0-9_.@+-]*$/.test(s)), 'config');
        }
        check(Array.isArray(rule.hosts) && rule.hosts.length, 'config');
        for (const name of rule.hosts) {
          check(host(name) && !pins.has(name.toLowerCase()), 'config');
          pins.set(name.toLowerCase(), rule);
        }
      }
      return {vault: data.vault, pins};
    } finally { closeSync(fd); }
  } catch { throw new Refused('config'); }
}

export const reader = 'pi-proton-pass';
export const writer = 'pi-proton-pass-create';
export function verifyAgent(info: Record<string, unknown>, create: boolean) {
  check(info.id === 'N/A' && !('username' in info) && !('email' in info) &&
    info.personal_access_token_name === '[Agent] ' + (create ? writer : reader), 'identity');
}
export function verifyVault(shares: unknown, vault: string, create: boolean): string {
  check(Array.isArray(shares) && shares.length === 1 && shares[0]?.name === vault &&
    shares[0].share_role === (create ? 'Editor' : 'Viewer'), 'scope');
  const id = shares[0].id;
  check(typeof id === 'string' && id && !id.startsWith('-'), 'scope');
  return id;
}

export type PublicKey = Identity & { data: string };
export function publicKeys(output: string): PublicKey[] {
  const keys: PublicKey[] = [];
  for (const line of output.split('\n')) {
    const match = /^((?:ssh-|sk-|ecdsa-)[a-zA-Z0-9.@_-]+) +([A-Za-z0-9+/]+=*)(?: +(.*))?$/.exec(line);
    if (!match) continue;
    const [, kind, blob, comment = ''] = match;
    const bytes = Buffer.from(blob, 'base64');
    if (!bytes.length || bytes.toString('base64') !== blob) continue;
    const fp = 'SHA256:' + createHash('sha256').update(bytes).digest('base64').replace(/=+$/, '');
    const label = comment.replace(/[^A-Za-z0-9 ._@+:/-]/g, '_').slice(0,55).trim() || 'Unnamed key';
    keys.push({fp, label, kind, data: `${kind} ${blob}\n`});
  }
  check(keys.length > 0, 'keys');
  return keys;
}

export function pinFor(config: Config, target: string, port: number) {
  check(validTarget(target, port), 'target');
  const pin = config.pins.get(target.split('@')[1].toLowerCase());
  check(!pin || port === pin.port, 'target');
  return pin;
}

export function planCommand(config: Config, target: string, port: number, name: unknown): Plan {
  const pin = pinFor(config, target, port);
  const user = target.split('@')[0];
  const command = pin?.commands?.find(c => c.user === user && c.name === name);
  check(validName(name) && command, 'command');
  // Bind the entire pin, not just its client key: policy changes invalidate a pending review.
  const revision = createHash('sha256').update(JSON.stringify([config.vault, target, port, pin, name])).digest('hex');
  return {line: command.argv.join(' '), preview: command.preview === true, revision};
}

export function reviewedArgs(config: Config, req: Request, fp: string, file: string) {
  const {target = '', port = 22, command, revision} = req;
  const plan = planCommand(config, target, port, command);
  check(req.action === 'exec' && plan.revision === revision, 'command');
  return {argv: sshOptions(config, target, port, fp, file).concat('-n', '-T', target.split('@')[1], plan.line),
    preview: plan.preview};
}

export function sshArgs(config: Config, target: string, port: number, fp: string, file: string, terminal: boolean) {
  const hostname = target.split('@')[1];
  return sshOptions(config, target, port, fp, file).concat(terminal ? [hostname] : ['-T', hostname, 'true']);
}

function sshOptions(config: Config, target: string, port: number, fp: string, file: string) {
  const pin = pinFor(config, target, port);
  const [user] = target.split('@');
  const args = ['-F', '/dev/null', '-i', file, '-p', String(port), '-l', user,
    '-oBatchMode=yes', '-oIdentitiesOnly=yes', '-oStrictHostKeyChecking=yes',
    '-oPreferredAuthentications=publickey', '-oForwardAgent=no', '-oForwardX11=no',
    '-oClearAllForwardings=yes', '-oUpdateHostKeys=no', '-oConnectTimeout=10'];
  if (pin) {
    check(fp === pin.fingerprint, 'key');
    args.push('-oHostKeyAlias=' + pin.alias, '-oGlobalKnownHostsFile=none',
      '-oUserKnownHostsFile=~/.ssh/' + pin.knownHosts);
    for (const key of algorithms) if (pin[key]) args.push(`-o${key}=${pin[key]}`);
  }
  return args;
}
