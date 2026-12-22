import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline';
import {createHash} from 'node:crypto';
import {serveDialogs} from '../dialogs.ts';
import {PassThrough} from 'node:stream';
import {clientArgs, privateTerminal, useLogin} from '../use-login.ts';
import {loginReader} from '../logins.ts';
import {Refused} from '../policy.ts';
import {workflow} from '../workflow.ts';

const job = {title:'Example service', username:'demo', loginHost:'node-7', socketPath:'/run/demo/terminal.sock'};
const account = 'ops@host.example.test:22';
const sample = 'Synthetic! Only-123';

test('a use request requires an active user-selected connection, not a second SSH login',async()=>{
  const calls=[];
  let connected=false;
  const f=workflow(async req=>{
    calls.push(req.action);
    if(req.action==='list') return {code:'listed',keys:[{fp:'SHA256:'+'x'.repeat(43),kind:'ssh-ed25519',label:'Example'}]};
    if(req.action==='ssh'){ connected=true; return {code:'connected'}; }
    if(req.action==='use_login'){ assert.deepEqual(req,{action:'use_login',use:job});return {code:'loginSent'}; }
    return {code:'ready'};
  },()=>connected);
  const ctx={mode:'tui',hasUI:true,ui:{select:async(_,opts)=>opts[0]}};
  const use=(dest,signal)=>f.perform('use_login',ctx,signal,dest,undefined,job);
  assert.equal(await use(),'noConnection');
  assert.equal(await use(account),'denied');
  assert.equal(await f.perform('use_login',{...ctx,mode:'rpc'},undefined,undefined,undefined,job),'tui');
  assert.deepEqual(calls,[]);
  assert.equal(await f.perform('ssh',ctx,undefined,account),'connected');
  assert.equal(await use(undefined,AbortSignal.abort()),'cancelled');
  assert.equal(await use(),'loginSent');
  connected=false;
  assert.equal(await use(),'noConnection');
  assert.deepEqual(calls,['status','list','ssh','use_login']);
});

test('only a fixed remote stream connector over the selected master is possible',()=>{
  const args=clientArgs('/private/mux',job.socketPath);
  for(const arg of ['-T','-oBatchMode=yes','-oProxyCommand=/usr/bin/false','-oIdentityAgent=none','-oForwardAgent=no']) assert.ok(args.includes(arg));
  assert.equal(args[args.indexOf('-S')+1],'/private/mux');
  assert.equal(args.at(-2),'session');
  assert.equal(args.at(-1),"test -S '/run/demo/terminal.sock' && exec /usr/bin/socat STDIO 'UNIX-CONNECT:/run/demo/terminal.sock'");
  for(const path of ['relative','/tmp/../file','//host','/./file','/x;id','/x,y','/x\n','/x$(id)',"/x'y",'/x:1','/'+ 'a'.repeat(107)]) {
    assert.throws(()=>clientArgs('/private/mux',path),/metadata/);
  }
});

function fixture(options={}) {
  const calls=[],writes=[],reviews=[];
  let liveCount=0;
  const session={
    account,vault:'Example vault',
    live(){if(++liveCount===options.disconnect) throw new Refused('noConnection');},
    async approve(message) {
      calls.push('review');reviews.push(message);
      if(options.cancel) throw new Refused('cancelled');
    },
    async withPassword(_job,consume){
      calls.push('lookup');
      await consume(options.secret ?? sample);
    },
    open(path) {
      assert.equal(path,job.socketPath);
      calls.push('open');
      return {
        async expect(){calls.push('expect');},
        send(value){writes.push(value);},
        async quiet(){if(options.echo)throw new Refused('loginPrompt');},
        async submit(value){writes.push(value); if(options.drop)throw new Error(sample);},
        close(){calls.push('close');},
      };
    },
  };
  return {calls,writes,reviews,session};
}

test('exact local review precedes lookup; no hidden fields or extra commands',async()=>{
  for(const extra of [{command:'true'},{password:'fake'},{target:account},{username:'-demo'},
    {title:'Title\nX'},{loginHost:'untrusted login: '},{socketPath:'/tmp/a,exec'}]){
    const f=fixture();
    assert.equal(await useLogin({...job,...extra},f.session),'metadata');
    assert.deepEqual(f.calls,[]);
  }
  const denied=fixture({cancel:true});
  assert.equal(await useLogin(job,denied.session),'cancelled');
  assert.deepEqual(denied.calls,['review']);
  const f=fixture();
  assert.equal(await useLogin(job,f.session),'loginSent');
  assert.deepEqual(f.calls,['review','lookup','open','expect','expect','close']);
  for(const value of [account,'Example vault',...Object.values(job)]) assert.ok(f.reviews[0].includes(value));
  assert.ok(!f.reviews[0].includes(sample));
  assert.deepEqual(f.writes,['demo\r','x\x15',sample]);
});

test('disconnect, echo, unsafe secrets and uncertain writes never cause a retry',async()=>{
  for(const options of [{disconnect:1},{disconnect:2},{disconnect:3},{disconnect:4},{disconnect:5},
    {echo:true},{secret:'line\nbreak'},{secret:'\x1b[2J'},{secret:''},{secret:'abc\r'},{secret:' '.repeat(5)}]){
    const f=fixture(options);
    assert.ok(['noConnection','loginPrompt','lookup'].includes(await useLogin(job,f.session)));
    assert.ok(!f.writes.includes(sample));
    assert.ok(f.writes.length<3);
    if(f.calls.includes('open')) assert.equal(f.calls.at(-1),'close');
  }
  const f=fixture({drop:true});
  assert.equal(await useLogin(job,f.session),'loginUncertain');
  assert.equal(f.writes.filter(s=>s===sample).length,1);
  assert.equal(f.calls.at(-1),'close');
});

