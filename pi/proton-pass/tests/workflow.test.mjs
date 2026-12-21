import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workflow, validTarget, modelActions } from '../workflow.ts';

const a = {fp:'SHA256:' + 'A'.repeat(43), label:'Private label', kind:'ssh-ed25519'};
const b = {...a,fp:'SHA256:' + 'B'.repeat(43)};
const target = 'user@first.example.test';
function fixture({choices = [], keys = [a], override = {}, input = target} = {}) {
  const calls = [], prompts = [], inputs = [];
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
  }, () => connected);
  const ctx = {mode:'tui', hasUI:true, ui:{
    select:async (title, items) => { prompts.push(title); return items[choices.shift()]; },
    input:async title => { inputs.push(title); return input; },
  }};
  return {calls,prompts,inputs,ctx,runner,run:(action = 'ssh', signal) => runner.perform(action,ctx,signal),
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
  assert.equal(await f.connect(target),'active');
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
