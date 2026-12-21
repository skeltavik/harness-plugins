import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workflow, validTarget, modelActions } from '../workflow.ts';
import { hostBook } from '../hosts.ts';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const a = {fp:'SHA256:' + 'A'.repeat(43), label:'Private label', kind:'ssh-ed25519'};
const b = {...a,fp:'SHA256:' + 'B'.repeat(43)};
const target = 'user@first.example.test';
function fixture({choices = [], keys = [a], override = {}, input = target, hosts} = {}) {
  const calls = [], prompts = [], inputs = [], menus = [];
  let connected = false;
  const replies = {status:'ready', ssh:'connected', disconnect:'disconnected', test:'signed', copy:'copied',
    remember:'ready', login:'ready', logout:'out', create:'created', ...override};
  const runner = workflow(async req => {
    calls.push(req);
    if (req.action === 'list') return {code:'listed', keys};
    const code = replies[req.action];
    if (typeof code === 'function') return code();
    if (code === 'connected') connected = true;
    if (code === 'disconnected' || code === 'out') connected = false;
    return {code};
  }, () => connected, hosts);
  const ctx = {mode:'tui', hasUI:true, ui:{
    select:async (title, items) => { prompts.push(title); menus.push(items); return items[choices.shift()]; },
    input:async title => { inputs.push(title); return input; },
  }};
  return {calls,prompts,inputs,menus,ctx,runner,run:(action = 'ssh', signal) => runner.perform(action,ctx,signal),
    connect:destination => runner.perform('ssh',ctx,undefined,destination)};
}

test('authentication only: no named commands, terminals or approval state', async () => {
  const f = fixture();
  for (const action of ['exec','terminal','list','select','reset','get','export']) {
    assert(!modelActions.includes(action));
    assert.equal(await f.run(action),'denied');
  }
  assert.equal(f.calls.length,0);
  f.ctx.mode = 'rpc';
  assert.equal(await f.run(),'tui');
  assert.equal(f.inputs.length,0);
});

test('destination is local, one connection is reused without approval prompts until disconnected', async () => {
  const f = fixture({input:target + ':2222',choices:[0]});
  assert.equal(await f.run(),'connected');
  assert.equal(await f.run(),'connected');
  assert.equal(await f.run('status'),'connected');
  assert.deepEqual(f.calls, [{action:'status'}, {action:'list',target,port:2222}, {action:'ssh',target,port:2222,fp:a.fp}]);
  assert.equal(f.inputs.length,1);
  assert.equal(await f.connect(target + ':2222'),'connected');
  assert.equal(await f.connect(target),'connected'); // omitted port matches the active session
  assert.equal(await f.connect(target + ':22'),'active');
  assert.equal(await f.connect('user@other.example.test'),'active');
  assert.equal(f.prompts.length,0);
  assert.equal(await f.run('disconnect'),'disconnected');
  assert.equal(await f.connect('user@other.example.test'),'connected');
  assert.equal(f.calls.at(-1).target,'user@other.example.test');
  assert.equal(f.inputs.length,1);
  assert.equal(f.prompts.length,1);
  assert.equal(await f.connect('user@other.example.test:22'),'connected');
  assert.equal(f.prompts.length,1);
  assert.equal(await f.run('logout'),'out');
  assert.equal(f.calls.at(-1).action,'logout');
});

test('the agent can propose a destination but never silently authenticate or pass credentials', async () => {
  for (const choices of [[],[1]]) {
    const f = fixture({choices});
    assert.equal(await f.connect(target),'cancelled');
    assert.equal(f.inputs.length,0);
    assert.equal(f.calls.length,0);
  }
  const f = fixture();
  for (const dst of ['user:password@host','u@h;foo','user@host:0','',null]) assert.equal(await f.connect(dst),'target');
  assert.equal(await f.runner.perform('logout',f.ctx,undefined,target),'denied');
  assert.deepEqual(f.prompts,[]);
  assert.deepEqual(f.calls,[]);
});

