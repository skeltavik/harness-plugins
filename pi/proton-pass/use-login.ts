// Private bridge only. The model names a login and an endpoint, never a program.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { check, Refused } from './policy.ts';
import { validateLogin } from './logins.ts';
import type { Status } from './workflow.ts';

export type UseLogin = { title:string; username:string; loginHost:string; socketPath:string };
type Terminal = {
  expect: (expected:string[], wake?:boolean) => Promise<void>;
  send: (text:string) => void;
  quiet: (ms:number) => Promise<void>;
  submit: (password:string) => Promise<void>;
  close: () => void;
};
type Session = {
  account:string; vault:string;
  live: () => void;
  approve: (message:string) => Promise<void>;
  withPassword: (job:UseLogin, consume:(password:string)=>Promise<void>) => Promise<void>;
  open: (path:string) => Terminal;
};

function validate(job:UseLogin) {
  check(job && Object.keys(job).length === 4 &&
    ['title','username','loginHost','socketPath'].every(k => Object.hasOwn(job,k)), 'metadata');
  validateLogin({title:job.title, username:job.username});
  check(/^[A-Za-z_][A-Za-z0-9._-]{0,62}$/.test(job.username) &&
    typeof job.loginHost === 'string' && job.loginHost.length <= 253 &&
    job.loginHost.split('.').every(s => /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(s)), 'metadata');
  validatePath(job.socketPath);
}

function validatePath(path:string) {
  // Neither shell syntax nor additional socat addresses/options are part of this protocol.
  check(typeof path === 'string' && path.length <= 107 && /^\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/.test(path)
    && !path.split('/').some(s => s === '.' || s === '..'), 'metadata');
}

export function clientArgs(control:string, path:string) {
  validatePath(path);
  return ['-F','/dev/null','-S',control,'-T','-oControlMaster=no','-oBatchMode=yes',
    '-oIdentityAgent=none','-oForwardAgent=no','-oProxyCommand=/usr/bin/false','--','session',
    "test -S '" + path + "' && exec /usr/bin/socat STDIO 'UNIX-CONNECT:" + path + "'"];
}

export function openTerminal(control:string, path:string, signal:AbortSignal) {
  return privateTerminal(spawn('/usr/bin/ssh',clientArgs(control,path),{
    env:{PATH:'/usr/bin:/bin',LANG:'C'},stdio:'pipe',signal,
  }),signal);
}

export function privateTerminal(child:ChildProcessWithoutNullStreams, signal:AbortSignal):Terminal {
  let input = '', closed = false, submitted = false;
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort',close);
    input = '';
    // A multiplexing master can keep the remote channel alive beyond the client.
    child.stdin.destroy();
    child.stdout.destroy();
    child.stderr.destroy();
    child.kill('SIGKILL');
  }
  child.on('error',close).on('close',close);
  child.stdin.on('error',close);
  child.stderr.on('data',close).on('error',close);
  child.stdout.on('error',close).on('data',(chunk:Buffer) => {
    if (!closed && !submitted) {
      input += chunk.toString('latin1');
      if (input.length > 4096) close();
    }
    chunk.fill(0);
  });
  signal.addEventListener('abort',close,{once:true});
  if (signal.aborted) close();
  function live() {
    check(!closed && !signal.aborted && child.exitCode === null && !child.signalCode && child.stdin.writable,'loginPrompt');
  }
  async function quiet(ms:number) {
    await sleep(ms,undefined,{signal});
    live();
    check(!input,'loginPrompt');
  }
  function send(text:string) {
    live();
    check(!input && !submitted,'loginPrompt');
    child.stdin.write(text);
  }
  async function expect(expected:string[],wake=false) {
    if (wake) {
      await sleep(350,undefined,{signal});
      if (!input) send('\x15\r');
    }
    const until = performance.now() + 6000;
    while (performance.now() < until) {
      live();
      const value = input.replace(/\r\n/g,'\n');
      if (expected.includes(value)) {
        input = '';
        return quiet(120);
      }
      check(expected.some(s => s.startsWith(value.replace(/\r$/,''))),'loginPrompt');
      await sleep(20,undefined,{signal});
    }
    throw new Refused('loginPrompt');
  }
  async function submit(password:string) {
    live();
    check(!input && !submitted,'loginPrompt');
    submitted = true;
    const bytes = Buffer.from(password + '\r');
    try {
      await new Promise<void>((resolve,reject) => {
        child.stdin.write(bytes, err => err ? reject(new Refused('loginUncertain')) : resolve());
      });
      // Allow the mux to drain. Never parse, forward or claim success from shell output.
      await sleep(500,undefined,{signal});
      live();
    } finally { bytes.fill(0); }
  }
  return {expect,send,quiet,submit,close};
}

export async function useLogin(job:UseLogin, session:Session):Promise<Status> {
  let attempted = false;
  try {
    job = Object.freeze({...job});
    validate(job);
    session.live();
    await session.approve(['Send saved password ONCE to this trusted login prompt?',
      'SSH account: ' + session.account, 'Socket: ' + job.socketPath, 'Login host: ' + job.loginHost,
      'Vault: ' + session.vault, 'Title: ' + job.title, 'Username: ' + job.username,
      'The receiver can read it. A signed-in session may stay open.'].join('\n'));
    session.live();
    await session.withPassword(job,async password => {
      check(!attempted && typeof password === 'string' && /^[ -~]{1,256}$/.test(password) && password.trim(), 'lookup');
      session.live();
      const terminal = session.open(job.socketPath);
      try {
        const prompt = job.loginHost + ' login: ';
        await terminal.expect([prompt,'\n' + prompt],true);
        session.live();
        terminal.send(job.username + '\r');
        // A terminal with ONLCR may expand the username's CRLF to CR CR LF.
        await terminal.expect([job.username + '\nPassword: ',job.username + '\r\nPassword: ']);
        terminal.send('x\x15');
        await terminal.quiet(300);
        session.live();
        attempted = true;
        await terminal.submit(password);
      } finally { terminal.close(); }
    });
    return attempted ? 'loginSent' : 'lookup';
  } catch (error) {
    if (attempted) return 'loginUncertain';
    return error instanceof Refused ? error.code : 'loginStopped';
  }
}
