// A private, non-PTY channel on the *existing* master. Never use Pi's shell/output accumulator.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { check, Refused } from './policy.ts';
import type { Run } from './desktop.ts';

export type VM = {vmid:number; name:string; uuid?:string};
export type Identity = {uuid:string; instance:string};
export type Serial = {
  expect: (expected:string[], ms?:number, wake?:boolean) => Promise<string>;
  send: (text:string) => void;
  quiet: (ms:number) => Promise<void>;
  close: () => void;
};

export function muxArgs(control: string, command: string) {
  return ['-F','/dev/null','-S',control,'-T','-oControlMaster=no','-oBatchMode=yes','-oForwardAgent=no',
    '-oIdentityAgent=none','-oProxyCommand=/usr/bin/false','--','session',command];
}

// Only the numeric VMID is interpolated into the two fixed host commands.
function socket(vmid: number) {
  check(Number.isSafeInteger(vmid) && vmid >= 100 && vmid <= 999999999, 'vm');
  return `/var/run/qemu-server/${vmid}.serial0`;
}
export function inspectVM(run: Run, control: string, vm: VM) {
  const path = socket(vm.vmid);
  const command = `set -e; test -S ${path}; /usr/sbin/qm status ${vm.vmid}; ` +
    `/usr/bin/stat -Lc '%d:%i' ${path}; /usr/sbin/qm config ${vm.vmid} --current 1`;
  return run('/usr/bin/ssh',muxArgs(control,command),{timeout:8000,error:'vm'}).then(output => {
    const [state, instance, ...lines] = output.trimEnd().split('\n');
    check(state === 'status: running' && /^\d+:\d+$/.test(instance) && !lines.some(l => l.startsWith('lock:')), 'vm');
    const field = (name:string) => {
      const entries = lines.filter(l => l.startsWith(name + ': '));
      check(entries.length === 1,'vm');
      return entries[0].slice(name.length + 2);
    };
    check(field('name') === vm.name && field('serial0') === 'socket','vm');
    const ids = field('smbios1').split(',').filter(s => s.startsWith('uuid='));
    const uuid = ids[0]?.slice(5).toLowerCase();
    check(ids.length === 1 && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(uuid) &&
      !/^0[-0]+$/.test(uuid) && (!vm.uuid || uuid === vm.uuid.toLowerCase()), 'vm');
    return {uuid,instance};
  });
}

// Reject unsolicited bytes, ambiguous prefixes, escape sequences and incomplete prompts.
// A small settling period also catches prompts followed by output in a second packet.
export function privateStream(child: ChildProcessWithoutNullStreams, signal: AbortSignal): Serial {
  let input = '';
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    signal.removeEventListener('abort',close);
    child.kill('SIGKILL');
    input = '';
  }
  child.on('error',close).on('close',close);
  child.stderr.on('data',close).on('error',close);
  child.stdin.on('error',close);
  child.stdout.on('error',close).on('data',(chunk:Buffer) => {
    if (closed) return;
    input += chunk.toString('latin1');
    if (input.length > 4096) close();
  });
  signal.addEventListener('abort',close,{once:true});
  function alive() { check(!signal.aborted && !closed && child.exitCode === null, 'consoleState'); }
  async function quiet(ms:number) {
    await sleep(ms,undefined,{signal});
    alive();
    check(!input, 'consoleState');
  }
  async function expect(expected:string[], ms = 6000, wake = false) {
    if (wake) {
      // Prefer a live prompt. If the socket is quiet, clear any partial canonical line
      // before requesting one fresh prompt. Never send input over unexpected output.
      await sleep(250,undefined,{signal});
      alive();
      if (!input) child.stdin.write('\x15\r');
    }
    const deadline = performance.now() + ms;
    while (performance.now() < deadline) {
      alive();
      const observed = input.replace(/\r\n/g,'\n');
      if (expected.includes(observed)) {
        input = '';
        await quiet(100);
        return observed;
      }
      const prefix = observed.endsWith('\r') ? observed.slice(0,-1) : observed;
      check(expected.some(s => s.startsWith(prefix)), 'consoleState');
      await sleep(20,undefined,{signal});
    }
    throw new Refused('consoleState');
  }
  return {close,expect,quiet,send(text) {
    alive();
    check(!input && child.stdin.writable, 'consoleState');
    child.stdin.write(text);
  }};
}

