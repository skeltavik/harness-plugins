// Never pipe Proton CLI output, SSH diagnostics or exception text to Pi.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { accessSync, constants, existsSync, lstatSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { privateDialogs } from './dialogs.ts';
import { desktop, type Run } from './desktop.ts';
import { check, clientProfile, configuration, masterArgs, pinFor, publicKeys, Refused } from './policy.ts';
import { isApiAction, isSaveAction, type Request, type Reply } from './workflow.ts';
import { diagnoseApiKey, identifyApiItem, useApiKey } from './api-keys.ts';
import { createItem } from './items.ts';
import { privateDir, scopedSession } from './sessions.ts';
import { diagnoseApiItem, identifyApiItemType, loginReader, validateLogin, vaultLogins } from './logins.ts';
import { openTerminal, useLogin, type UseLogin } from './use-login.ts';


const home = homedir();
const mac = process.platform === 'darwin';
const abort = new AbortController();
const { signal } = abort;
const env: NodeJS.ProcessEnv = {HOME:home, PATH:'/usr/bin:/bin', LANG:'C.UTF-8'};
for (const name of ['DISPLAY','WAYLAND_DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS']) {
  if (process.env[name]) env[name] = process.env[name];
}

const run: Run = (file, args, opts = {}) => new Promise((resolve, reject) => {
  const child = execFile(file, args, {
    env:opts.env ?? env, cwd:home, signal, timeout:opts.timeout ?? 25000,
    maxBuffer:1024 * 1024, encoding:'utf8', killSignal:'SIGKILL',
  }, (err, stdout) => {
    if (!err) return resolve(stdout);
    const missing = opts.missingExit !== undefined && err.code === opts.missingExit;
    reject(new Refused(signal.aborted ? 'cancelled' : missing ? 'missing' : opts.error ?? 'failed'));
  });
  child.stdin?.on('error', () => {}).end(opts.input);
});
const ui = desktop(mac, run);
const dialogs = privateDialogs(signal);
async function approve(message: string) {
  const reply = await dialogs.ask({kind:'approve', message});
  check(reply.length === 1 && reply[0] === '', 'denied');
}

function findCli() {
  const locations = [join(home, '.local/bin'), ...(mac ? ['/opt/homebrew/bin'] : []), '/usr/local/bin', '/usr/bin'];
  for (const dir of locations) {
    const file = join(dir, 'pass-cli');
    try { accessSync(file, constants.X_OK); return file; } catch { /* try next trusted location */ }
  }
  throw new Refused('cli');
}

let master: ReturnType<typeof spawn> | undefined;
let masterClosed: Promise<unknown> | undefined;
let masterDir: string | undefined;
let submitLogin: ((job:UseLogin) => Promise<Reply['code']>) | undefined;