test('ambiguous key selection, cancellation and validated targets',async () => {
  const f = fixture({keys:[a,b],choices:[1]});
  assert.equal(await f.run(),'connected');
  assert.equal(f.prompts.length,1);
  assert.equal(f.calls.at(-1).fp,b.fp);
  const cancelled = fixture({input:''});
  assert.equal(await cancelled.run(),'cancelled');
  assert.equal(cancelled.calls.length,0);
  assert.equal(await fixture({keys:[a,b]}).run(),'cancelled');
  for(const dest of ['-x@a','u@-host','a@b\n','user@host;id','a@b c','a@b@c','a@b..c','a@b:22','a@b\x1b'])assert(!validTarget(dest,22));
  for(const port of [0,65536,1.5,'22'])assert(!validTarget('u@h',port));
  assert(validTarget('user@192.0.2.1',22));
  for (const input of ['u@-x','u@host:0','u@host:2222:extra','u@host:bad']) {
    const bad = fixture({input});
    assert.equal(await bad.run(),'target');
    assert.equal(bad.calls.length,0);
  }
});

function history(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pi-hosts-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  return {dir, path:join(dir,'ssh-hosts.json'), hosts:hostBook(dir)};
}

test('migrate only private legacy history without replacing an existing SSH host list', t => {
  const {dir,path,hosts} = history(t);
  const old = join(dir,'proton-pass-hosts.json');
  writeFileSync(old,'["user@server.example.test:2200"]',{mode:0o600});
  chmodSync(old,0o644);
  assert.throws(() => hosts.list());
  assert(!existsSync(path));
  chmodSync(old,0o600);
  const saved = [{target:'user@server.example.test',port:2200}];
  assert.deepEqual(hosts.list(),saved);
  assert(!existsSync(old));
  assert.equal(statSync(path).mode & 0o777,0o600);
  writeFileSync(old,'["other@host"]',{mode:0o600});
  assert.deepEqual(hosts.list(),saved);
  assert(existsSync(old));
});

test('remember only a successful login and resolve an account from the host after restart', async t => {
  const {dir,path,hosts} = history(t);
  const proposed = 'Admin@SERVER.example.test:2200';
  const normalized = 'Admin@server.example.test:2200';
  assert.equal(await fixture({hosts}).connect(proposed),'cancelled');
  assert.equal(await fixture({hosts, choices:[0],override:{ssh:'ssh'}}).connect(proposed),'ssh');
  assert(!existsSync(path));
  const first = fixture({hosts,choices:[0]});
  assert.equal(await first.connect(proposed),'connected');
  assert.equal(await first.run('logout'),'out');
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(path,'utf8')), [normalized]);
  const next = fixture({hosts:hostBook(dir),choices:[0]});
  assert.equal(await next.connect('server.example.test'),'connected');
  assert.equal(next.menus[0][0],normalized);
  assert.equal(next.calls.at(-1).target,'Admin@server.example.test');
  assert.equal(next.calls.at(-1).port,2200);
  assert.equal(await next.connect('server.example.test:2200'),'connected');
  assert.equal(await next.connect('admin@server.example.test'),'active');
  assert.equal(next.menus.length,1);
  assert.deepEqual(next.inputs,[]);
  assert.deepEqual(JSON.parse(readFileSync(path,'utf8')), [normalized]);
});

