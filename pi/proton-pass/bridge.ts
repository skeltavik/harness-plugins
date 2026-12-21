// Never pipe Proton CLI output, SSH diagnostics or exception text to Pi.
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { accessSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { desktop, type Run } from './desktop.ts';
import { previewText } from './commands.ts';
import { check, configuration, pinFor, planCommand, publicKeys, reader, Refused, reviewedArgs, sshArgs, verifyAgent, verifyVault, writer } from './policy.ts';
import type { Request, Reply } from './workflow.ts';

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

async function operation(req: Request & {session:string}): Promise<Reply> {
  check(typeof req.session === 'string' && /^[a-f0-9]{32}$/.test(req.session), 'denied');
  const config = ['shutdown','logout'].includes(req.action) ? undefined : configuration(process.argv[2]);
  const runtime = mac ? (await run('/usr/bin/getconf', ['DARWIN_USER_TEMP_DIR'], {error:'runtime'})).trim()
    : `/run/user/${process.getuid!()}`;
  check(isAbsolute(runtime), 'runtime');
  privateDir(runtime);
  env.XDG_RUNTIME_DIR = runtime;
  const session = join(runtime, 'pi-proton-pass-' + req.session);
  const sessionEnv = (dir: string) => ({...env, PROTON_PASS_SESSION_DIR:dir,
    PROTON_PASS_AGENT_REASON:'User-approved SSH key operation in Pi'});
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
  if (action === 'create') {
    check(req.title && /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,62}$/.test(req.title), 'title');
    const tmp = mkdtempSync(join(runtime, 'pi-pp-write-'));
    const dir = join(tmp, 'session');
    try {
      const id = await login(dir, true);
      await run(cli, ['item','create','ssh-key','generate','--share-id',id,'--key-type','ed25519',
        '--title',req.title,'--comment',req.title], {env:sessionEnv(dir), error:'create'});
      return {code:'created'};
    } finally {
      try { await logout(dir); } finally { rmSync(tmp, {recursive:true, force:true}); }
    }
  }
  check(existsSync(session), 'session');
  privateDir(session);
  const id = await authorize(session);
  if (action === 'status') return {code:'ready'};
  check(['list','copy','test','ssh','terminal','exec'].includes(action), 'denied');
  const pin = req.target === undefined ? undefined : pinFor(config, req.target, req.port ?? 22);
  const plan = action === 'list' && req.command !== undefined
    ? planCommand(config, req.target ?? '', req.port ?? 22, req.command) : undefined;
  if (action === 'exec') check(req.command && req.revision, 'command');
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
    if (action === 'list') return {code:'listed', plan, keys:keys.map(({fp,label,kind}) => ({fp,label,kind}))};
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
    if (action === 'exec') {
      const {argv, preview} = reviewedArgs(config, req, key.fp, file);
      const stdout = await run('/usr/bin/ssh', argv, {env:sshEnv, timeout:120000, error:'unconfirmed'});
      return {code:'executed', preview:preview ? previewText(stdout) : undefined};
    }
    const args = sshArgs(config, req.target ?? '', req.port ?? 22, key.fp, file, action === 'terminal');
    if (action === 'terminal') {
      await ui.terminal(tmp, ['-oIdentityAgent=' + socket, ...args], signal);
      return {code:'closed'};
    }
    await run('/usr/bin/ssh', args, {env:sshEnv, error:'ssh'});
    return {code:'connected'};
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
  for await (const chunk of process.stdin) {
    input += chunk;
    check(input.length <= 4096, 'denied');
  }
  process.stdout.write(JSON.stringify(await operation(JSON.parse(input))));
} catch (error) {
  process.stdout.write(JSON.stringify({code:error instanceof Refused ? error.code : 'failed'}));
}
