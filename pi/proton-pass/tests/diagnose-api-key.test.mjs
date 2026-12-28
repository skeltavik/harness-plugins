import { test } from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { diagnoseApiKey } from '../api-keys.ts';
import { diagnoseApiItem, loginReader } from '../logins.ts';
import { messages, workflow } from '../workflow.ts';
import { Refused } from '../policy.ts';

const title = 'Fixture API';
const secret = 'fixture-value-never-in-status';
const config = {vault:'Demo',apiKeys:new Map([['demo',{
  name:'demo', title, service:'github', url:'https://api.github.com/user',
}]])};

function fixture(mode) {
  const commands = [], events = [];
  let lists = 0, usernames = 0;
  const cli = async (_file,args) => {
    commands.push(args);
    if (args[1] === 'list') {
      lists++;
      if (mode === 'broken') return secret;
      if (mode === 'filterError' && lists === 2) throw new Error(secret);
      if (mode === 'missing' || (mode === 'note' && args.includes('--filter-type'))) return '{"items":[]}';
      const item = {title,share_id:'grant',item_id:'fake-id'};
      if (mode === 'case') item.title = title.toLowerCase();
      if (mode === 'scope') item.share_id = 'other';
      if (mode === 'replaced' && lists === 3) item.item_id = 'other';
      if (mode === 'renamed' && lists === 3) item.title += ' ';
      const items = [item,{title:'Unrelated',item_id:'other-id'}];
      if (mode === 'duplicate') items.push({...item,title:' '+title.toUpperCase(),item_id:'duplicate'});
      return JSON.stringify({items,has_more:mode === 'incomplete'});
    }
    if (args[args.indexOf('--field')+1] === 'username') {
      usernames++;
      if (mode === 'usernameError') throw new Error(secret);
      if (mode === 'named' || (mode === 'changed' && usernames === 2)) return 'fixture-name\n';
      return '\n';
    }
    if (mode === 'fieldError') throw new Error(secret);
    if (mode === 'empty') return '\n';
    if (mode === 'format') return 'bad\nvalue\n';
    return secret+'\n';
  };
  const abort = new AbortController();
  const deps = {
    signal:abort.signal,
    ask:async dialog => { events.push(dialog); return ['demo']; },
    approve:async message => { events.push(message); },
    inspect:async name => {
      events.push('inspect');
      return diagnoseApiItem(cli,'fixture',{},'grant',name);
    },
  };
  return {commands,events,cli,abort,deps,run:() => diagnoseApiKey(config,deps)};
}

test('approved diagnostics distinguish lookup stages without exposing values or calling any provider', async t => {
  const httpsCall = t.mock.method(https,'get',() => { throw new Error('Forbidden'); });
  const cases = {
    missing:'Missing', duplicate:'Duplicate', case:'Title', note:'Type', broken:'List', incomplete:'List',
    scope:'List', filterError:'Filter', named:'Username', usernameError:'UsernameRead', fieldError:'FieldRead',
    changed:'Changed', replaced:'Changed', renamed:'Changed', empty:'Empty', format:'Format', valid:'Ready',
  };
  for (const [mode,expected] of Object.entries(cases)) {
    const {events,commands,run} = fixture(mode);
    const code = await run();
    assert.equal(code,'apiDiag'+expected,mode);
    assert.equal(typeof messages[code],'string');
    assert.deepEqual(events[0],{kind:'api_profile',options:['demo']});
    assert.match(events[1],/No request to the API provider/);
    assert.ok(events[1].includes('Title: '+title));
    assert.equal(events[2],'inspect');
    for (const args of commands) {
      assert.equal(args[args.indexOf('--share-id')+1],'grant');
      assert.ok(['list','view'].includes(args[1]));
    }
    const output = JSON.stringify([commands,events,code,messages[code]]);
    for (const privateText of [secret,'fixture-name','Unrelated','https://']) assert.ok(!output.includes(privateText));
    const reads = commands.filter(args => args.includes('password')).length;
    assert.equal(reads,['Changed','Empty','Format','FieldRead','Ready'].includes(expected) ? 1 : 0,mode);
  }
  assert.equal(httpsCall.mock.callCount(),0);
});

test('only an explicitly approved configured profile permits diagnosis', async () => {
  const {commands,events,abort,deps,run} = fixture('valid');
  assert.equal(await diagnoseApiKey({apiKeys:new Map()},deps),'apiProfile');
  assert.deepEqual(events,[]);
  const ask = deps.ask;
  for (const reply of [[],['other'],['demo','other']]) {
    deps.ask = async () => reply;
    await assert.rejects(run(),/denied/);
  }
  deps.ask = ask;
  deps.approve = async () => { throw new Refused('cancelled'); };
  await assert.rejects(run(),/cancelled/);
  deps.approve = async () => abort.abort();
  assert.equal(await run(),'cancelled');
  assert.deepEqual(commands,[]);
});

test('diagnostic detail never reaches ordinary login lookup and consumer errors remain distinct', async () => {
  const login = {title,username:''};
  for (const mode of ['case','duplicate','scope','usernameError','fieldError','changed']) {
    const read = loginReader(fixture(mode).cli,'fixture',{},'grant');
    await assert.rejects(read(login,async () => assert.fail()),error => error.code === 'lookup');
  }
  const read = loginReader(fixture('valid').cli,'fixture',{},'grant');
  await assert.rejects(read(login,async () => { throw new Refused('loginUncertain'); }),/loginUncertain/);
});

test('action-only diagnosis never submits a key, retries or starts SSH', async () => {
  const calls = [];
  const runner = workflow(async req => {
    calls.push(req);
    return {code:req.action === 'status' ? 'ready' : 'apiDiagUsernameRead'};
  },()=>false,undefined,()=>({}));
  for (const fields of [['host'],[undefined,{}],[undefined,undefined,{}]]) {
    assert.equal(await runner.perform('diagnose_api_key',{},undefined,...fields),'denied');
  }
  assert.deepEqual(calls,[]);
  assert.equal(await runner.perform('diagnose_api_key',{}),'apiDiagUsernameRead');
  assert.deepEqual(calls,[{action:'status'},{action:'diagnose_api_key'}]);
});
