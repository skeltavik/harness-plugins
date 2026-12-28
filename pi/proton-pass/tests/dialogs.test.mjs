import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {visibleWidth} from '@earendil-works/pi-tui';
import {prompt} from '../prompt.ts';
import {serveDialogs} from '../dialogs.ts';

const paste = s => '\x1b[200~'+s+'\x1b[201~';
const fixture = {vault:'Demo'};
const secret = 'Synthetic-Ω-only';
const theme = {fg:(_,s)=>s,bg:(_,s)=>s,bold:s=>s};
const approve = {kind:'approve',message:'Generate and store a NEW login (no overwrite)\nVault: Demo\nTitle: Example service\nUsername: demo\nWebsite: none\nPolicy: {"length":32}'};

function harness(request) {
  let component, options;
  const abort = new AbortController();
  const tui = {terminal:{rows:30},requestRender(){}};
  const ctx = {mode:'tui',hasUI:true,ui:{custom:(make,opts)=>new Promise(resolve=>{
    options=opts;
    component=make(tui,theme,{},value=>{
      assert.equal(typeof value,'boolean');
      resolve(value);
    });
  })}};
  const result=prompt(ctx,request,abort.signal);
  const render=(width=84)=>{
    const rows=component.render(width);
    assert.ok(rows.every(row=>visibleWidth(row)<=width));
    return rows.join('\n');
  };
  const key=(...keys)=>{ for(const k of keys) component.handleInput(k); };
  assert.equal(options.overlay,true);
  assert(!JSON.stringify(options).includes(secret));
  return {render,key,result,abort,tui,component};
}

test('review is complete, escapes terminal controls, defaults to cancel and blocks invisible approval',async()=>{
  for(const key of ['\r','\x03','\x1b']) {
    const h=harness(approve);
    assert.match(h.render(),/Example service/);
    h.key(key);
    assert.equal(await h.result,undefined);
  }
  const h=harness({...approve,message:approve.message+'\nBad: \x1b[2J\u202e'});
  h.key('\x1b[C','\r');
  assert.match(h.render(31),/Resize/);
  h.key('\x1b[C','\r');
  h.tui.terminal.rows=4;
  assert.match(h.render(),/Resize/);
  h.key('\x1b[C','\r');
  h.tui.terminal.rows=30;
  assert.doesNotMatch(h.render(),/[\x1b\u202e]/);
  h.key('\x1b[C');h.render();h.key('\r');
  assert.deepEqual(await h.result,Buffer.alloc(0));
});

test('tokens stay masked across paste, unicode backspace and rapid input; storage requires opt-in',async()=>{
  for (const kind of ['editor','viewer']) {
    const h=harness({...fixture,kind});
    h.render();h.key(paste(secret+'😀'),'\x7f','a','b');
    assert.doesNotMatch(h.render(),/Synthetic|Ω|😀/);
    h.key('\r');
    assert.equal((await h.result).toString(),secret+'ab'+(kind==='editor'?'\x1fSession only':''));
  }
  const h=harness({...fixture,kind:'editor'});
  h.render();h.key('\x12'); assert.match(h.render(),/\[x\]/);
  h.key(paste(secret),'\r');
  assert.equal((await h.result).toString(),secret+'\x1fRemember');
});

test('private fields, optional blanks, multi-line notes and cancellation never enter the editor',async()=>{
  for (const kind of ['save_login','save_secret','save_note']) {
    const h=harness({...fixture,kind});
    h.render();h.key(paste('Example'),'\r');
    if(kind==='save_login') h.key('\t','\t');
    h.key(paste(secret));
    if(kind==='save_note') h.key('\n',paste('second\r\nthird'));
    const output=h.render();
    assert.match(output,/Example/);
    assert.doesNotMatch(output,/Synthetic|second|third/);
    h.key('\r');
    assert.deepEqual((await h.result).toString().split('\x1f'),['Example',...(kind==='save_login'?['','']:[]),
      secret+(kind==='save_note'?'\nsecond\nthird':'')]);
  }
  for(const bad of ['one\ntwo','\x00','\x1f','\x1b[2J','a'.repeat(65536)]){
    const h=harness({...fixture,kind:'viewer'});
    h.render();h.key(paste(bad),'\r');
    assert.match(h.render(),/Invalid/);
    h.key('\x15',paste(secret));
    assert.doesNotMatch(h.render(),/Invalid|Synthetic/);
    h.abort.abort();
    assert.equal(await h.result,undefined);
  }
  for(const mode of ['rpc','print','json']) assert.equal(await prompt({mode,hasUI:true},approve,new AbortController().signal),undefined);
});

test('real private pipe: multiple requests, empty approval, cancellation, errors and no private stdout', {timeout:10000}, async()=>{
  const url = new URL('../dialogs.ts',import.meta.url);
  const script = [
    'import {privateDialogs} from '+JSON.stringify(url.href),
    'const channel=privateDialogs(new AbortController().signal)',
    'try {',
    'const a=await channel.ask({kind:"approve",message:"Demo"})',
    'const b=await channel.ask({kind:"editor",vault:"Demo"})',
    'if(a.length!==1||a[0]!==""||b.length!==2||b[0].length!==32000||b[1]!=="Session only")process.exitCode=2',
    'for (const kind of ["viewer","save_secret"]) {',
    'try {await channel.ask({kind,vault:"Demo"});process.exitCode=3} catch(e){console.log(e.code)}',
    '} } finally {channel.close()}',
  ].join(';\n');
  const child=spawn(process.execPath,['--input-type=module','-e',script],{
    stdio:['ignore','pipe','pipe','pipe'],env:{PATH:'/usr/bin:/bin'},timeout:8000});
  let stdout='',stderr='';
  child.stdout.on('data',b=>stdout+=b);
  child.stderr.on('data',b=>stderr+=b);
  const input=Buffer.from('x'.repeat(32000)+'\x1fSession only');
  serveDialogs(child.stdio[3],async q=>{
    if(q.kind==='approve')return Buffer.alloc(0);
    if(q.kind==='editor')return input;
    if(q.kind==='viewer')return;
    throw new Error('never return this');
  },new AbortController().signal);
  const [code]=await once(child,'close');
  assert.equal(code,0,stderr);
  assert.equal(stdout,'cancelled\ndialog\n');
  assert(!stderr);
  assert(input.every(v=>v===0));
});

test('TUI API profile choice must come from the offered aliases', async () => {
  const signal = new AbortController().signal;
  const dialog = {kind:'api_profile',options:['local','cloud']};
  for (const choice of ['cloud','unknown',undefined]) {
    const ctx = {mode:'tui',hasUI:true,ui:{select:async () => choice}};
    const result = await prompt(ctx,dialog,signal);
    assert.equal(result?.toString(),choice === 'cloud' ? 'cloud' : undefined);
  }
});

test('item type confirmation shows the selected profile, title and vault; Enter alone cancels',async()=>{
  const h=harness({kind:'api_item_type',vault:'Demo',title:'Example title',profile:'home'});
  const text=h.render();
  for(const field of ['Demo','Example title','home']) assert.ok(text.includes(field));
  h.key('\r');
  assert.equal(await h.result,undefined);
});
