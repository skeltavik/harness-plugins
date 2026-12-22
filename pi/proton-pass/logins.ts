// Imported only in the isolated bridge (never by the Pi tool implementation).
import { randomInt } from 'node:crypto';
import { mkdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Run } from './desktop.ts';
import { check, Refused } from './policy.ts';

const alphabets = {
  lowercase:'abcdefghijklmnopqrstuvwxyz', uppercase:'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  digits:'0123456789', symbols:'!#$%&()*+,-./=?@[]^_{}~',
};
export type PasswordPolicy = {length?:number} & Partial<Record<keyof typeof alphabets, boolean>>;
export type Login = {title:string; username:string; website?:string; policy?:PasswordPolicy};

function settings(policy: PasswordPolicy = {}) {
  check(policy && typeof policy === 'object' && !Array.isArray(policy) && Object.entries(policy).every(([key,v]) =>
    key === 'length' || (Object.hasOwn(alphabets,key) && typeof v === 'boolean')), 'policy');
  const length = policy.length === undefined ? 32 : policy.length;
  const groups = Object.entries(alphabets).filter(([key]) => policy[key as keyof typeof alphabets] !== false).map(([,s]) => s);
  const alphabet = groups.join('');
  check(Number.isInteger(length) && length >= 16 && length <= 128 && length * Math.log2(alphabet.length) >= 96, 'policy');
  return {length, groups, alphabet};
}

export function generatePassword(policy?: PasswordPolicy) {
  const {length, groups, alphabet} = settings(policy);
  // Rejection sampling preserves a uniform distribution over strings satisfying the policy.
  for (;;) {
    const chars = Array.from({length}, () => alphabet[randomInt(alphabet.length)]);
    if (groups.every(group => chars.some(char => group.includes(char)))) return chars.join('');
  }
}

export function validateLogin(login: Login) {
  check(login && Object.keys(login).every(k => ['title','username','website','policy'].includes(k)) &&
    typeof login.title === 'string' && /^[A-Za-z0-9][A-Za-z0-9 ._@:-]{0,126}$/.test(login.title) && login.title === login.title.trim() &&
    typeof login.username === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_.@+-]{0,126}$/.test(login.username), 'metadata');
  if (login.website !== undefined) {
    const url = typeof login.website === 'string' && URL.parse(login.website);
    check(url && login.website.length <= 512 && /^https?:\/\/[!-~]+$/.test(login.website) &&
      !url.username && !url.password && !url.search && !url.hash && !login.website.includes('@'), 'metadata');
  }
  settings(login.policy);
}

function items(run: Run, cli: string, env: NodeJS.ProcessEnv, share: string) {
  const fold = (s:string) => s.normalize('NFKC').trim().toLowerCase();
  async function find(title: string, onlyLogins = false) {
    const args = ['item','list','--share-id',share,'--filter-state','active','--output','json'];
    if (onlyLogins) args.push('--filter-type','login');
    const data = JSON.parse(await run(cli,args,{env,error:'lookup'}));
    check(Array.isArray(data?.items) && !data.has_more && !data.next_page, 'lookup');
    const ids: string[] = [];
    for (const item of data.items) {
      check(typeof item?.title === 'string', 'lookup');
      if (fold(item.title) !== fold(title)) continue;
      if (onlyLogins) check(item.title === title, 'lookup');
      const id = item.item_id ?? item.id;
      check(typeof id === 'string' && /^[A-Za-z0-9_+/=][A-Za-z0-9_+/=-]{0,511}$/.test(id) &&
        (!item.share_id || item.share_id === share), 'lookup');
      ids.push(id);
    }
    return ids;
  }
  async function withPassword(login: Pick<Login,'title'|'username'>, consume:(password:string)=>Promise<void>) {
    const ids = await find(login.title);
    check(ids.length === 1, 'lookup');
    const [id] = ids;
    const filtered = await find(login.title,true);
    check(filtered.length === 1 && filtered[0] === id, 'lookup');
    async function field(name: 'username'|'password') {
      const raw = await run(cli,['item','view','--share-id',share,'--item-id',id,'--field',name,'--output','human'],{env,error:'lookup'});
      return raw.replace(/\r?\n$/, '');
    }
    check(await field('username') === login.username, 'lookup');
    const password = await field('password');
    check(await field('username') === login.username, 'lookup');
    const after = await find(login.title);
    check(after.length === 1 && after[0] === id, 'lookup');
    await consume(password);
  }
  return {find,withPassword};
}

// Only the private bridge uses this callback; never return item fields in an IPC reply.
export function loginReader(run: Run, cli: string, env: NodeJS.ProcessEnv, share: string) {
  return items(run,cli,env,share).withPassword;
}

export function vaultLogins(run: Run, cli: string, env: NodeJS.ProcessEnv, share: string, runtime: string) {
  const {find,withPassword} = items(run,cli,env,share);
  async function create(login: Login) {
    validateLogin(login);
    // Serialize local writers across Pi sessions. Never update, delete or retry an item.
    const lock = join(runtime,'pi-proton-pass-generate.lock');
    try { mkdirSync(lock,{mode:0o700}); } catch { throw new Refused('busy'); }
    try {
      check(!(await find(login.title)).length, 'duplicate');
      const password = generatePassword(login.policy);
      const input = JSON.stringify({title:login.title,username:login.username,password,urls:login.website ? [login.website] : []});
      try {
        await run(cli,['item','create','login','--share-id',share,'--from-template','-'],{env,input,error:'itemWrite'});
        await withPassword(login,async stored => check(stored === password,'itemWrite'));
      } catch { throw new Refused('itemWrite'); }
    } finally { rmdirSync(lock); }
  }
  return {create};
}
