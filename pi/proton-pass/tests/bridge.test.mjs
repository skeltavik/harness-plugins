import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { desktop } from '../desktop.ts';
import { configuration, publicKeys, sshArgs, verifyAgent, verifyVault } from '../policy.ts';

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
    {HostKeyAlgorithms:'a -oFoo'}, {KexAlgorithms:'a\nb'}, {unexpected:true}]) {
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
    const args = sshArgs(config, user, 2222, fp, 'identity.pub', false);
    for (const option of ['-oHostKeyAlias=' + pin.alias, '-oUserKnownHostsFile=~/.ssh/known_hosts_demo',
      '-oHostKeyAlgorithms=ssh-ed25519','-oKexAlgorithms=curve25519-sha256','-oStrictHostKeyChecking=yes',
      '-oForwardAgent=no','-oBatchMode=yes','-oIdentitiesOnly=yes']) assert(args.includes(option));
    assert.deepEqual(args.slice(-3), ['-T',host,'true']);
    assert.throws(() => sshArgs(config, user, 22, fp, 'key', false), /target/);
    assert.throws(() => sshArgs(config, user, 2222, 'wrong', 'key', true), /key/);
  }
  const other = sshArgs(config,'user@other.example.test',22,fp,'key',true);
  assert(!other.some(s => s.includes('known_hosts_demo')));
  assert.equal(other.at(-1),'other.example.test');
  for (const dest of ['user@-host','user@host;cmd','name@host\n','a@b@c']) {
    assert.throws(() => sshArgs(config,dest,22,fp,'key',false), /target/);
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

test('macOS Terminal launcher is private, quotes arguments and is not used on Linux', async t => {
  const {dir} = fixture(t);
  const args = ['-i',"a path with ' quotes",'server.example.test'];
  const mac = desktop(true, async (file, argv) => {
    assert.equal(file,'/usr/bin/open');
    const path = argv.at(-1);
    assert.equal(statSync(path).mode & 0o777,0o700);
    const body = readFileSync(path,'utf8');
    assert(body.includes("exec /usr/bin/ssh '-i' 'a path with '\\'' quotes'"));
    assert(!body.includes('TOKEN'));
    throw new Error('simulated closure');
  });
  await assert.rejects(mac.terminal(dir,args,new AbortController().signal),/simulated closure/);
  const linux = desktop(false, async (file, argv) => {
    assert.equal(file,'/usr/bin/foot');
    assert.deepEqual(argv.slice(-4),['/usr/bin/ssh', ...args]);
  });
  await linux.terminal(dir,args,new AbortController().signal);
});

test('real isolated Node bridge refuses missing settings without login or raw diagnostics', t => {
  const {dir} = fixture(t);
  const bridge = fileURLToPath(new URL('../bridge.ts', import.meta.url));
  const invoke = input => execFileSync(process.execPath,[bridge,join(dir,'missing')], {
    cwd:dir, input, encoding:'utf8', env:{HOME:dir,PATH:'/usr/bin:/bin'}, timeout:5000,
  });
  assert.deepEqual(JSON.parse(invoke(JSON.stringify({action:'login',session:'0'.repeat(32)}))),{code:'config'});
  assert.deepEqual(JSON.parse(invoke('not-json')),{code:'failed'});
});
