import { test } from 'node:test';
import assert from 'node:assert/strict';
import { identifyApiItem } from '../api-keys.ts';
import { identifyApiItemType, diagnoseApiItem, loginReader } from '../logins.ts';
import { itemTypeText } from '../item-types.ts';
import { messages, workflow } from '../workflow.ts';
import { Refused } from '../policy.ts';

const sample = {id:'item-id',share_id:'fixture',title:'Fixture key',item_type:'custom'};
const config = {vault:'Demo',apiKeys:new Map([['home',{name:'home',title:sample.title}]])};
const kinds = {login:'itemLogin', note:'itemNote',alias:'itemAlias',credit_card:'itemCreditCard',
  identity:'itemIdentity',ssh_key:'itemSshKey',wifi:'itemWifi',custom:'itemCustom'};

async function lookup(data) {
  const calls = [];
  const cli = async (_file,args) => {
    calls.push(args);
    if (data instanceof Error) throw data;
    return JSON.stringify(data);
  };
  const answer = await identifyApiItemType(cli,'fixture',{},'fixture',sample.title);
  assert.deepEqual(calls,[['item','list','--share-id','fixture','--filter-state','active','--output','json']]);
  return answer;
}

test('all documented item_type values are identified with one metadata request and fixed localized results',async () => {
  for (const [kind,expected] of Object.entries(kinds)) {
    const code = await lookup({items:[{...sample,title:'Other',id:'other'},{...sample,item_type:kind}]});
    assert.equal(code,expected);
    for (const locale of ['en-US','nl-BE','ar']) {
      const text = itemTypeText(locale).results[code];
      assert.ok(text.includes(`(${kind})`));
      assert.ok(!text.includes(sample.title));
    }
  }
  assert.notEqual(itemTypeText('nl').review.typeQuestion,itemTypeText('en').review.typeQuestion);
});

test('no guess or disclosure on missing, conflicting, malformed or unsupported metadata',async () => {
  for (const [data,expected] of [
    [{items:[]},'apiDiagMissing'],
    [{items:[sample,{...sample,id:'other',title:' FIXTURE KEY '}]},'apiDiagDuplicate'],
    [{items:[{...sample,title:'fixture key'}]},'apiDiagTitle'],
    [{items:[{...sample,share_id:'different'}]},'apiDiagList'],
    [{items:[sample],has_more:true},'apiDiagList'],
    [{items:[sample],next_page:'next'},'apiDiagList'],
    [new Error('not-for-output'),'apiDiagList'],
    ...[undefined,null,'__proto__','constructor','not-for-output','api_key',{login:'not-for-output'}].map(item_type =>
      [{items:[{...sample,item_type,content:{login:'not-for-output'}}]},'itemTypeUnknown']),
  ]) {
    const code = await lookup(data);
    assert.equal(code,expected);
    assert.ok(!messages[code].includes('not-for-output'));
  }
});

test('identify requires a private profile selection and an independent one-time approval',async () => {
  const prompts = [], queried = [];
  const controller = new AbortController();
  const deps = {
    signal:controller.signal,
    ask:async dialog => { prompts.push(dialog); return dialog.kind==='api_profile'?['home']:['']; },
    identify:async title => {queried.push(title);return 'itemCustom';},
  };
  for (const answer of [['other'],[],['home','other']]) {
    await assert.rejects(identifyApiItem(config,{...deps,ask:async()=>answer}),/denied/);
  }
  for (const answer of [[],['yes'],['','']]) {
    await assert.rejects(identifyApiItem(config,{...deps,ask:async d=>d.kind==='api_profile'?['home']:answer}),/denied/);
  }
  await assert.rejects(identifyApiItem(config,{...deps,ask:async d=>{
    if(d.kind==='api_profile') return ['home'];
    throw new Refused('cancelled');
  }}),/cancelled/);
  assert.deepEqual(queried,[]);
  assert.equal(await identifyApiItem(config,deps),'itemCustom');
  assert.deepEqual(prompts,[{kind:'api_profile',options:['home']},
    {kind:'api_item_type',vault:'Demo',title:sample.title,profile:'home'}]);
  controller.abort();
  assert.equal(await identifyApiItem(config,deps),'cancelled');
  assert.deepEqual(queried,[sample.title]);
});

test('ordinary diagnostics explain non-login types and conflicting login filter without requesting fields',async () => {
  for(const [item_type,status] of Object.entries(kinds)) {
    const calls=[];
    const cli=async (_file,args)=>{
      calls.push(args);
      return JSON.stringify({items:args.includes('--filter-type')?[]:[{...sample,item_type}]});
    };
    assert.equal(await diagnoseApiItem(cli,'fixture',{},'fixture',sample.title),item_type==='login'?'itemLoginMismatch':status);
    const reader=loginReader(cli,'fixture',{},'fixture');
    await assert.rejects(reader({title:sample.title,username:''},async()=>assert.fail()),/lookup/);
    assert.ok(calls.every(args=>args[1]==='list'));
  }
});

test('item type tool is action-only and cannot trigger provider checks',async () => {
  const calls=[];
  const runner=workflow(async req=>{
    calls.push(req);
    return {code:req.action==='status'?'ready':'itemSshKey'};
  },()=>false,undefined,()=>({}));
  for(const args of [['host'],[undefined,{}],[undefined,undefined,{}]]) {
    assert.equal(await runner.perform('identify_api_item',{},undefined,...args),'denied');
  }
  assert.deepEqual(calls,[]);
  assert.equal(await runner.perform('identify_api_item',{}),'itemSshKey');
  assert.deepEqual(calls,[{action:'status'},{action:'identify_api_item'}]);
});
