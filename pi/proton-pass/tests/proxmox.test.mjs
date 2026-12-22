import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { broker } from '../proxmox.ts';
import { inspectVM, muxArgs, privateStream } from '../serial.ts';
import { Refused } from '../policy.ts';

const uuid = '01234567-89ab-cdef-0123-456789abcdef';
const base = {vmid:123,name:'backup-vm',username:'root',title:'VM login'};
const initial = {...base,operation:'provision'};
const run = {...base,operation:'run',command:"test -d '/var/lib'"};
const oldValue = 'fixture-old-only';
const newValue = 'fixture-new-only';

test('inspect the selected VM on the existing SSH master only; require exact identity and serial0', async () => {
  const config = `status: running\n88:99\nserial0: socket\nname: ${base.name}\nsmbios1: uuid=${uuid}\n`;
  const args = muxArgs('/private/mux','command');
  assert.ok(args.includes('-oProxyCommand=/usr/bin/false') && args.includes('-oControlMaster=no'));
  assert.deepEqual(args.slice(-3),['--','session','command']);
  assert.deepEqual(await inspectVM(async (file,args)=>{
    assert.equal(file,'/usr/bin/ssh');
    assert(!args.join(' ').includes(base.name));
    assert.ok(args.at(-1).includes('qm config 123 --current 1'));
    return config;
  },'/private/mux',base),{uuid,instance:'88:99'});
  for (const bad of [config.replace('running','stopped'),config.replace('socket','/dev/tty'),
    config.replace(base.name,'other'),config.replace('uuid=','other='),config+'lock: migrate\n',config+'name: misleading\n']) {
    await assert.rejects(inspectVM(async()=>bad,'/private/mux',base),/vm/);
  }
  await assert.rejects(inspectVM(async()=>config,'/private/mux',{...base,uuid:uuid.replace('0','1')}),/vm/);
});

function fixture(opts={}) {
  const state={writes:0,opened:0,closed:0,inspections:0,reads:0,approvals:[],sent:[],secretSubmissions:0};
  const abort = new AbortController();
  let nonce;
  const responses=[
    ...(opts.auth ? ['\nbackup-vm login: ','root\nPassword: ','\nroot@backup-vm:~# '] : ['\x07\nroot@backup-vm:~# ']),
    ' stty -echo\nroot@backup-vm:~# ', 'READY','OK',
  ];
  const serial={
    async expect(expected) {
      let value = responses.shift();
      if (value === 'READY' || value === 'OK') value = nonce+':'+value+'\n';
      if (opts.replace && opts.replace[0]===value) value=opts.replace[1];
      if (!expected.includes(value)) throw new Error('untrusted serial bytes');
    },
    async quiet(){ if(opts.echo && state.sent.at(-1)==='x\x15') throw new Error('echo'); },
    send(line){
      if (line.startsWith('exec /bin/bash')) {
        nonce=line.match(/([a-f0-9]{32}):READY/)[1];
        if (line.includes(oldValue)||line.includes(newValue)) throw new Error('password in command');
      }
      if (line.includes(newValue)||line.includes(oldValue)) state.secretSubmissions++;
      state.sent.push(line);
    },
    close(){state.closed++;},
  };
  const deps={
    endpoint:'operator@hypervisor:22',vault:'AI Agent',signal:abort.signal,
    async inspect(vm){
      state.inspections++;
      if(vm.name!==base.name) throw new Refused('vm');
      return {uuid,instance:opts.mismatch===state.inspections?'replacement':'original'};
    },
    open(){state.opened++;return serial;},
    async approve(message){
      state.approvals.push(message);
      if(opts.cancel)throw new Refused('cancelled');
      if(opts.abort)abort.abort();
    },
    async create(){state.writes++; if(opts.writeError)throw new Refused(opts.writeError);return {id:'new',password:newValue};},
    async resolve(){state.reads++;return {id:'old',password:state.reads===2 && opts.changed ? 'replacement':oldValue};},
  };
  return {state,invoke:job=>broker(job,deps)};
}