test('filter by host, username and port, and require local choice between accounts', async t => {
  const {hosts} = history(t);
  for (const [target,port] of [['one@server',22],['two@server',22],['one@server',2222],['two@elsewhere',22]]) {
    hosts.remember({target,port});
  }
  const f = fixture({hosts,choices:[1]});
  assert.equal(await f.connect('SERVER:22'),'connected');
  assert.deepEqual(f.menus[0],['two@server','one@server','Use another username','Cancel']);
  assert.equal(f.calls.at(-1).target,'one@server');
  const g = fixture({hosts});
  assert.equal(await g.connect('one@server'),'cancelled');
  assert.deepEqual(g.menus[0],['one@server','one@server:2222','Cancel']);
  assert.equal(g.calls.length,0);
  assert.equal(await g.run(),'cancelled');
  assert.equal(g.menus[1][0],'one@server');
  assert(g.menus[1].includes('two@elsewhere'));
  assert.equal(g.inputs.length,0);
  const h = fixture({hosts,choices:[0]});
  assert.equal(await h.runner.perform('forget_host',h.ctx,undefined,'one@server:2222'),'forgotten');
  assert.equal(h.calls.length,0);
  assert.equal(hosts.list().length,3);
  assert.equal(await h.runner.perform('forget_host',h.ctx,undefined,'one@server:2222'),'noMatch');
});

test('unknown host asks only for the missing username and never guesses or changes host', async t => {
  const {hosts} = history(t);
  const f = fixture({hosts,input:'newuser'});
  assert.equal(await f.connect('example.test:2223'),'connected');
  assert.match(f.inputs[0],/username for example.test:2223/);
  assert.equal(f.calls.at(-1).target,'newuser@example.test');
  assert.equal(f.calls.at(-1).port,2223);
  const bad = fixture({hosts,input:'user@other'});
  assert.equal(await bad.connect('missing.test'),'target');
  assert.equal(bad.calls.length,0);
  assert.equal(hosts.list().length,1);
});

test('unsafe or malformed history is never offered, overwritten or followed', async t => {
  const {dir,path,hosts} = history(t);
  writeFileSync(path,'["user@host"]',{mode:0o600});
  chmodSync(path,0o644);
  assert.throws(() => hosts.list());
  chmodSync(path,0o600);
  writeFileSync(path,'["u@host;command"]');
  assert.throws(() => hosts.list());
  rmSync(path);
  const victim = join(dir,'other');
  writeFileSync(victim,'["u@host"]',{mode:0o600});
  symlinkSync(victim,path);
  const f = fixture({hosts});
  assert.equal(await f.run(),'hosts');
  assert.equal(f.menus.length,0);
  assert.throws(() => hosts.remember({target,port:22}));
  assert.equal(readFileSync(victim,'utf8'),'["u@host"]');
});

test('automatic resume, explicit opt-in for remembering, no fallback after scope denial',async()=>{
  const f=fixture({override:{status:'session',resume:'ready'}});
  assert.equal(await f.run(),'connected');assert.deepEqual(f.calls.map(c=>c.action),['status','resume','list','ssh']);
  const g=fixture({choices:[1],override:{status:'session',resume:'missing'}});
  assert.equal(await g.run('login'),'ready');assert.equal(g.calls.at(-1).action,'remember');
  const h=fixture({override:{status:'scope'}});assert.equal(await h.run(),'scope');assert.equal(h.calls.length,1);
});

test('raw errors never reach Pi and abort cannot sign',async()=>{
  const f=fixture({override:{status:()=>{throw new Error('DUMMY_PRIVATE_CONTENT')}}});
  assert.equal(await f.run(),'failed');const g=fixture();assert.equal(await g.run('test',AbortSignal.abort()),'cancelled');
  assert.equal(g.calls.length,0);g.runner.close();assert.equal(await g.run(),'tui');
});

test('key management never executes SSH and lets the user select the clipboard key',async()=>{
  const f=fixture({input:'Test Key',choices:[0]});
  assert.equal(await f.run('create'),'created');
  assert.deepEqual(f.calls,[{action:'create',title:'Test Key'}]);
  assert.equal(await f.run('test'),'signed');
  assert.equal(await f.run('copy_public'),'copied');
  assert(!f.calls.some(c => c.action === 'ssh'));
  assert.equal(f.prompts.length,1);
});