export function openSerial(control:string, vmid:number, signal:AbortSignal) {
  const command = `exec /usr/bin/socat UNIX-CONNECT:${socket(vmid)} STDIO`;
  return privateStream(spawn('/usr/bin/ssh',muxArgs(control,command),{
    env:{PATH:'/usr/bin:/bin',LANG:'C'},stdio:'pipe',signal,
  }),signal);
}

const quote = (s:string) => "'" + s.replaceAll("'", "'\\''") + "'";
export type ConsoleStep = {vm:VM; uuid:string; username:string; current?:string; replacement?:string; command?:string};

// Supported guest: trusted, quiet English Linux getty, conventional prompt, ttyS0.
// After entering the shell, replace it with a one-shot process. No secret is part of a script.
export async function administer(serial:Serial, step:ConsoleStep, recheck:()=>Promise<void>) {
  const {vm,uuid,username,current,replacement,command} = step;
  const actor = current ? username : 'root';
  const prompt = `${actor}@${vm.name}:~${actor === 'root' ? '#' : '$'} `;
  const prompts = [prompt, '\x1b[?2004h' + prompt];
  const nonce = randomBytes(16).toString('hex');
  async function verifyPrompt(start:number) {
    await recheck();
    await serial.quiet(100);
    const elapsed = Date.now() - start;
    check(elapsed >= 0 && elapsed < 11000, 'consoleState');
  }
  if (current) {
    await serial.expect([`\n${vm.name} login: `,`${vm.name} login: `],6000,true);
    const loginStarted = Date.now();
    serial.send(username + '\r');
    await serial.expect([`${username}\nPassword: `]);
    // Probe for accidental terminal echo without submitting a password or an extra login attempt.
    serial.send('x\x15');
    await serial.quiet(250);
    await verifyPrompt(loginStarted);
    serial.send(current + '\r');
    await serial.expect(prompts.map(p => '\n' + p),10000);
  } else {
    // Readline can ring the bell when Ctrl-U clears an already-empty line.
    const wake = prompts.flatMap(p => [p,'\n' + p,'\n\x1b[?2004l\r' + p]);
    await serial.expect([...wake, ...wake.map(p => '\x07' + p)],6000,true);
  }
  serial.send(' stty -echo\r');
  await serial.expect(prompts.flatMap(p => [' stty -echo\n' + p,' stty -echo\n\x1b[?2004l\r' + p]));
  // Verify guest identity independently of its prompt, with a fresh challenge. No secrets in argv.
  const body = [
    'set -eo pipefail', 'export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C',
    'stty -a | grep -Eq "(^|[ ;])-echo([ ;]|$)"',
    `trap "stty echo" EXIT`, `test "$(tty)" = /dev/ttyS0`, `test "$(id -un)" = ${actor}`,
    `test "$(hostname -s)" = ${vm.name}`,
    ...(actor === 'root' ? [`test "$(cat /sys/class/dmi/id/product_uuid)" = ${uuid}`] : []),
    ...(replacement ? ['test -x /usr/sbin/chpasswd',`id -u ${username} >/dev/null`] : []),
    `echo ${nonce}:READY`,
    ...(replacement ? ['timeout --foreground 15 head -n 1 | /usr/sbin/chpasswd'] : [
      `read -rt 15 ack`, `test "$ack" = ${nonce}`, `/bin/sh -c ${quote(command!)} </dev/null >/dev/null 2>&1`,
    ]),
    `echo ${nonce}:OK`, 'read -rt 2 done || :',
  ].join('; ');
  const line = `exec /bin/bash --noprofile --norc -c ${quote(body)}`;
  check(line.length < 3800,'metadata');
  const challengeStarted = Date.now();
  serial.send(line + '\r');
  await serial.expect(['','\x1b[?2004l\r','\x1b[?2004l\r\n'].map(prefix => prefix + nonce + ':READY\n'));
  await verifyPrompt(challengeStarted);
  serial.send(replacement ? `${username}:${replacement}\r` : nonce + '\r');
  await serial.expect([`${nonce}:OK\n`],30000);
  serial.send('\r');
}