test('authorization binds the exact master, VM, credential and operation; only stdin receives the credential',async()=>{
  const f=fixture();
  assert.equal(await f.invoke(initial),'provisioned');
  assert.equal(f.state.writes,1);
  assert.equal(f.state.closed,1);
  assert.equal(f.state.secretSubmissions,1);
  assert.ok(f.state.sent.includes('root:'+newValue+'\r'));
  const g=fixture({auth:true});
  assert.equal(await g.invoke(run),'guestDone');
  assert.equal(g.state.writes,0);
  assert.equal(g.state.secretSubmissions,1);
  const [dialog]=g.state.approvals;
  for (const value of ['operator@hypervisor:22',uuid,base.name,String(base.vmid),base.username,base.title,run.command]) assert.ok(dialog.includes(value));
  assert(!dialog.includes(oldValue));
  assert(g.state.sent.includes(oldValue+'\r'));
  const h=fixture({auth:true});
  assert.equal(await h.invoke({...base,operation:'rotate',nextTitle:'New login'}),'provisioned');
  assert.equal(h.state.secretSubmissions,2);
  assert.equal(h.state.writes,1);
  const recovery=fixture();
  assert.equal(await recovery.invoke({...base,operation:'apply'}),'provisioned');
  assert.equal(recovery.state.writes,0);
  assert(recovery.state.sent.includes('root:'+oldValue+'\r'));
});

test('denied or changed operation, credential or destination stops before use',async()=>{
  for(const [opts,job,status] of [
    [{cancel:true},initial,'cancelled'],[{abort:true},initial,'cancelled'],[{mismatch:2},initial,'vm'],
    [{changed:true},run,'account'],[{}, {...initial,name:'other'},'vm'],
    [{}, {...initial,vmid:'123;false'},'metadata'],[{}, {...initial,command:'ignored'},'metadata'],
    [{}, {...initial,password:'not-accepted'},'metadata'],[{}, {...run,command:'a\nb'},'metadata'],
  ]) {
    const f=fixture(opts);
    assert.equal(await f.invoke(job),status);
    assert.equal(f.state.opened,0);
    assert.equal(f.state.writes,0);
  }
});

test('retain the new login on interruption, identity drift or an unexpected provisioning prompt',async()=>{
  for(const opts of [{mismatch:3},{mismatch:4},{replace:['\x07\nroot@backup-vm:~# ','Password: ']}]) {
    const f=fixture(opts);
    assert.equal(await f.invoke(initial),'retained');
    assert.equal(f.state.writes,1);
    assert.equal(f.state.secretSubmissions,0);
  }
  for(const writeError of ['duplicate','itemWrite']) {
    const f=fixture({writeError});
    assert.equal(await f.invoke(initial),writeError);
    assert.equal(f.state.writes,1);
    assert.equal(f.state.opened,0);
  }
});

test('ambiguous prompts, echo and failed authentication never trigger retries',async()=>{
  for(const opts of [{echo:true},{mismatch:4},{replace:['root\nPassword: ','root\nPassword: Password: ']},
    {replace:['\nbackup-vm login: ','other login: ']},{replace:['\nroot@backup-vm:~# ','Login incorrect\n']}]) {
    const f=fixture({...opts,auth:true});
    assert.equal(await f.invoke(run),'consoleState');
    assert.equal(f.state.secretSubmissions,opts.replace?.[1].startsWith('Login incorrect')?1:0);
    assert.equal(f.state.closed,1);
  }
});

test('private stream handles split CRLF, rejects extra bytes and closes on timeouts or cancellation',async()=>{
  const abort = new AbortController();
  const child=Object.assign(new EventEmitter(),{stdout:new PassThrough(),stderr:new PassThrough(),stdin:new PassThrough(),exitCode:null,kill(){this.killed=true;}});
  const stream=privateStream(child,abort.signal);
  child.stdout.write('root\r');
  setTimeout(()=>child.stdout.write('\nPassword: '),15);
  await stream.expect(['root\nPassword: ']);
  await assert.rejects(stream.expect(['prompt'],35),/consoleState/);
  child.stdout.write('Password: ');
  setTimeout(()=>child.stdout.write('unexpected'),20);
  await assert.rejects(stream.expect(['Password: ']),/consoleState/);
  assert.throws(()=>stream.send('test'),/consoleState/);
  abort.abort();
  assert.ok(child.killed);
});
