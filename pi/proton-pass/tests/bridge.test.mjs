import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktop } from '../desktop.ts';
import { clientProfile, configuration, publicKeys, masterArgs, verifyAgent, verifyVault } from '../policy.ts';

const vault = 'Demo';
const fp = 'SHA256:' + 'A'.repeat(43);
const pin = {hosts:['server.example.test','192.0.2.1'], alias:'server.example.test', port:2222,
  fingerprint:fp, knownHosts:'known_hosts_demo', HostKeyAlgorithms:'ssh-ed25519', KexAlgorithms:'curve25519-sha256'};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pass-test-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  const file = join(dir, 'proton-pass.json');
  const write = data => writeFileSync(file, JSON.stringify(data), {mode:0o600});
  write({vault, pins:[pin]});
  return {dir, file, write};
}

test('enforces user-owned private configuration and rejects ambiguous or invalid policies', t => {
  const {file, write} = fixture(t);
  assert.equal(configuration(file).vault, vault);
  symlinkSync(file, file + '.link');
  assert.throws(() => configuration(file + '.link'), /config/);
  chmodSync(file, 0o644);
  assert.throws(() => configuration(file), /config/);
  chmodSync(file, 0o600);
  for (const change of [{knownHosts:'../other'}, {hosts:[]}, {port:0}, {alias:'-oFoo'}, {fingerprint:'invalid'},
    {HostKeyAlgorithms:'a -oFoo'}, {KexAlgorithms:'a\nb'}, {commands:[]}, {unexpected:true}]) {
    write({vault, pins:[{...pin, ...change}]});
    assert.throws(() => configuration(file), /config/);
  }
  write({vault, pins:[pin,{...pin, hosts:[pin.hosts[0].toUpperCase()]}]});
  assert.throws(() => configuration(file), /config/);
  write({vault});
  assert.throws(() => configuration(file), /config/);
});

test('pins apply to all listed hosts; wrong key or port cannot fall back to ordinary SSH', t => {
  const config = configuration(fixture(t).file);
  for (const host of ['SERVER.example.test', '192.0.2.1']) {
    const user = `user@${host}`;
    const args = masterArgs(config, user, 2222, fp, 'identity.pub', '/private/mux');
    for (const option of ['-oHostKeyAlias=' + pin.alias, '-oUserKnownHostsFile=~/.ssh/known_hosts_demo',
      '-oHostKeyAlgorithms=ssh-ed25519','-oKexAlgorithms=curve25519-sha256','-oStrictHostKeyChecking=yes',
      '-oForwardAgent=no','-oBatchMode=yes','-oIdentitiesOnly=yes']) assert(args.includes(option));
    assert.deepEqual(args.slice(-7), ['-M','-N','-T','-S','/private/mux','-oControlPersist=no',host]);
    assert.throws(() => masterArgs(config, user, 22, fp, 'key', '/private/mux'), /target/);
    assert.throws(() => masterArgs(config, user, 2222, 'wrong', 'key', '/private/mux'), /key/);
  }
  const other = masterArgs(config,'user@other.example.test',22,fp,'key','/private/mux');
  assert(!other.some(s => s.includes('known_hosts_demo')));
  assert.equal(other.at(-1),'other.example.test');
  for (const dest of ['user@-host','user@host;cmd','name@host\n','a@b@c']) {
    assert.throws(() => masterArgs(config,dest,22,fp,'key','/private/mux'), /target/);
  }
});

test('only scoped agents and a single vault with the required role qualify', () => {
  const info = {id:'N/A',personal_access_token_name:'[Agent] pi-proton-pass'};
  const share = {id:'fixture',name:vault,share_role:'Viewer'};
  verifyAgent(info,false);
  for (const change of [{email:'test'},{username:'test'},{id:'other'},{personal_access_token_name:'other'}]) {
    assert.throws(() => verifyAgent({...info,...change},false), /identity/);
  }
  assert.throws(() => verifyAgent(info,true), /identity/);
  assert.equal(verifyVault([share],vault,false),share.id);
  assert.equal(verifyVault([{...share,share_role:'Editor'}],vault,true),share.id);
  for (const shares of [[],[share,share],[{...share,name:'Other'}],[{...share,share_role:'Editor'}],[{...share,id:'-x'}]]) {
    assert.throws(() => verifyVault(shares,vault,false), /scope/);
  }
});