test('Viewer resolves only one exact login and checks the account and item again',async()=>{
  for(const mode of ['ok','duplicate','wrongType','case','missing','changed','renamed','wrongShare','truncated']){
    let consumed=0,reads=0,lists=0;
    const reader=loginReader(async (file,args,opts)=>{
      assert.equal(file,'mock-cli');
      assert.ok(!JSON.stringify({args,opts}).includes(sample));
      assert.equal(args[args.indexOf('--share-id')+1],'scope');
      if(args[1]==='list'){
        lists++;
        const item={item_id:'item1',title:mode==='case'?job.title.toUpperCase():job.title,share_id:mode==='wrongShare'?'other':'scope'};
        if(lists===3 && mode==='renamed')item.item_id='item2';
        const empty=mode==='missing'||(mode==='wrongType'&&args.includes('--filter-type'));
        return JSON.stringify({items:empty?[]:mode==='duplicate'?[item,item]:[item],has_more:mode==='truncated'});
      }
      assert.equal(args[1],'view');
      assert.equal(args[args.indexOf('--item-id')+1],'item1');
      if(args[args.indexOf('--field')+1]==='password')return sample+'\n';
      return (++reads===2&&mode==='changed'?'other':job.username)+'\n';
    },'mock-cli',{},'scope');
    const attempt=reader(job,async value=>{consumed++;assert.equal(value,sample);});
    if(mode==='ok')assert.equal(await attempt,undefined);
    else await assert.rejects(attempt,/lookup/);
    assert.equal(consumed,mode==='ok'?1:0);
  }
});

function wire(mode){
  const abort=new AbortController();
  const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),
    stderr:new PassThrough(),exitCode:null,kill(){this.killed=true;}});
  const writes=[];
  const terminal=privateTerminal(child,abort.signal);
  child.stdin.on('data',bytes=>{
    const value=bytes.toString();
    writes.push(value);
    if(value==='\x15\r') {
      child.stdout.write(mode==='wrong'?'other login: ':mode==='noise'?'Banner\nnode-7 login: ':'node-7 login: ');
    } else if(value==='demo\r'){
      child.stdout.write('demo\r\r');
      setTimeout(()=>child.stdout.write('\nPassword: '+(mode==='extra'?'Password: ':'')),45);
    } else if(value==='x\x15'){
      if(mode==='echo')setTimeout(()=>child.stdout.write('x'),60);
      if(mode==='abort')abort.abort();
    } else child.stdout.write('Untrusted shell output: '+sample);
  });
  return {terminal,child,writes};
}

test('real bridge pipes: one review on the live master, no raw login or terminal data on stdout', {timeout:10000},async t=>{
  const dir=mkdtempSync(join(tmpdir(),'login-bridge-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const session='a'.repeat(32);
  mkdirSync(join(dir,'pi-proton-pass-'+session),{mode:0o700});
  const config=join(dir,'config.json');
  writeFileSync(config,JSON.stringify({vault:'Example',pins:[]}),{mode:0o600});
  const fixture=fileURLToPath(new URL('./fixtures/login-bridge.mjs',import.meta.url));
  const child=spawn(process.execPath,[fixture,config],{
    stdio:['pipe','pipe','pipe','pipe'],env:{PATH:'/usr/bin:/bin',HOME:dir},cwd:dir,timeout:8000,
  });
  const closed=once(child,'close');
  t.after(()=>child.kill());
  let errors='',reviews=0;
  child.stderr.on('data',data=>errors+=data);
  serveDialogs(child.stdio[3],async q=>{
    reviews++;
    assert.equal(q.kind,'approve');
    assert.ok(q.message.includes(account) && q.message.includes(job.socketPath));
    assert.ok(!q.message.includes('fixture-private-only'));
    return Buffer.alloc(0);
  },new AbortController().signal);
  const output=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const fp='SHA256:'+createHash('sha256').update('abc').digest('base64url').replaceAll('-','+').replaceAll('_','/');
  child.stdin.write(JSON.stringify({action:'ssh',session,target:'ops@host.example.test',port:22,fp})+'\n');
  const first=JSON.parse((await output.next()).value);
  assert.equal(first.code,'connected');
  assert.deepEqual(Object.keys(first),['code','profile']);
  child.stdin.write(JSON.stringify({...job,extra:true})+'\n');
  assert.equal((await output.next()).value,'{"code":"metadata"}');
  child.stdin.write(JSON.stringify(job)+'\n');
  assert.equal((await output.next()).value,'{"code":"loginSent"}');
  child.stdin.end();
  assert.ok((await output.next()).done);
  assert.equal((await closed)[0],0,errors);
  assert.equal(errors,'');
  assert.equal(reviews,1);
});

test('private byte stream: fragmented username, extra prompt, echo and abort; no shell output returned',async()=>{
  await Promise.all(['ok','wrong','noise','extra','echo','abort'].map(async mode=>{
    const {terminal,child,writes}=wire(mode);
    const f=fixture();
    f.session.open=()=>terminal;
    const result=await useLogin(job,f.session);
    assert.equal(result,mode==='ok'?'loginSent':mode==='abort'?'loginStopped':'loginPrompt');
    assert.equal(writes.filter(s=>s.includes(sample)).length,mode==='ok'?1:0);
    if(mode==='ok')assert.equal(writes.at(-1),sample+'\r');
    assert.ok(child.killed);
    assert.ok(!JSON.stringify({result,reviews:f.reviews}).includes(sample));
  }));
});