async function operation(req: Request & {session:string}): Promise<Reply> {
  if (req.action === 'generate_login') {
    check(Object.keys(req).every(k => ['action','session','login'].includes(k)) && req.login, 'denied');
    validateLogin(req.login);
  } else if (isApiAction(req.action) || isSaveAction(req.action) || ['editor_login','editor_logout','viewer_logout','forget_editor','forget_viewer'].includes(req.action)) {
    check(Object.keys(req).every(k => k === 'action' || k === 'session'), 'denied');
  } else {
    check(['status','shutdown','logout','login','remember','resume','create','list','copy','test','ssh'].includes(req.action) &&
      Object.keys(req).every(k => ['action','session','fp','port','target','title'].includes(k)), 'denied');
  }
  check(typeof req.session === 'string' && /^[a-f0-9]{32}$/.test(req.session), 'denied');
  const {action} = req;
  const clearing = ['shutdown','logout','editor_logout','viewer_logout','forget_editor','forget_viewer'].includes(action);
  const config = clearing ? undefined : configuration(process.argv[2]);
  const runtime = mac ? (await run('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], {error:'runtime'})).trim()
    : `/run/user/${process.getuid!()}`;
  check(isAbsolute(runtime), 'runtime');
  privateDir(runtime);
  env.XDG_RUNTIME_DIR = runtime;
  const role = (editor: boolean) => scopedSession(editor,runtime,req.session,config?.vault,env,mac,run,findCli,dialogs.ask);
  const viewer = role(false);
  const editor = role(true);
  if (action === 'shutdown') {
    await Promise.all([viewer.logout(),editor.logout()]);
    return {code:'signedOut'};
  }
  if (clearing) {
    const target = action === 'editor_logout' || action === 'forget_editor' ? editor : viewer;
    return {code:await target.logout(action === 'logout' || action.startsWith('forget_'))};
  }
  check(config, 'config');
  const cli = findCli();
  if (action === 'login' || action === 'remember' || action === 'resume') {
    await viewer.login(action);
    return {code:'ready'};
  }
  if (action === 'editor_login') {
    await editor.ensure();
    return {code:'editorReady'};
  }
  if (action === 'generate_login') {
    const login = req.login!;
    await approve(['Generate and store a NEW login (no overwrite)', 'Vault: ' + config.vault,
      'Title: ' + login.title, 'Username: ' + login.username, 'Website: ' + (login.website ?? 'none'),
      'Policy: ' + JSON.stringify(login.policy ?? {length:32})].join('\n'));
    const share = await editor.ensure();
    await vaultLogins(run,cli,editor.env,share,runtime).create(login);
    return {code:'saved'};
  }
  if (action === 'create' || isSaveAction(action)) {
    const title = req.title ?? '';
    if (action === 'create') check(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,62}$/.test(title), 'title');
    const share = await editor.ensure();
    if (isSaveAction(action)) {
      await createItem(action, dialogs.ask, config.vault, run, cli, editor.env, share);
      return {code:'saved'};
    }
    await run(cli, ['item','create','ssh-key','generate','--share-id',share,'--key-type','ed25519',
      '--title',title,'--comment',title], {env:editor.env, error:'create'});
    return {code:'created'};
  }
  const id = await viewer.authorize();
  if (action === 'status') return {code:'ready'};
  if (action === 'identify_api_item') {
    return {code:await identifyApiItem(config,{
      ask:dialogs.ask, signal,
      identify:async title => {
        check(await viewer.authorize() === id, 'scope');
        check(!signal.aborted, 'cancelled');
        return identifyApiItemType(run,cli,viewer.env,id,title);
      },
    })};
  }
  if (action === 'diagnose_api_key') {
    return {code:await diagnoseApiKey(config,{
      ask:dialogs.ask, approve, signal,
      inspect:async title => {
        check(await viewer.authorize() === id, 'scope');
        check(!signal.aborted, 'cancelled');
        return diagnoseApiItem(run,cli,viewer.env,id,title);
      },
    })};
  }
  if (action === 'use_api_key') {
    return {code:await useApiKey(config,{
      ask:dialogs.ask, approve, signal,
      read:async (item,consume) => {
        // Recheck the restricted Viewer after the owner's approval.
        check(await viewer.authorize() === id, 'scope');
        await loginReader(run,cli,viewer.env,id)(item,consume);
      },
    })};
  }
  check(['list','copy','test','ssh'].includes(action), 'denied');
  const pin = req.target === undefined ? undefined : pinFor(config, req.target, req.port ?? 22);
  const tmp = mkdtempSync(join(runtime, 'pi-pp-'));
  const socket = join(tmp, 'a.sock');
  const sshEnv = {...env, SSH_AUTH_SOCK:socket};
  const agent = spawn(cli, ['ssh-agent','start','--share-id',id,'--socket-path',socket],
    {env:viewer.env, cwd:home, stdio:'ignore'});
  const closed = once(agent, 'close').catch(() => undefined);
  try {
    const deadline = Date.now() + 12000;
    while (!existsSync(socket)) {
      check(agent.pid && agent.exitCode === null && !agent.signalCode && Date.now() < deadline, 'agent');
      await sleep(100, undefined, {signal});
    }
    check(lstatSync(socket).isSocket(), 'agent');
    let keys;
    for (let attempt = 0; ; attempt++) {
      try {
        keys = publicKeys(await run('/usr/bin/ssh-add', ['-L'], {env:sshEnv, timeout:5000, error:'keys'}));
        break;
      } catch (error) {
        if (attempt >= 4 || signal.aborted) throw error;
        await sleep(250, undefined, {signal});
      }
    }
    if (pin) keys = keys.filter(key => key.fp === pin.fingerprint);
    check(keys.length, 'key');
    if (action === 'list') return {code:'listed', keys:keys.map(({fp,label,kind}) => ({fp,label,kind}))};
    const key = keys.find(k => k.fp === req.fp);
    check(key, 'key');
    if (action === 'copy') {
      await ui.copy(key.data);
      return {code:'copied'};
    }
    const file = join(tmp, 'identity.pub');
    writeFileSync(file, key.data, {flag:'wx', mode:0o600});
    if (action === 'test') {
      await run('/usr/bin/ssh-add', ['-T', file], {env:sshEnv, error:'sign'});
      return {code:'signed'};
    }
    masterDir = mkdtempSync(join(runtime, 'pi-ssh-'));
    const control = join(masterDir, 'mux');
    const profile = join(masterDir, 'config');
    const args = masterArgs(config, req.target ?? '', req.port ?? 22, key.fp, file, control);
    master = spawn('/usr/bin/ssh', args, {env:sshEnv, cwd:home, stdio:'ignore'});
    masterClosed = once(master, 'close').catch(() => undefined);
    const expires = Date.now() + 20000;
    while (!existsSync(control)) {
      check(master.pid && master.exitCode === null && !master.signalCode && Date.now() < expires, 'ssh');
      await sleep(50, undefined, {signal});
    }
    check(lstatSync(control).isSocket(), 'ssh');
    await run('/usr/bin/ssh', ['-F','/dev/null','-S',control,'-O','check','session'], {timeout:3000, error:'ssh'});
    writeFileSync(profile, clientProfile(control), {flag:'wx', mode:0o600});
    const socketId = lstatSync(control);
    const live = () => {
      const now = lstatSync(control);
      check(!signal.aborted && master?.exitCode === null && !master.signalCode && now.isSocket() &&
        now.dev === socketId.dev && now.ino === socketId.ino, 'noConnection');
    };
    submitLogin = job => useLogin(job,{
      account:req.target + ':' + (req.port ?? 22), vault:config.vault, approve, live,
      async withPassword(login,consume) {
        live();
        check(await viewer.authorize() === id,'scope');
        live();
        await loginReader(run,cli,viewer.env,id)(login,async password => {
          check(await viewer.authorize() === id,'scope');
          live();
          await consume(password);
        });
      },
      open:path => openTerminal(control,path,signal),
    });
    return {code:'connected', profile};
  } finally {
    agent.kill('SIGTERM');
    const timer = setTimeout(() => agent.kill('SIGKILL'), 3000);
    await closed;
    clearTimeout(timer);
    rmSync(tmp, {recursive:true, force:true});
  }
}

process.umask(0o077);
process.on('SIGTERM', () => abort.abort());
try {
  let input = '';
  for await (const chunk of process.stdin.iterator({destroyOnReturn:false})) {
    input += chunk;
    check(input.length <= 4096, 'denied');
    if (input.endsWith('\n')) break;
  }
  const req = JSON.parse(input);
  if (req.action === 'ssh') {
    // Only the master owner can accept a login. No endpoint overrides or executable frames.
    let frame = '', pending = false;
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk:string) => {
      if (!submitLogin || pending || signal.aborted || (frame += chunk).length > 4096) return abort.abort();
      if (!frame.endsWith('\n')) return;
      let job;
      try { job = JSON.parse(frame); } catch { return abort.abort(); }
      frame = '';
      pending = true;
      void submitLogin(job).then(code => {
        pending = false;
        if (!signal.aborted) process.stdout.write(JSON.stringify({code}) + '\n');
      }, () => abort.abort());
    });
    process.stdin.once('end', () => abort.abort());
    process.stdin.resume();
    if (process.stdin.readableEnded) abort.abort();
  }
  const reply = await operation(req);
  // operation's finally block has stopped the vault agent before publishing the profile.
  process.stdout.write(JSON.stringify(reply) + '\n');
  if (reply.code === 'connected' && !signal.aborted) {
    await Promise.race([masterClosed, once(signal, 'abort')]);
    abort.abort();
  }
} catch (error) {
  process.stdout.write(JSON.stringify({code:error instanceof Refused ? error.code : 'failed'}) + '\n');
} finally {
  dialogs.close();
  process.stdin.destroy();
  if (master) {
    master.kill('SIGTERM');
    const timer = setTimeout(() => master?.kill('SIGKILL'), 3000);
    await masterClosed;
    clearTimeout(timer);
  }
  if (masterDir) rmSync(masterDir, {recursive:true, force:true});
}
