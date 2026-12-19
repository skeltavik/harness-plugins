import { test } from 'node:test';
import assert from 'node:assert/strict';
import extension from '../src/index.ts';
import { Capture, replay } from '../src/protocol.ts';

const model = { provider: 'openai-codex', api: 'openai-codex-responses', id: 'gpt-6.3-astra', baseUrl: 'https://chatgpt.com/backend-api', contextWindow: 272000 };
const checkpoint = { type: 'compaction', encrypted_content: 'synthetic' };
const header = { role: 'developer', content: 'System instructions' };
const user = { role: 'user', content: 'Original request' };
const answer = { type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] };
const next = { role: 'user', content: 'Next task' };
const done = item => ({ type: 'response.output_item.done', item });
const finish = { type: 'response.completed', response: { status: 'completed', output: [] } };
const body = input => ({ model: model.id, input, store: false, stream: true });
function fixture(branch = []) {
  const handlers = {}, notes = [];
  const ctx = { model: { ...model }, modelRegistry: { isUsingOAuth: () => true }, sessionManager: { getBranch: () => branch },
    isIdle: () => true, ui: { notify: text => { notes.push(text); } } };
  extension({ on: (name, handler) => { handlers[name] = handler; },
    registerCommand: (_, command) => { handlers.cmd = command.handler; },
    appendEntry: (customType, data) => branch.push({ type: 'custom', customType, data }) });
  return { ctx, notes, branch, command: cmd => handlers.cmd(cmd, ctx),
    async request(input, extra = {}) {
      handlers.turn_start({}, ctx);
      return handlers.before_provider_request({payload: { ...body(input), ...extra }}, ctx);
    },
    end(events, outcome = 'completed', message = {}) {
      for (const data of events) handlers.provider_stream_event({ data, provider: model.provider, model: model.id, api: model.api }, ctx);
      const result = handlers.turn_end({ entries: [], outcome, message: { role: 'assistant', stopReason: 'stop', ...message } }, ctx);
      if (result) branch.push(...result.entries);
    } };
}

test('last checkpoint survives reload without duplicating assistant output', async () => {
  const f = fixture();
  const p = await f.request([header, user]);
  assert.deepEqual(p.context_management, [{ type: 'compaction', compact_threshold: 244800 }]);
  f.end([done({ ...checkpoint, encrypted_content: 'old' }), done(answer), done(checkpoint), finish]);
  const resumed = fixture(JSON.parse(JSON.stringify(f.branch)));
  assert.deepEqual((await resumed.request([header,user,answer,next])).input, [header,checkpoint,next]);
  assert(!JSON.stringify(f.branch).includes('Original request'));
});

test('edits, changed model and native compaction invalidate the prefix', async () => {
  const f = fixture();
  await f.request([user]); f.end([done(answer),done(checkpoint),finish]);
  for (const input of [[next,answer,next],[user,{ ...answer, content: [] },next],[user]]) {
    assert.deepEqual((await f.request(input)).input,input);
  }
  f.ctx.model.id = 'different';
  const input = [user,answer,next];
  assert.deepEqual((await f.request(input,{model:'different'})).input,input);
  f.ctx.model.id = model.id;
  f.branch.push({type:'compaction'});
  assert.deepEqual((await f.request(input)).input,input);
});

test('keeps configuration updates and complete tool pairs after checkpoint', async () => {
  const f = fixture();
  const config = { type:'configuration_update', reasoning:{effort:'high'} };
  const call = { type:'function_call', call_id:'x' }, result = { type:'function_call_output', call_id:'x', output:'ok' };
  await f.request([user]); f.end([done(checkpoint),done(config),done(call),finish], 'completed', {stopReason:'toolUse'});
  assert.deepEqual((await f.request([user,call,result])).input,[checkpoint,config,call,result]);
  const other = fixture();
  await other.request([user]); other.end([done(call),done(checkpoint),finish]);
  assert.equal(other.branch.length,0);
});

test('ignores incomplete streams, aborted turns and malformed checkpoints', async () => {
  const f = fixture();
  for (const events of [[done(checkpoint)], [done(checkpoint),{type:'error'},finish], [done({type:'compaction'}),finish],
    [done(checkpoint),{type:'response.created'},finish], [done(checkpoint),{type:'response.incomplete'}]]) {
    await f.request([user]); f.end(events);
  }
  await f.request([user]); f.end([done(checkpoint),finish], 'aborted');
  assert.equal(f.branch.length,0);
});

