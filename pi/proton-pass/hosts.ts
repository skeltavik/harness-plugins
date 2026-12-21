import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, linkSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type Account = {target:string; port:number};
export type Hint = {user?:string; host:string; port?:number};

export function validTarget(s: unknown, port: number): s is string {
  if (typeof s !== 'string' || /[^A-Za-z0-9_.@-]/.test(s) || !Number.isInteger(port) || port < 1 || port > 65535) return false;
  const [user, host, extra] = s.split('@');
  return extra === undefined && /^[A-Za-z_][A-Za-z0-9_.-]{0,62}$/.test(user) && !!host && host.length <= 253 &&
    host.split('.').every(part => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(part));
}

// A bare host is a search hint, never permission to use the local OS username.
export function parseHint(value: string): Hint {
  if (typeof value !== 'string') throw new Error('target');
  const [target, rawPort, extra] = value.split(':');
  const port = rawPort === undefined ? undefined : Number(rawPort);
  const full = target.includes('@');
  if (extra !== undefined || (rawPort !== undefined && !/^\d{1,5}$/.test(rawPort)) ||
      !validTarget(full ? target : `user@${target}`, port ?? 22)) throw new Error('target');
  const [user, host] = full ? target.split('@') : [undefined, target];
  return {user, host:host.toLowerCase(), port};
}

export function accountFor(hint: Hint): Account {
  const target = `${hint.user ?? ''}@${hint.host}`;
  const port = hint.port ?? 22;
  if (!validTarget(target, port)) throw new Error('target');
  return {target, port};
}

export function matches(account: Account, hint: Hint) {
  const [user, host] = account.target.split('@');
  return host === hint.host && (!hint.user || user === hint.user) && (!hint.port || account.port === hint.port);
}

export const address = ({target, port}: Account) => port === 22 ? target : `${target}:${port}`;

// Store only normalized destinations, not SSH requests, vault metadata or session records.
export function hostBook(agentDir: string) {
  const path = join(agentDir, 'ssh-hosts.json');
  const legacy = join(agentDir, 'proton-pass-hosts.json');
  function read(file: string): Account[] | undefined {
    let fd;
    try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.uid !== process.getuid!() || st.mode & 0o077 || st.size > 65536) throw new Error('hosts');
      const items = JSON.parse(readFileSync(fd, 'utf8'));
      if (!Array.isArray(items) || items.length > 128) throw new Error('hosts');
      return items.map(value => accountFor(parseHint(value)));
    } finally { closeSync(fd); }
  }
  function list(): Account[] {
    const current = read(path);
    if (current) return current;
    const previous = read(legacy);
    if (!previous) return [];
    // Only migrate validated history. Unlike rename, link cannot overwrite a concurrent save.
    try { linkSync(legacy, path); }
    catch (error) {
      const existing = read(path);
      if (existing) return existing;
      throw error;
    }
    rmSync(legacy, {force:true});
    return previous;
  }
  function save(items: Account[]) {
    const tmp = `${path}.${randomUUID()}`;
    try {
      writeFileSync(tmp, JSON.stringify(items.slice(0,128).map(address)) + '\n', {mode:0o600, flag:'wx'});
      renameSync(tmp, path);
    } finally { rmSync(tmp, {force:true}); }
  }
  function without(account: Account) {
    return list().filter(item => address(item) !== address(account));
  }
  return {
    list,
    remember(account: Account) { save([account, ...without(account)]); },
    forget(account: Account) { save(without(account)); },
  };
}
