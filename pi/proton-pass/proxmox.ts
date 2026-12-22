// This broker runs only inside the bridge that owns the verified foreground SSH master.
import { check, Refused } from './policy.ts';
import { validateLogin, type Credential, type Login, type PasswordPolicy } from './logins.ts';
import { administer, type Identity, type Serial, type VM } from './serial.ts';
import type { Status } from './workflow.ts';

export type Job = VM & {
  operation:'provision'|'apply'|'rotate'|'run'; title:string; username:string;
  policy?:PasswordPolicy; nextTitle?:string; command?:string;
};
export type Broker = {
  endpoint:string; vault:string; signal:AbortSignal;
  inspect:(vm:VM)=>Promise<Identity>; open:(vmid:number)=>Serial;
  approve:(message:string)=>Promise<void>;
  resolve:(login:Login)=>Promise<Credential>; create:(login:Login)=>Promise<Credential>;
};

function validate(job: Job) {
  check(job && typeof job === 'object' && ['provision','apply','rotate','run'].includes(job.operation), 'metadata');
  const keys = ['operation','name','vmid','uuid','username','title'];
  if (job.operation === 'rotate') keys.push('nextTitle','policy');
  if (job.operation === 'provision') keys.push('policy');
  if (job.operation === 'run') keys.push('command');
  check(Object.keys(job).every(k => keys.includes(k)) && Number.isSafeInteger(job.vmid) && job.vmid >= 100 && job.vmid <= 999999999 &&
    typeof job.name === 'string' && /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(job.name) &&
    typeof job.username === 'string' && /^[a-z_][a-z0-9_-]{0,31}$/.test(job.username) &&
    (job.uuid === undefined || (typeof job.uuid === 'string' && /^[a-fA-F0-9-]{36}$/.test(job.uuid))), 'metadata');
  validateLogin({title:job.title,username:job.username,policy:job.policy});
  if (job.operation === 'rotate') {
    check(job.username === 'root' && job.nextTitle && job.nextTitle.toLowerCase() !== job.title.toLowerCase(), 'metadata');
    validateLogin({title:job.nextTitle,username:job.username});
  }
  if (job.operation === 'run') check(typeof job.command === 'string' && /^[ -~]{1,512}$/.test(job.command) && job.command.trim(), 'metadata');
}

export async function broker(job:Job, deps:Broker): Promise<Status> {
  let stored = false;
  let started = false;
  let serial: Serial | undefined;
  try {
    validate(job);
    deps.signal.throwIfAborted();
    const {operation, name, vmid, title, username, policy, command} = job;
    const identity = await deps.inspect(job);
    async function recheck() {
      deps.signal.throwIfAborted();
      const again = await deps.inspect(job);
      check(again.uuid === identity.uuid && again.instance === identity.instance, 'vm');
      deps.signal.throwIfAborted();
    }
    const generate = operation === 'provision' || operation === 'rotate';
    const login = {title,username};
    const existing = operation === 'provision' ? undefined : await deps.resolve(login);
    const next = job.nextTitle ?? title;
    const description = operation === 'run' ? 'Authenticate and run ONE command' :
      operation === 'rotate' ? 'Authenticate, generate a new login and CHANGE the password' :
      operation === 'apply' ? 'SET or REPLACE the password using an existing login' : 'Generate a login and SET or REPLACE the password';
    // Approval covers a single immutable credential snapshot, master, VM instance, account and operation.
    await deps.approve([description, `Verified SSH: ${deps.endpoint}`, `VM ${vmid}: ${name} / serial0 / ${identity.uuid}`,
      `Guest account: ${username}`, `Vault: ${deps.vault}`,
      ...(existing ? [`Existing login: ${title} (ID ending ${existing.id.slice(-10)})`] : []),
      ...(generate ? [`New login: ${next}, policy: ${JSON.stringify(policy ?? {length:32})}`] : []),
      ...(command ? [`Exact guest command: ${command}`] : []),
      'Only authorize a trusted guest with exclusive console access.'].join('\n'));
    await recheck();
    if (existing) {
      const fresh = await deps.resolve(login);
      check(fresh.id === existing.id && fresh.password === existing.password, 'account');
    }
    let replacement: Credential | undefined;
    if (generate) {
      replacement = await deps.create({title:next,username,policy});
      stored = true;
    } else if (operation === 'apply') replacement = existing;
    await recheck();
    started = true;
    serial = deps.open(vmid);
    await administer(serial,{vm:job,uuid:identity.uuid,username,command,
      current:operation === 'run' || operation === 'rotate' ? existing?.password : undefined,
      replacement:replacement?.password},recheck);
    return operation === 'run' ? 'guestDone' : 'provisioned';
  } catch (error) {
    if (stored) return 'retained';
    if (started) return 'consoleState';
    if (error instanceof Refused) return error.code;
    return deps.signal.aborted ? 'cancelled' : 'failed';
  } finally { serial?.close(); }
}
