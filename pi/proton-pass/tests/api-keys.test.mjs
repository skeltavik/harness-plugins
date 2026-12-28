import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import https from 'node:https';
import { configuration, Refused } from '../policy.ts';
import { workflow, messages } from '../workflow.ts';
import { loginReader } from '../logins.ts';
import { useApiKey } from '../api-keys.ts';

const sample = 'fake-api-test-value';
const cloud = {name:'sites',title:'Fixture UniFi',service:'unifi-cloud'};
const local = {name:'console',title:'Fixture console',service:'unifi-console',origin:'https://console.example.test:8443'};
const github = {name:'account',title:'Fixture GitHub',service:'github'};
function config(t, apiKeys) {
  const dir = mkdtempSync(join(tmpdir(),'api-test-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const path = join(dir,'proton-pass.json');
  writeFileSync(path,JSON.stringify({vault:'Demo',pins:[],apiKeys}),{mode:0o600});
  return configuration(path);
}

test('closed allowlist, backwards compatible with no grants', t => {
  assert.equal(config(t).apiKeys.size,0);
  for (const bad of [null, {}, [cloud,cloud], [cloud,{...github,title:cloud.title.toLowerCase()}],
    [{...cloud,origin:local.origin}], [{...github,method:'POST'}], [{...github,token:sample}],
    [{...local,title:'bad\nname'}], [{...local,name:'not an alias'}], [{...cloud,service:'unknown'}],
    ...['http://a','https://user@a','https://a/b','https://a?x','https://a#f','https://a:0',
      'https://a:99999','https://a/../b','https://a\n'].map(origin => [{...local,origin}])]) {
    assert.throws(() => config(t,bad),/config/);
  }
});

function fixture(t) {
  const profiles = config(t,[cloud,local,github]);
  const calls = [], prompts = [], reads = [];
  const abort = new AbortController();
  const fake = {choice:'sites',status:200,body:{data:[{siteId:'private'}]},type:'application/json',key:sample,username:''};
  t.mock.method(https,'get',(url,opts,receive) => {
    calls.push({url,opts});
    if (fake.networkError) throw new Error(sample);
    const response = Readable.from([Buffer.from(JSON.stringify(fake.body))]);
    response.statusCode = fake.status;
    response.headers = {'content-type':fake.type,location:'https://unexpected.example.test'};
    receive(response);
    return new EventEmitter();
  });
  const read = loginReader(async (_file,args) => {
    reads.push(args);
    const title = profiles.apiKeys.get(fake.choice).title;
    if (args[1] === 'list') {
      const items = [{title,id:'entry',share_id:'test'}];
      if (fake.duplicate) items.push({title,id:'other'});
      return JSON.stringify({items});
    }
    return (args[args.indexOf('--field')+1] === 'password' ? fake.key : fake.username) + '\n';
  },'fixture',{},'test');
  const deps = {
    signal:abort.signal, read,
    ask:async dialog => { prompts.push(dialog); return [fake.choice]; },
    approve:async message => { prompts.push(message); },
  };
  return {calls,prompts,reads,fake,abort,deps,run:() => useApiKey(profiles,deps)};
}

test('private choice, exact approval and one HTTPS GET; never forward key or response to the agent', async t => {
  const {fake,run,prompts,calls,reads} = fixture(t);
  for (const [choice,body,url,result] of [
    ['sites',{data:[{siteId:sample}]},'https://api.ui.com/v1/sites?pageSize=1','apiSites'],
    ['console',{data:[{id:sample}]},local.origin+'/proxy/network/integration/v1/sites?limit=1','apiSites'],
    ['account',{id:123,login:sample},'https://api.github.com/user','apiGitHub'],
  ]) {
    Object.assign(fake,{choice,body});
    const before = calls.length;
    assert.equal(await run(),result);
    assert.equal(calls.length,before+1);
    const call = calls.at(-1);
    assert.equal(call.url,url);
    assert.equal(call.opts.rejectUnauthorized,true);
    assert.equal(call.opts.agent,false);
    assert.equal(call.opts.headers[choice === 'account' ? 'Authorization' : 'X-API-Key'],
      choice === 'account' ? 'Bearer '+sample : sample);
    assert.deepEqual(prompts.at(-2),{kind:'api_profile',options:['sites','console','account']});
    assert.ok(prompts.at(-1).includes('GET '+url+'\n'));
    assert.ok(!JSON.stringify([prompts,reads,messages[result]]).includes(sample));
  }
});

test('no item access before approval; deny forged choices, cancellation, wrong account and ambiguity', async t => {
  const {fake,run,reads,calls,deps,abort} = fixture(t);
  fake.choice = 'unknown';
  await assert.rejects(run(),/denied/);
  fake.choice = 'sites';
  const approve = deps.approve;
  deps.approve = async () => { throw new Refused('cancelled'); };
  await assert.rejects(run(),/cancelled/);
  assert.equal(reads.length,0);
  deps.approve = approve;
  for (const change of [{username:'named'},{duplicate:true},{key:''},{key:'bad\r\nheader'},{key:'a'.repeat(4097)}]) {
    Object.assign(fake,{username:'',duplicate:false,key:sample},change);
    assert.equal(await run(),'apiItem');
  }
  abort.abort();
  assert.equal(await run(),'cancelled');
  assert.equal(calls.length,0);
});

test('bounded API responses, opaque errors, no redirects and no retries', async t => {
  const {fake,run,calls} = fixture(t);
  for (const [change,result] of [
    [{body:{data:[]}},'apiEmpty'], [{status:403},'apiRejected'], [{status:401},'apiRejected'],
    [{status:302},'apiUncertain'], [{status:500},'apiUncertain'], [{type:'text/html'},'apiUncertain'],
    [{body:{data:[{}]}},'apiUncertain'], [{body:{data:[],noise:'a'.repeat(65536)}},'apiUncertain'],
    [{networkError:true},'apiUncertain'],
  ]) {
    Object.assign(fake,{status:200,type:'application/json',body:{data:[]}},change);
    const before = calls.length;
    assert.equal(await run(),result);
    assert.equal(calls.length,before+1);
  }
});

test('action-only workflow uses the Viewer, never needs SSH, rejects extra metadata', async () => {
  const calls = [];
  const runner = workflow(async req => {
    calls.push(req);
    return {code:req.action === 'status' ? 'ready' : 'apiSites'};
  },()=>false,undefined,()=>({}));
  for (const fields of [['name'],[undefined,{}],[undefined,undefined,{}]]) {
    assert.equal(await runner.perform('use_api_key',{},undefined,...fields),'denied');
  }
  assert.deepEqual(calls,[]);
  assert.equal(await runner.perform('use_api_key',{}),'apiSites');
  assert.deepEqual(calls,[{action:'status'},{action:'use_api_key'}]);
});
