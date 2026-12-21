import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configuration, planCommand, reviewedArgs, sshArgs } from '../policy.ts';
import { workflow } from '../workflow.ts';
import { previewText } from '../commands.ts';

const fp = 'SHA256:' + 'A'.repeat(43);
const command = {name:'version', user:'admin', argv:['/usr/bin/tool', '--version'], preview:true};
const pin = {hosts:['server.example.test'], alias:'server.example.test', port:22, fingerprint:fp,
  knownHosts:'known_hosts_demo', commands:[command]};
const req = {action:'exec', target:'admin@server.example.test', port:22, command:'version'};
function policy(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pass-policy-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  return (commands = [command], change = {}) => {
    const file = join(dir, 'policy.json');
    writeFileSync(file, JSON.stringify({vault:'Demo', pins:[{...pin, commands, ...change}]}), {mode:0o600});
    return configuration(file);
  };
}

test('rejects ambiguous rules, shell syntax and hidden arguments at config load', t => {
  const read = policy(t);
  for (const commands of [null, {}, [null], [command,command], ...[
    {name:'not a name'}, {user:'-o'}, {preview:'yes'}, {shell:true}, {argv:[]}, {argv:['tool']},
    ...['', 'foo bar', 'foo\n', 'x;id', 'x|cat', '$HOME', '`id`', '*', '"args"', 'a\x1b', 'x'.repeat(250),
      'a\u202e', 42, null, ['hi']].map(arg => ({argv:['/usr/bin/tool',arg]})),
  ].map(change => [{...command,...change}])]) assert.throws(() => read(commands), /config/);
});

test('pinned exec binds policy, user, key, host and port; ssh stays true', t => {
  const read = policy(t), config = read();
  const plan = planCommand(config, req.target, 22, req.command);
  const review = {...req,revision:plan.revision};
  const {argv,preview} = reviewedArgs(config,review,fp,'demo.pub');
  assert.deepEqual(argv.slice(-4),['-n','-T',pin.alias,'/usr/bin/tool --version']);
  assert(preview);
  for (const opt of ['-oForwardAgent=no','-oIdentitiesOnly=yes','-oStrictHostKeyChecking=yes',
    '-oClearAllForwardings=yes','-oUserKnownHostsFile=~/.ssh/known_hosts_demo']) assert(argv.includes(opt));
  assert.equal(sshArgs(config,req.target,22,fp,'demo.pub',false).at(-1),'true');
  for (const change of [{target:'root@server.example.test'},{target:'admin@other.example.test'},
    {action:'ssh'},{command:'other'},{revision:undefined},{port:2222}]) {
    assert.throws(() => reviewedArgs(config,{...review,...change},fp,'demo.pub'));
  }
  assert.throws(() => reviewedArgs(config,review,'other','demo.pub'),/key/);
  for (const changed of [read([]), read([{...command,argv:['/usr/bin/other']}]),
    read([{...command,preview:false}]),read([command],{knownHosts:'new_file'})]) {
    assert.throws(() => reviewedArgs(changed,review,fp,'demo.pub'), /command/);
  }
  assert.equal(planCommand(read([{...command,preview:undefined}]),req.target,22,'version').preview,false);
});

function fixture(t, choices, options = {}) {
  const config = policy(t)(), calls = [], prompts = [], shared = [];
  const runner = workflow(async r => {
    calls.push(r);
    switch (r.action) {
      case 'status': return {code:'ready'};
      case 'list': return {code:'listed', keys:[{fp,label:'Demo',kind:'ssh-ed25519'}],
        plan:r.command ? {...planCommand(config,r.target,r.port,r.command), ...options.plan} : undefined};
      case 'ssh': return {code:'connected'};
      case 'exec':
        reviewedArgs(config,r,r.fp,'demo.pub');
        return {code:'executed',preview:'one\ntwo', ...options.result};
      default: throw new Error('unexpected');
    }
  });
  const ctx = {mode:'tui',hasUI:true,ui:{select:async (title,items) => {
    prompts.push({title,items});
    const choice = choices.shift();
    return typeof choice === 'function' ? choice() : items[choice];
  }}};
  const run = (request = req, signal) => runner.perform(request,ctx,signal,false,text => shared.push(text));
  return {calls,prompts,shared,ctx,run,runner};
}

test('previous login grants never authorize exec; consent is single-use and bound to displayed action',async t=>{
  const f=fixture(t,[2,0,1,0,0]);
  const check={action:'ssh',target:req.target};
  assert.equal(await f.run(check),'connected');
  assert.equal(await f.run(check),'connected');
  assert.equal(await f.run(),'denied');
  assert.equal(await f.run({...req,fp:'evil',revision:'wrong',argv:['/modified']}),'executed');
  assert.equal(await f.run(),'denied');
  assert.deepEqual(f.prompts[1].items,['Deny','Run once']);
  for (const s of [req.target+':22',fp,'/usr/bin/tool --version']) assert(f.prompts[1].title.includes(s));
  assert.equal(f.calls.filter(r=>r.action==='exec').length,1);
  assert.deepEqual(f.shared,[]);
});

test('no dispatch on invalid input, headless, escape, abort or changed review',async t=>{
  const f=fixture(t,[]);
  for (const command of [undefined, 'id;whoami','-o','name\n','a b']) assert.equal(await f.run({...req,command}),'command');
  f.ctx.mode='rpc';assert.equal(await f.run(),'tui');assert.equal(f.calls.length,0);
  f.ctx.mode='tui';assert.equal(await f.run(),'cancelled');
  const ac=new AbortController();
  const g=fixture(t,[()=>{ac.abort();return 'Run once';}]);
  assert.equal(await g.run(req,ac.signal),'cancelled');
  const h=fixture(t,[1],{plan:{line:'bad\nline'}});
  assert.equal(await h.run(),'command');
  for(const x of [f,g,h]) assert(!x.calls.some(r=>r.action==='exec'));
});

test('only a second explicit decision releases the exact prefixed preview',async t=>{
  const f=fixture(t,[1,1]);
  assert.equal(await f.run(),'executed');
  assert.deepEqual(f.shared,['| one\n| two']);
  assert(f.prompts[1].title.includes(f.shared[0]));
  assert.equal(f.prompts[1].items[0],'Keep private');
  for(const options of [{}, {plan:{preview:false}}, {result:{code:'unconfirmed'}},
    {result:{preview:'A\x1b[2J'}}, {result:{preview:'secret\rgo'}}]){
    const g=fixture(t,[1,options.result || options.plan ? 1 : undefined],options);
    assert.equal(await g.run(),options.result?.code ?? 'executed');
    assert.deepEqual(g.shared,[]);
    assert.equal(g.calls.filter(r=>r.action==='exec').length,1);
  }
  for(const text of ['x'.repeat(161),'a\n'.repeat(9),'\x00','\u202eexample','\t','\x7f',{}]) assert.equal(previewText(text),undefined);
});
