import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createItem, itemForm } from '../items.ts';
import { Refused } from '../policy.ts';
import { workflow } from '../workflow.ts';

const actions = ['save_login','save_secret','save_note'];
const secret = '  synthetic-π-"$|`\\  ';
const title = 'Private fixture';
const note = 'First line\nSecond line\n';
const env = {PROTON_PASS_SESSION_DIR:'/fixture/session'};
const cli = '/fixture/pass-cli';
const form = (...fields) => fields.join('\x1f') + '\n';
const replies = {
  save_login:form(title,'fixture-user','https://example.test/',secret),
  save_secret:form(title,secret),
  save_note:form(title,note),
};

for (const mac of [false,true]) test(`${mac ? 'macOS' : 'Linux'} keeps all item fields inside the form and CLI stdin`, async () => {
  for (const action of actions) {
    const calls = [];
    const run = async (file,args,opts) => {
      calls.push({file,args,opts});
      if (file !== cli) return replies[action];
      if (args.includes('--get-template')) return JSON.stringify({title:'',note:''});
      return 'SENSITIVE CLI OUTPUT';
    };
    assert.equal(await createItem(action,mac,run,cli,env,'vault-id'),undefined);
    const ui = calls.find(c => c.file !== cli);
    assert.equal(ui.file, mac ? '/usr/bin/osascript' : '/usr/bin/zenity');
    assert.equal(ui.opts.error,'cancelled');
    if (action !== 'save_note') assert(ui.args.join(' ').includes(mac ? 'with hidden answer' : '--add-password='));
    const write = calls.at(-1);
    assert.deepEqual(write.args,['item','create',action === 'save_note' ? 'note' : 'login','--share-id','vault-id','--from-template','-']);
    assert.deepEqual(write.opts.env,env);
    assert.equal(write.opts.error,'itemWrite');
    const input = JSON.parse(write.opts.input);
    if (action === 'save_note') assert.deepEqual(input,{title,note});
    if (action === 'save_secret') assert.deepEqual(input,{title,password:secret,urls:[]});
    if (action === 'save_login') assert.deepEqual(input,{title,username:'fixture-user',password:secret,urls:['https://example.test/']});
    for (const {args,opts} of calls) {
      for (const value of [title,secret,note,'fixture-user','example.test']) {
        assert(!args.join(' ').includes(value));
        assert(!Object.values(opts.env ?? {}).join(' ').includes(value));
      }
    }
  }
});

test('invalid forms, cancelled input and unsupported templates never issue a write', async () => {
  let writes = 0;
  for (const [action,reply,reason] of [
    ['save_login',form('','user','',secret),/itemInput/],
    ['save_login',form(title,'user','https://user:test@example.test',secret),/itemInput/],
    ['save_login',form(title,'user','',''),/itemInput/],
    ['save_secret',form(title,'a\x1fb'),/itemInput/],
    ['save_secret',form(title,'first\nsecond'),/itemInput/],
    ['save_secret',null,/cancelled/],
    ['save_note',null,/itemTemplate/],
  ]) {
    const run = async (file,args) => {
      if (args.includes('--get-template')) return '{"title":""}';
      if (file === cli) writes++;
      if (reply === null) throw new Refused('cancelled');
      return reply;
    };
    await assert.rejects(createItem(action,false,run,cli,env,'vault-id'),reason);
  }
  assert.equal(writes,0);
});

test('Pi initiates an action only; no TUI item data, viewer session or SSH access is needed', async () => {
  const calls = [];
  const ctx = {mode:'tui',hasUI:true,ui:{}};
  const runner = workflow(async req => { calls.push(req); return {code:'saved'}; }, () => false);
  for (const action of actions) {
    assert.equal(await runner.perform(action,ctx,undefined,'user@host'),'denied');
    assert.equal(await runner.perform(action,{...ctx,mode:'rpc'}),'tui');
    assert.equal(await runner.perform(action,ctx),'saved');
  }
  assert.deepEqual(calls, actions.map(action => ({action})));
  const failed = workflow(async () => { throw new Error(secret); }, () => false);
  assert.equal(await failed.perform('save_login',ctx),'failed');
});

test('macOS can compile item dialogs without opening them', {skip:process.platform !== 'darwin'}, async t => {
  const dir = mkdtempSync(join(tmpdir(),'pass-dialog-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  for (const action of actions) {
    await itemForm(true, async (_,args) => {
      execFileSync('/usr/bin/osacompile',['-o',join(dir,`${action}.scpt`),'-e',args[1]],{timeout:10000});
      return replies[action];
    },action);
  }
});
