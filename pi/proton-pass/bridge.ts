// Never pipe Proton CLI output, SSH diagnostics or exception text to Pi.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { accessSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { desktop, type Run } from './desktop.ts';
import { check, clientProfile, configuration, masterArgs, pinFor, publicKeys, reader, Refused, verifyAgent, verifyVault, writer } from './policy.ts';
import { isSaveAction, type Request, type Reply } from './workflow.ts';
import { createItem } from './items.ts';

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

function findCli() {
  const locations = [join(home, '.local/bin'), ...(mac ? ['/opt/homebrew/bin'] : []), '/usr/local/bin', '/usr/bin'];
  for (const dir of locations) {
    const file = join(dir, 'pass-cli');
    try { accessSync(file, constants.X_OK); return file; } catch { /* try next trusted location */ }
  }
  throw new Refused('cli');
}

function privateDir(dir: string) {
  const st = lstatSync(dir, {throwIfNoEntry:false});
  check(st?.isDirectory() && st.uid === process.getuid!() && !(st.mode & 0o077), 'runtime');
}

// This process owns one foreground OpenSSH master. It never requests a remote
// command, shell or terminal. The parent keeps stdin open for the connection lifetime.
let master: ReturnType<typeof spawn> | undefined;
let masterClosed: Promise<unknown> | undefined;
let masterDir: string | undefined;

async function operation(req: Request & {session:string}): Promise<Reply> {
  if (isSaveAction(req.action)) {
    check(Object.keys(req).every(k => k === 'action' || k === 'session'), 'denied');
  } else {
    check(['status','shutdown','logout','login','remember','resume','create','list','copy','test','ssh'].includes(req.action) &&
      Object.keys(req).every(k => ['action','session','fp','port','target','title'].includes(k)), 'denied');
  }
  check(typeof req.session === 'string' && /^[a-f0-9]{32}$/.test(req.session), 'denied');
  const config = ['shutdown','logout'].includes(req.action) ? undefined : configuration(process.argv[2]);
  const runtime = mac ? (await run('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], {error:'runtime'})).trim()
    : `/run/user/${process.getuid!()}`;
  check(isAbsolute(runtime), 'runtime');
  privateDir(runtime);
  env.XDG_RUNTIME_DIR = runtime;
  const session = join(runtime, 'pi-proton-pass-' + req.session);
  const sessionEnv = (dir: string) => ({...env, PROTON_PASS_SESSION_DIR:dir,
    PROTON_PASS_AGENT_REASON:isSaveAction(req.action) ? 'Create a vault item from a local private form' : 'SSH authentication or key management in Pi'});
  const {action} = req;
  async function logout(dir: string) {
    if (!existsSync(dir)) return true;
    privateDir(dir);
    try {
      await run(findCli(), ['logout', '--force'], {env:sessionEnv(dir), timeout:12000});
      return true;
    } catch { return false; }
    finally { rmSync(dir, {recursive:true, force:true}); }
  }
  if (action === 'shutdown' || action === 'logout') {
    const ok = await logout(session);
    if (action === 'logout') await ui.clear();
    return {code:ok ? 'out' : 'localOnly'};
  }
  check(config, 'config');
  const {vault} = config;
  const cli = findCli();
  async function authorize(dir: string, create = false) {
    const metadata = async (...args: string[]) => JSON.parse(await run(cli, [...args, '--output','json'],
      {env:sessionEnv(dir), error:'session'}));
    verifyAgent(await metadata('info'), create);
    const {shares} = await metadata('share','list','--only-vaults','true');
    return verifyVault(shares, vault, create);
  }
  async function login(dir: string, create = false) {
    const raw = action === 'resume' ? await ui.lookup() : await ui.prompt(create ? writer : reader);
    const token = raw.trim().replace(/^PROTON_PASS_PERSONAL_ACCESS_TOKEN=/,'');
    check(/^pst_[^:\s\0]+::[^:\s\0]+$/.test(token), 'format');
    if (existsSync(dir)) await logout(dir);
    mkdirSync(dir, {mode:0o700});
    try {
      // Only the login process receives this variable. No --pat, no shell or Pi input.
      await run(cli, ['login'], {env:{...sessionEnv(dir), PROTON_PASS_PERSONAL_ACCESS_TOKEN:token}, timeout:55000, error:'login'});
      const share = await authorize(dir, create);
      if (!create && action === 'remember') await ui.store(token);
      return share;
    } catch (error) { await logout(dir); throw error; }
  }
  if (['login','remember','resume'].includes(action)) {
    await login(session);
    return {code:'ready'};
  }
  if (action === 'create' || isSaveAction(action)) {
    const title = req.title ?? '';
    if (action === 'create') check(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,62}$/.test(title), 'title');
    const tmp = mkdtempSync(join(runtime, 'pi-pp-write-'));
    const dir = join(tmp, 'session');
    try {
      const id = await login(dir, true);
      if (isSaveAction(action)) {
        await createItem(action, mac, run, cli, sessionEnv(dir), id);
        return {code:'saved'};
      }
      await run(cli, ['item','create','ssh-key','generate','--share-id',id,'--key-type','ed25519',
        '--title',title,'--comment',title], {env:sessionEnv(dir), error:'create'});
      return {code:'created'};
    } finally {
      try { await logout(dir); } finally { rmSync(tmp, {recursive:true, force:true}); }
    }
  }
  check(existsSync(session), 'session');
  privateDir(session);
  const id = await authorize(session);
  if (action === 'status') return {code:'ready'};
  check(['list','copy','test','ssh'].includes(action), 'denied');
  const pin = req.target === undefined ? undefined : pinFor(config, req.target, req.port ?? 22);
  const tmp = mkdtempSync(join(runtime, 'pi-pp-'));
  const socket = join(tmp, 'a.sock');
  const sshEnv = {...env, SSH_AUTH_SOCK:socket};
  const agent = spawn(cli, ['ssh-agent','start','--share-id',id,'--socket-path',socket],
    {env:sessionEnv(session), cwd:home, stdio:'ignore'});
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
    process.stdin.once('end', () => abort.abort());
    process.stdin.resume();
    if (process.stdin.readableEnded) abort.abort();
  }
  const reply = await operation(req);
  // operation's finally block has stopped the vault agent before publishing the profile.
  process.stdout.write(JSON.stringify(reply) + '\n');
  if (reply.code === 'connected' && !signal.aborted) {
    await Promise.race([masterClosed, once(signal, 'abort')]);
  }
} catch (error) {
  process.stdout.write(JSON.stringify({code:error instanceof Refused ? error.code : 'failed'}) + '\n');
} finally {
  process.stdin.destroy();
  if (master) {
    master.kill('SIGTERM');
    const timer = setTimeout(() => master?.kill('SIGKILL'), 3000);
    await masterClosed;
    clearTimeout(timer);
  }
  if (masterDir) rmSync(masterDir, {recursive:true, force:true});
}
