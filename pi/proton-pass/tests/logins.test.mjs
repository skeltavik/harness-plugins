import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generatePassword, validateLogin, vaultLogins } from '../logins.ts';
import { Refused, verifyVault } from '../policy.ts';
import { scopedSession } from '../sessions.ts';
import { desktop } from '../desktop.ts';

const metadata = {title:'Example server',username:'root',website:'https://example.test/'};
const scratch = t => {
  const dir = mkdtempSync(join(tmpdir(),'pass-test-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return dir;
};

test('random passwords meet the selected classes, lengths and minimum strength', () => {
  const all = new Set(Array.from({length:64}, () => generatePassword()));
  assert.equal(all.size,64);
  for (const password of all) {
    assert.ok(password.length === 32 && [/[a-z]/,/[A-Z]/,/\d/,/[^a-zA-Z0-9]/].every(r=>r.test(password)));
    assert.ok(!/[:\s\x00-\x1f]/.test(password));
  }
  assert.ok(/^\d{50}$/.test(generatePassword({length:50,lowercase:false,uppercase:false,symbols:false})));
  for (const policy of [{length:1},{length:129},{length:20.5},{length:16,symbols:false},
    {digits:false,lowercase:false,uppercase:false,symbols:false},{password:'bogus'},{symbols:'yes'},null]) {
    assert.throws(()=>generatePassword(policy),/policy/);
  }
  for (const extra of [{username:'u\nroot'},{password:'not accepted'},{title:'\x1b[2J'},
    {website:'https://user:test@example.test'},{website:'https://example.test/?token=fixture'}]) {
    assert.throws(()=>validateLogin({...metadata,...extra}),/metadata/);
  }
});

function vault(t) {
  const state = {items:[], writes:0, uncertain:false, mismatch:false};
  const calls = [];
  const service = vaultLogins(async (file,args,opts) => {
    calls.push({file,args,env:opts.env});
    assert.equal(args[args.indexOf('--share-id')+1],'grant');
    if (args[1] === 'list') return JSON.stringify({items:state.items.map(({id,title})=>({item_id:id,title}))});
    if (args[1] === 'create') {
      assert.deepEqual(args,['item','create','login','--share-id','grant','--from-template','-']);
      state.writes++;
      state.items.push({id:'i1',...JSON.parse(opts.input)});
      if (state.uncertain) throw new Error('simulated private CLI error');
      return 'ignored private data';
    }
    assert.equal(args[1],'view');
    const item = state.items.find(v => v.id === args[args.indexOf('--item-id')+1]);
    const field = args[args.indexOf('--field')+1];
    return (state.mismatch && field === 'password' ? 'mismatch' : item[field]) + '\n';
  },'pass-cli',{PATH:'/usr/bin'},'grant',scratch(t));
  return {state,service,calls};
}

test('password is only on stdin and verified before release; no overwrite, even with case variants', async t => {
  const {state,service,calls} = vault(t);
  const result = await service.create(metadata);
  assert.ok(result.password === state.items[0].password && result.password.length === 32);
  assert.ok(!JSON.stringify(calls).includes(result.password));
  assert.deepEqual(state.items[0].urls,[metadata.website]);
  await assert.rejects(service.create({...metadata,title:'EXAMPLE SERVER'}),/duplicate/);
  await assert.rejects(service.resolve({...metadata,username:'other'}),/account/);
  state.items.push({...state.items[0],id:'i2'});
  await assert.rejects(service.resolve(metadata),/duplicate/);
  assert.equal(state.writes,1);
});

test('uncertain writes, verification failure and concurrent attempts do not cause retries or deletes',async t=>{
  for (const failure of ['uncertain','mismatch']) {
    const {state,service} = vault(t);
    state[failure] = true;
    await assert.rejects(service.create(metadata),/itemWrite/);
    assert.equal(state.items.length,1);
    assert.equal(state.writes,1);
  }
  const {service,state} = vault(t);
  const [a,b] = await Promise.allSettled([service.create(metadata),service.create(metadata)]);
  assert.equal(a.status,'fulfilled');
  assert.equal(b.reason.code,'busy');
  assert.equal(state.writes,1);
});

test('reject Personal, excessive, wrong-vault and wrong-role grants',()=>{
  const grant = {id:'id',name:'AI Agent',share_role:'Editor',share_type:'Vault'};
  for (const name of ['Personal','personal',' PERSONAL ']) assert.throws(()=>verifyVault([{...grant,name}],name,true),/scope/);
  for (const change of [{name:'Other'},{is_personal:true},{share_type:'Item'},{share_role:'Viewer'}]) {
    assert.throws(()=>verifyVault([{...grant,...change}],'AI Agent',true),/scope/);
  }
  assert.throws(()=>verifyVault([grant,grant],'AI Agent',true),/scope/);
});

test('macOS can compile the Editor and approval prompts without displaying them', {skip:process.platform!=='darwin'}, async t=>{
  const dir=scratch(t);
  let count=0;
  const ui=desktop(true,async(_,args)=>{
    execFileSync('/usr/bin/osacompile',['-o',join(dir,`prompt-${++count}.scpt`),'-e',args[1]],{timeout:10000});
    return 'Session only\nfixture\n';
  },true);
  await ui.editorToken();
  await ui.approve('fixture');
});

for (const mac of [false,true]) test(`${mac?'Keychain':'Secret Service'}: Editor is opt-in and separate; renew only a validated role`,async t=>{
  const dir = scratch(t);
  let remember=false, expired=false, wrong=false, prompts=0, stores=0, logins=0, cleared=0;
  const token = 'pst_synthetic::editor';
  const run = async (file,args,opts={})=>{
    assert.ok(!args.join(' ').includes(token));
    if (file === 'pass-cli') {
      if (args[0]==='login') {
        assert.ok(opts.env.PROTON_PASS_PERSONAL_ACCESS_TOKEN===token);
        expired=false;logins++;return '';
      }
      assert.ok(!opts.env.PROTON_PASS_PERSONAL_ACCESS_TOKEN);
      if (args[0]==='info') {
        if (expired) throw new Refused('session');
        return JSON.stringify({id:'N/A',personal_access_token_name:'[Agent] pi-proton-pass-create'});
      }
      if (args[0]==='share') return JSON.stringify({shares:[{name:'AI Agent',id:'id',share_role:wrong?'Viewer':'Editor'}]});
      if (args[0]==='logout') return '';
      assert.fail('unexpected CLI action');
    }
    if (file.endsWith('zenity') || file.endsWith('osascript')) {
      prompts++;
      const button=remember?'Remember':'Session only';
      return mac ? button+'\n'+token+'\n' : token+'\x1f'+button+'\n';
    }
    assert.ok((args.join(' ')+(args[0]==='-i'?opts.input:'')).includes('editor'));
    if (['lookup','find-generic-password'].includes(args[0])) {
      if (!stores) throw new Refused('missing');
      return token;
    }
    if (['clear','delete-generic-password'].includes(args[0])) cleared++;
    if (['store','-i'].includes(args[0])) stores++;
    return '';
  };
  const role = editor=>scopedSession(editor,dir,'fixture','AI Agent',{},mac,run,()=> 'pass-cli');
  const viewer = role(false), editor = role(true);
  assert.notEqual(viewer.env.PROTON_PASS_SESSION_DIR,editor.env.PROTON_PASS_SESSION_DIR);
  assert.equal(await editor.ensure(),'id');
  assert.equal(stores,0);
  await editor.logout();
  remember=true;
  await editor.ensure();
  assert.equal(stores,1);
  expired=true;
  await editor.ensure();
  assert.equal(prompts,2);
  assert.equal(logins,3);
  wrong=true;
  await assert.rejects(editor.ensure(),/scope/);
  assert.equal(logins,3);
  await editor.logout(true);
  assert.equal(cleared,1);
  assert(!existsSync(editor.env.PROTON_PASS_SESSION_DIR));
  assert(!existsSync(viewer.env.PROTON_PASS_SESSION_DIR));
  const calls=[];
  for (const editorRole of [false,true]) await desktop(mac,async (_,args)=>{calls.push(args);return '';},editorRole).lookup();
  assert.notDeepEqual(...calls);
});
