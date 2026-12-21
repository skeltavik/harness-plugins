import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workflow, validTarget } from '../workflow.ts';

const a = {fp:'SHA256:' + 'A'.repeat(43), label:'Private label', kind:'ssh-ed25519'};
const b = {...a,fp:'SHA256:' + 'B'.repeat(43)};
const request = {action:'ssh',target:'user@first.example.test'};
function fixture(choices = [], keys = [a], override = {}) {
  const calls = [], prompts = [];
  const replies = {status:'ready', ssh:'connected', test:'signed', copy:'copied', remember:'ready', login:'ready', logout:'out', create:'created', ...override};
  const runner = workflow(async req => {
    calls.push(req);
    if (req.action === 'list') return {code:'listed', keys};
    const code = replies[req.action];
    if (typeof code === 'function') return code();
    return {code};
  });
  const ctx = {mode:'tui', hasUI:true, ui:{select:async (title, items) => {
    prompts.push(title); return items[choices.shift()];
  }}};
  return {calls,prompts,ctx,runner,run:(req = request, signal) => runner.perform(req,ctx,signal)};
}

test('deny, escape and headless calls never connect', async () => {
  const f=fixture([0]);
  assert.equal(await f.run(),'denied'); assert.equal(await f.run(),'cancelled');
  assert(!f.calls.some(c=>c.action==='ssh'));
  f.ctx.mode='rpc';assert.equal(await f.run(),'tui');
  assert.equal(await f.run({action:'terminal'}),'tui');
});
test('model cannot open a terminal, choose a key by injection or request arbitrary actions',async()=>{
  const f=fixture([1]);
  for(const action of ['terminal','list','select','reset','get','export'])assert.equal(await f.run({action}),'denied');
  assert.equal(f.calls.length,0);
  assert.equal(await f.run({...request,fp:b.fp,command:'id'}),'connected');
  assert.deepEqual(f.calls.at(-1),{action:'ssh',target:request.target,port:22,fp:a.fp});
});
test('validate explicit targets and reject options and terminal escape sequences',async()=>{
  for(const target of ['-x@a','u@-host','a@b\n','root@host;id','a@b c','a@b@c','a@b..c','a@b:22','a@b\x1b'])assert(!validTarget(target,22));
  for(const port of [0,65536,1.5,'22'])assert(!validTarget('u@h',port));
  assert(validTarget('root@192.0.2.1',22));
  const f=fixture();assert.equal(await f.run({...request,target:'u@-x'}),'target');assert.equal(f.calls.length,0);
});
test('grants are per key, target and port; reset and failures revoke access',async()=>{
  const f=fixture([2,0,0,1,0]);
  assert.equal(await f.run(),'connected');assert.equal(await f.run(),'connected');
  assert.equal(f.prompts.length,1);
  assert.equal(await f.run({...request,port:2222}),'denied');
  assert.equal(await f.run({...request,target:'user@second.example.test'}),'denied');
  assert.equal(await f.runner.perform({action:'reset'},f.ctx,undefined,true),'reset');
  assert.equal(await f.run(),'connected');assert.equal(await f.run(),'denied');
  const bad=fixture([2,0],[a],{ssh:'ssh'});assert.equal(await bad.run(),'ssh');assert.equal(await bad.run(),'denied');
});
test('automatic resume, explicit opt-in for remembering, no fallback after scope denial',async()=>{
  const f=fixture([1],[a],{status:'session',resume:'ready'});
  assert.equal(await f.run(),'connected');assert.deepEqual(f.calls.map(c=>c.action),['status','resume','list','ssh']);
  const g=fixture([2],[a],{status:'session',resume:'missing'});
  assert.equal(await g.run({action:'login'}),'ready');assert.equal(g.calls.at(-1).action,'remember');
  const h=fixture([],[a],{status:'scope'});assert.equal(await h.run(),'scope');assert.equal(h.calls.length,1);
});
test('raw errors never reach Pi and abort cannot sign',async()=>{
 const f=fixture([],[a],{status:()=>{throw new Error('DUMMY_PRIVATE_CONTENT')}});
 assert.equal(await f.run(),'failed');const g=fixture([1]);assert.equal(await g.run(request,AbortSignal.abort()),'cancelled');
 assert.equal(g.calls.length,0);g.runner.close();assert.equal(await g.run(),'tui');
});
test('key creation is a separate explicit authorization',async()=>{
 const f=fixture([0,1]);const req={action:'create',title:'Test Key'};
 assert.equal(await f.run(req),'denied');assert.equal(f.calls.length,0);
 assert.equal(await f.run(req),'created');assert.deepEqual(f.calls,[req]);
});
