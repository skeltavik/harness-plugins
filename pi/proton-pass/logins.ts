// Imported only in the isolated bridge (never by the Pi tool implementation).
import { randomInt } from 'node:crypto';
import { mkdirSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Run } from './desktop.ts';
import { knownItemType, type ItemTypeStatus } from './item-types.ts';
import type { Status } from './workflow.ts';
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
    const matches: {id:string; exact:boolean; kind:ItemTypeStatus | undefined}[] = [];
    for (const item of data.items) {
      check(typeof item?.title === 'string', 'lookup');
      if (fold(item.title) !== fold(title)) continue;
      const id = item.item_id ?? item.id;
      check(typeof id === 'string' && /^[A-Za-z0-9_+/=][A-Za-z0-9_+/=-]{0,511}$/.test(id) &&
        (!item.share_id || item.share_id === share), 'lookup');
      matches.push({id,exact:item.title === title,kind:knownItemType(item.item_type)});
    }
    return matches;
  }
  async function single(title:string) {
    const matches = await find(title);
    if (!matches.length) return 'apiDiagMissing' as const;
    if (matches.length !== 1) return 'apiDiagDuplicate' as const;
    if (!matches[0].exact) return 'apiDiagTitle' as const;
    return matches[0];
  }
  // Keep the ordinary SSH and API readers opaque. Only the approved diagnostic
  // path receives the stage of a failure, never an exception or an item field.
  async function verify(login:Pick<Login,'title'|'username'>, consume:(password:string)=>Promise<void>) {
    let failure:Extract<Status,`apiDiag${string}`> = 'apiDiagList';
    let password:string;
    try {
      const match = await single(login.title);
      if (typeof match === 'string') return match;
      if (match.kind && match.kind !== 'itemLogin') return match.kind;
      const id = match.id;
      failure = 'apiDiagFilter';
      const filtered = await find(login.title,true);
      if (!filtered.length) return match.kind === 'itemLogin' ? 'itemLoginMismatch' : 'apiDiagType';
      if (filtered[0].kind && filtered[0].kind !== 'itemLogin') return 'apiDiagChanged';
      if (filtered.length !== 1 || !filtered[0].exact || filtered[0].id !== id) return 'apiDiagChanged';
      async function field(name: 'username'|'password') {
        const raw = await run(cli,['item','view','--share-id',share,'--item-id',id,'--field',name,'--output','human'],{env,error:'lookup'});
        return raw.replace(/\r?\n$/, '');
      }
      failure = 'apiDiagUsernameRead';
      if (await field('username') !== login.username) return 'apiDiagUsername';
      failure = 'apiDiagFieldRead';
      password = await field('password');
      failure = 'apiDiagChanged';
      if (await field('username') !== login.username) return 'apiDiagChanged';
      const after = await find(login.title);
      if (after[0]?.kind && after[0].kind !== 'itemLogin') return 'apiDiagChanged';
      if (after.length !== 1 || !after[0].exact || after[0].id !== id) return 'apiDiagChanged';
    } catch { return failure; }
    // Consumer errors (including uncertain delivery) must never be treated as lookup failures.
    await consume(password);
    return undefined;
  }
  async function withPassword(login: Pick<Login,'title'|'username'>, consume:(password:string)=>Promise<void>) {
    check(await verify(login,consume) === undefined, 'lookup');
  }
  return {find,single,withPassword,verify};
}

// Metadata only: one scoped list, never item view, filter probes or a fallback to secret fields.
export async function identifyApiItemType(run:Run, cli:string, env:NodeJS.ProcessEnv, share:string, title:string):Promise<Status> {
  try {
    const match = await items(run,cli,env,share).single(title);
    if (typeof match === 'string') return match;
    return match.kind ?? 'itemTypeUnknown';
  } catch { return 'apiDiagList'; }
}

export function validApiValue(value:string) { return /^[!-~]{1,4096}$/.test(value); }

// No caller-supplied consumer: the key never leaves this local check.
export async function diagnoseApiItem(run:Run, cli:string, env:NodeJS.ProcessEnv, share:string, title:string):Promise<Status> {
  let result:Status = 'apiDiagEmpty';
  const problem = await items(run,cli,env,share).verify({title,username:''}, async value => {
    if (value) result = validApiValue(value) ? 'apiDiagReady' : 'apiDiagFormat';
  });
  return problem ?? result;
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
