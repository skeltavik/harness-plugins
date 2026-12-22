import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { administer, privateStream } from '../serial.ts';

// Run a synthetic getty and real Bash readline on a disposable PTY, never login(1) or chpasswd.
test('canonical PTY: no echo, bracketed paste, authenticated single command and logout', {
  skip: process.platform !== 'linux' || !existsSync('/usr/bin/script'), timeout:15000,
}, async t => {
  const dir = mkdtempSync(join(tmpdir(),'pass-pty-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  writeFileSync(join(dir,'rc'), `PS1='demo@host:~$ '\nHISTFILE=/dev/null\n`);
  writeFileSync(join(dir,'fixture'), `set -e
IFS= read -r blank
printf 'host login: '
IFS= read -r account
test "$account" = demo
stty -echo
printf 'Password: '
IFS= read -r value
stty echo
printf '\\n'
test "$value" = synthetic-only
unset value
exec /bin/bash --noprofile --rcfile ./rc -i
`);
  const child = spawn('/usr/bin/script',['-qefc','/bin/bash ./fixture','/dev/null'],{
    cwd:dir,env:{HOME:dir,PATH:'/usr/bin:/bin',HISTFILE:'/dev/null',SHELL:'/bin/sh',TERM:'linux'},stdio:'pipe',
  });
  const exited = new Promise(resolve => child.once('close',resolve));
  const stream=privateStream(child,AbortSignal.timeout(12000));
  t.after(stream.close);
  let echoed = false;
  child.stdout.on('data', data => { if (data.includes('synthetic-only')) echoed=true; });
  const fixture = {...stream,send(text) {
    assert.ok(!text.includes('chpasswd'));
    if (text.startsWith('exec /bin/bash')) {
      // Stand in for the VM-specific identity checks, not the terminal or no-echo checks.
      assert.ok(!text.includes('synthetic-only'));
      text = text.replace('test "$(tty)" = /dev/ttyS0','test -t 0')
        .replace('test "$(id -un)" = demo','true').replace('test "$(hostname -s)" = host','true');
    }
    stream.send(text);
  }};
  await administer(fixture,{vm:{name:'host',vmid:123},uuid:'fixture',username:'demo',current:'synthetic-only',command:"test -f 'fixture'"},async()=>{});
  assert.equal(await exited,0);
  assert(!echoed);
});
