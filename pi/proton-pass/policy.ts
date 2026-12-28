import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { validTarget, type Identity, type Status } from './workflow.ts';

export class Refused extends Error {
  code: Status;
  constructor(code: Status) { super(code); this.code = code; }
}
export function check(ok: unknown, code: Status): asserts ok {
  if (!ok) throw new Refused(code);
}

type Pin = {
  hosts: string[]; alias: string; fingerprint: string; port: number; knownHosts: string;
  HostKeyAlgorithms?: string; KexAlgorithms?: string;
};
export type ApiBinding = {name:string; title:string; service:'unifi-cloud'|'unifi-console'|'github'; url:string};
export type Config = { vault: string; pins: Map<string, Pin>; apiKeys:Map<string, ApiBinding> };

// Owner-only allowlist. No API values, custom paths, headers or methods in the file.
function apiBindings(rows: unknown = []) {
  check(Array.isArray(rows) && rows.length <= 32, 'config');
  const bindings = new Map<string, ApiBinding>();
  const titles = new Set<string>();
  for (const row of rows) {
    const {name, title, service, origin} = row;
    check(typeof name === 'string' && /^[a-z][a-z0-9_-]{0,47}$/.test(name) && !bindings.has(name) &&
      typeof title === 'string' && /^[A-Za-z0-9][A-Za-z0-9 ._@:-]{0,126}$/.test(title) &&
      title.trim() === title && !titles.has(title.toLowerCase()), 'config');
    const local = service === 'unifi-console';
    check(Object.keys(row).every(k => ['name','title','service'].includes(k) || (local && k === 'origin')), 'config');
    let url: string;
    if (local) {
      // A canonical, explicitly trusted HTTPS origin only. Never infer it from a vault URL.
      check(typeof origin === 'string' && origin.length <= 270 && /^https:\/\/[a-z0-9.-]+(:[0-9]+)?$/.test(origin) &&
        URL.parse(origin)?.origin === origin && !origin.endsWith(':0'), 'config');
      url = origin + '/proxy/network/integration/v1/sites?limit=1';
    } else if (service === 'unifi-cloud') url = 'https://api.ui.com/v1/sites?pageSize=1';
    else if (service === 'github') url = 'https://api.github.com/user';
    else throw new Refused('config');
    bindings.set(name, {name,title,service,url});
    titles.add(title.toLowerCase());
  }
  return bindings;
}
const algorithms = ['HostKeyAlgorithms', 'KexAlgorithms'] as const;
const fields = new Set(['hosts', 'alias', 'port', 'fingerprint', 'knownHosts', ...algorithms]);
const host = (s: unknown) => typeof s === 'string' && validTarget(`user@${s}`, 22);

export function configuration(path: string): Config {
  // No fallback on a missing or invalid file: that could silently discard a pin.
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      check(st.isFile() && st.uid === process.getuid!() && !(st.mode & 0o077) && st.size <= 65536, 'config');
      const data = JSON.parse(readFileSync(fd, 'utf8'));
      check(Object.keys(data).every(key => ['vault','pins','apiKeys'].includes(key)) && typeof data.vault === 'string' && data.vault.trim() &&
        data.vault.length <= 256 && !personal(data.vault) && !/\p{C}/u.test(data.vault) && Array.isArray(data.pins), 'config');
      const pins = new Map<string, Pin>();
      for (const rule of data.pins) {
        check(Object.keys(rule).every(key => fields.has(key)) && host(rule.alias) &&
          Number.isInteger(rule.port) && rule.port >= 1 && rule.port <= 65535 &&
          typeof rule.fingerprint === 'string' && /^SHA256:[A-Za-z0-9+/]{43}$/.test(rule.fingerprint) &&
          typeof rule.knownHosts === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(rule.knownHosts), 'config');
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
      return {vault: data.vault, pins, apiKeys:apiBindings(data.apiKeys)};
    } finally { closeSync(fd); }
  } catch { throw new Refused('config'); }
}

export const reader = 'pi-proton-pass';
export const writer = 'pi-proton-pass-create';
export function verifyAgent(info: Record<string, unknown>, create: boolean) {
  check(info.id === 'N/A' && !('username' in info) && !('email' in info) &&
    info.personal_access_token_name === '[Agent] ' + (create ? writer : reader), 'identity');
}
function personal(name: string) { return name.normalize('NFKC').trim().toLowerCase() === 'personal'; }
export function verifyVault(shares: unknown, vault: string, create: boolean): string {
  check(!personal(vault) && Array.isArray(shares) && shares.length === 1 && shares[0]?.name === vault &&
    shares[0].is_personal !== true && shares[0].is_primary !== true &&
    (shares[0].share_type === undefined || String(shares[0].share_type).toLowerCase() === 'vault') &&
    shares[0].share_role === (create ? 'Editor' : 'Viewer'), 'scope');
  const id = shares[0].id;
  check(typeof id === 'string' && /^[A-Za-z0-9_+/=][A-Za-z0-9_+/=-]{0,511}$/.test(id), 'scope');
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

// A foreground OpenSSH master authenticates without starting a remote session or shell.
export function masterArgs(config: Config, target: string, port: number, fp: string, file: string, socket: string) {
  const pin = pinFor(config, target, port);
  const [user, hostname] = target.split('@');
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
  return args.concat('-M', '-N', '-T', '-S', socket, '-oControlPersist=no', hostname);
}

// Clients must reuse this master. Never fall back to another agent or a fresh login.
export function clientProfile(socket: string) {
  check(/^\/[A-Za-z0-9_./-]+$/.test(socket), 'runtime');
  return `Host session
  ControlPath ${socket}
Host *
  BatchMode yes
  IdentityAgent none
  ForwardAgent no
  ProxyCommand /usr/bin/false
`;
}