test('only acts on the official Codex OAuth route, not proxies or managed requests', async () => {
  const f = fixture();
  for (const extra of [{context_management:[]},{previous_response_id:'r'},{store:true},{stream:false}]) assert.equal(await f.request([user],extra),undefined);
  for (const change of [{provider:'openai'}, {baseUrl:model.baseUrl+'.invalid'}, {api:'custom'}]) {
    f.ctx.model = { ...model, ...change };
    assert.equal(await f.request([user]),undefined);
  }
  f.ctx.model = model; f.ctx.modelRegistry.isUsingOAuth = () => false;
  assert.equal(await f.request([user]),undefined);
});

test('auto follows the effective window on every request, including after reload', async () => {
  const f = fixture();
  await f.command('off'); await f.command('on');
  const g = fixture(JSON.parse(JSON.stringify(f.branch)));
  const threshold = async () => (await g.request([user]))?.context_management[0].compact_threshold;
  g.ctx.model.contextWindow = 1_000_000;
  assert.equal(await threshold(), 900_000);
  await g.command('status');
  assert.match(g.notes.at(-1), /900000 tokens \(auto, 90%\)/);
  g.ctx.model.contextWindow = 128_003;
  assert.equal(await threshold(), 115_202);
  await g.command('threshold 60000');
  assert.equal(await threshold(), 60_000);
  g.ctx.model.contextWindow = 64_000;
  assert.equal(await threshold(), 57_600);
  await g.command('threshold auto');
  g.ctx.model.contextWindow = 400_000;
  assert.equal(await threshold(), 360_000);
  for (const window of [undefined, 0, NaN, 1024]) {
    g.ctx.model.contextWindow = window;
    assert.equal(await threshold(), undefined);
  }
});

test('branch settings, threshold cap, pause on rejection, reset and off', async () => {
  const f = fixture();
  await f.command('status');
  assert.match(f.notes.at(-1), /OpenAI inline: on .*checkpoint: none\nNo requests yet/);
  await f.command('threshold 1000000');
  assert.equal((await f.request([user])).context_management[0].compact_threshold,244800);
  f.end([], 'error', {stopReason:'error',errorMessage:'Unsupported parameter: context_management'});
  assert.match(f.notes.at(-1), /OpenAI rejected compaction/);
  assert.equal(await f.request([user]),undefined);
  await f.command('reset'); await f.command('threshold 6000');
  assert.equal((await f.request([user])).context_management[0].compact_threshold,6000);
  f.end([done(checkpoint),finish]); await f.command('off');
  assert.equal(await fixture(f.branch).request([user,answer,next]),undefined);
  await f.command('on'); await f.command('reset');
  assert.deepEqual((await f.request([user,answer,next])).input,[user,answer,next]);
});

test('V2 is single-use, keeps new question out of maintenance and never replays trigger', async () => {
  const f = fixture(); let calls=0;
  f.ctx.modelRegistry.complete = async (_model,_context,options) => {
    calls++;
    assert.deepEqual(options.onPayload().input,[header,user,answer,{type:'compaction_trigger'}]);
    options.onProviderStreamEvent(done(checkpoint)); options.onProviderStreamEvent(finish);
    return {stopReason:'stop'};
  };
  await f.command('v2');
  assert.match(f.notes.at(-1), /Remote V2 scheduled/);
  assert.deepEqual((await f.request([header,user,answer,next])).input,[header,checkpoint,next]);
  f.end([done(answer),finish]);
  assert.deepEqual((await f.request([header,user,answer,next,answer,next])).input,[header,checkpoint,next,answer,next]);
  assert.equal(calls,1);
});

test('V2 failure keeps original input; terminal-only checkpoint works', async () => {
  const f = fixture();
  f.ctx.modelRegistry.complete = async () => { throw Error('network'); };
  await f.command('v2');
  const original = [user,answer,next];
  assert.deepEqual((await f.request(original)).input,original);
  const capture = new Capture();
  capture.observe({ type:'response.done', response:{ output:[checkpoint] } });
  assert.deepEqual(replay(capture.save(model.id,[user],'v2'),[user,next]),[checkpoint,next]);
});