test('only public key data is copied and labels cannot inject terminal controls', () => {
  const [key] = publicKeys('ssh-ed25519 ZHVtbXk= Label\x1b[34m');
  assert.equal(key.data,'ssh-ed25519 ZHVtbXk=\n');
  assert(!key.label.includes('\x1b'));
  assert.match(key.fp,/^SHA256:.{43}$/);
  assert.throws(() => publicKeys('not a valid key'),/keys/);
});

for (const mac of [false,true]) test(`${mac ? 'macOS' : 'Linux'} uses a masked prompt and pipes secrets, never argv`, async () => {
  const calls = [];
  const adapter = desktop(mac, async (file,args,opts) => { calls.push({file,args,opts}); return ''; });
  const value = 'synthetic-only';
  await adapter.prompt('reader');
  await adapter.lookup();
  await adapter.store(value);
  await adapter.clear();
  await adapter.copy('public');
  assert.deepEqual(calls.map(c => c.file.split('/').pop()), mac
    ? ['osascript','security','security','security','pbcopy']
    : ['zenity','secret-tool','secret-tool','secret-tool','wl-copy']);
  assert(calls[0].args.join(' ').includes(mac ? 'with hidden answer' : '--password'));
  assert.equal(calls[0].opts.error,'cancelled');
  assert(calls[2].opts.input.includes(mac ? Buffer.from(value).toString('hex') : value));
  assert.equal(calls[4].opts.input,'public');
  for (const {args} of calls) {
    assert(!args.join(' ').includes(value));
    assert(!args.join(' ').includes(Buffer.from(value).toString('hex')));
  }
  if (mac) {
    assert.deepEqual(calls[2].args,['-i']);
    await assert.rejects(adapter.store('x'.repeat(3000)),/store/);
  }
});

test('macOS can compile the hidden-input dialog without opening it', {skip:process.platform !== 'darwin'}, async t => {
  const {dir} = fixture(t);
  await desktop(true, async (_, args) => {
    execFileSync('/usr/bin/osacompile', ['-o', join(dir,'prompt.scpt'), '-e', args[1]], {timeout:10000});
    return '';
  }).prompt('reader');
});

test('client profile is scoped to the session alias and never tries a fresh login', t => {
  const {dir} = fixture(t);
  const config = join(dir,'ssh_config');
  const mux = '/private/test/mux';
  writeFileSync(config,clientProfile(mux),{mode:0o600});
  const options = host => execFileSync('/usr/bin/ssh',['-G','-F',config,host],{encoding:'utf8',stdio:['ignore','pipe','ignore']});
  const active = options('session');
  assert.match(active,/^controlpath \/private\/test\/mux$/m);
  assert.match(active,/^identityagent none$/m);
  assert.match(active,/^proxycommand \/usr\/bin\/false$/m);
  assert.doesNotMatch(options('other.example.test'),/^controlpath \/private\/test\/mux$/m);
  assert.throws(() => clientProfile('/tmp/invalid\nHost *'),/runtime/);
});

test('real isolated Node bridge refuses missing settings without login or raw diagnostics', t => {
  const {dir} = fixture(t);
  const bridge = fileURLToPath(new URL('../bridge.ts', import.meta.url));
  const invoke = input => execFileSync(process.execPath,[bridge,join(dir,'missing')], {
    cwd:dir, input, encoding:'utf8', env:{HOME:dir,PATH:'/usr/bin:/bin'}, timeout:5000,
  });
  assert.deepEqual(JSON.parse(invoke(JSON.stringify({action:'login',session:'0'.repeat(32)}))),{code:'config'});
  for (const action of ['exec','terminal','ssh']) {
    assert.deepEqual(JSON.parse(invoke(JSON.stringify({action,command:'anything',session:'0'.repeat(32)}))),{code:'denied'});
  }
  assert.deepEqual(JSON.parse(invoke('not-json')),{code:'failed'});
});
