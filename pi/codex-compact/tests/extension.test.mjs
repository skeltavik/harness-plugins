import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSessionProjection, convertToLlm } from '@earendil-works/pi-coding-agent';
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
  const ctx = { model: { ...model }, modelRegistry: { isUsingOAuth: () => true }, sessionManager: { getBranch: () => branch, getSessionId: () => 'fixture', getLeafId: () => branch.at(-1)?.id ?? null },
    isIdle: () => true, ui: { notify: text => { notes.push(text); } } };
  extension({ on: (name, handler) => { handlers[name] = handler; },
    registerCommand: (_, command) => { handlers.cmd = command.handler; },
    appendEntry: (customType, data) => branch.push({ type: 'custom', customType, data }) });
  return { ctx, notes, branch, command: cmd => handlers.cmd(cmd, ctx),
    start: hiddenTools => handlers.before_agent_start({systemPromptOptions: {hiddenTools}}, ctx),
    compact: event => handlers.session_before_compact({branchEntries: branch, ...event}, ctx),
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
    assert.deepEqual(options.onPayload(body([]), model).input,[header,user,answer,{type:'compaction_trigger'}]);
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

const usage = { input: 20, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 25, reasoning: 2,
  cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, total: 3 } };
function automaticEvent(reason = 'threshold', signal = new AbortController().signal) {
  return { reason, signal, willRetry: reason === 'overflow', preparation: {
    messagesToSummarize: [user], turnPrefixMessages: [{ role: 'user', content: 'Split prefix' }],
    firstKeptEntryId: 'keep', tokensBefore: 260000, previousSummary: 'Earlier work',
  } };
}

function wireUser(m) {
  const text = typeof m.content === 'string' ? m.content : m.content[0].text;
  return { role: 'user', content: [{type: 'input_text', text}] };
}

function maintenance(f, { events = [done(checkpoint), finish], stopReason = 'stop', text = 'Portable handoff' } = {}) {
  const calls = [];
  f.ctx.modelRegistry.complete = async (_model, context, options) => {
    const input = context.messages.map(wireUser);
    if (context.systemPrompt) input.unshift(header);
    calls.push(options.onPayload(body(input), _model));
    if (options.onProviderStreamEvent) {
      for (const event of events) options.onProviderStreamEvent(event);
      return { stopReason: 'stop', usage };
    }
    return { stopReason, content: [{type:'text', text}], usage };
  };
  return calls;
}

for (const reason of ['threshold', 'overflow']) {
  test(reason + ': V2 returns a real Pi boundary, replays after reload and keeps portable text', async () => {
    const f = fixture();
    const calls = maintenance(f);
    const { compaction } = await f.compact(automaticEvent(reason));
    assert.equal(calls.length, 2);
    const [prior, original, split, trigger] = calls[0].input;
    assert.match(prior.content[0].text, /Earlier work/);
    assert.deepEqual(original, wireUser(user));
    assert.equal(split.content[0].text, 'Split prefix');
    assert.deepEqual(trigger, {type: 'compaction_trigger'});
    assert.deepEqual(calls[1].input.slice(0, -1), [header, checkpoint]);
    assert(!JSON.stringify(calls[1]).includes(user.content));
    assert.equal(compaction.firstKeptEntryId, 'keep');
    assert.equal(compaction.tokensBefore, 260000);
    assert.equal(compaction.usage.totalTokens, 50);
    assert.equal(compaction.usage.cost.total, 6);
    assert.equal(compaction.usage.reasoning, 4);
    assert.equal(compaction.summary, 'Portable handoff');
    const branch = [
      { type: 'message', id: 'old', parentId: null, message: user },
      { type: 'message', id: 'keep', parentId: 'old', message: next },
      { type: 'compaction', id: 'cp', parentId: 'keep', fromHook: true, timestamp: new Date().toISOString(), ...compaction },
    ];
    const projected = convertToLlm(buildSessionProjection(branch).messages).map(wireUser);
    assert.equal(projected.length, 2);
    assert.match(projected[0].content[0].text, /Portable handoff/);
    const g = fixture(JSON.parse(JSON.stringify(branch)));
    const input = [header, ...projected];
    assert.deepEqual((await g.request(input)).input, [header, checkpoint, wireUser(next)]);
    const edited = [header, wireUser(user), wireUser(next)];
    assert.deepEqual((await g.request(edited)).input, edited);
    const again = automaticEvent();
    again.preparation.previousSummary = compaction.summary;
    const repeated = maintenance(g);
    await g.compact(again);
    assert.deepEqual(repeated[0].input[0], checkpoint);
    g.ctx.model.id = 'other';
    assert.deepEqual((await g.request(input, {model:'other'})).input, input);
    g.ctx.model.id = model.id;
    await g.command('reset');
    assert.deepEqual((await g.request(input)).input, input);
  });
}

function inlineBranch() {
  const capture = new Capture();
  for (const event of [done(answer), done(checkpoint), finish]) capture.observe(event);
  const tools = {role:'developer', type:'additional_tools', tools:[{name:'read'}]};
  const saved = capture.save(model.id, [tools, header, wireUser(user)], 'inline');
  const message = (id, message) => ({type:'message', id, message});
  const branch = [
    message('system', {role:'system', content:header.content, toolsAdded:[...tools.tools, {name:'hidden'}]}),
    message('question', user),
    message('response', answer),
    {type:'custom', id:'earlier', customType:'codex-compact/checkpoint-v1', data:saved},
    message('split', {role:'user', content:'Split prefix'}),
    message('keep', next),
    {type:'custom', id:'latest', customType:'codex-compact/checkpoint-v1',
      data:{...saved, checkpoint:{...checkpoint, encrypted_content:'overlaps kept tail'}}},
  ];
  return branch.map((e,i) => ({...e, parentId:branch[i-1]?.id ?? null}));
}

function inlineMaintenance(branch) {
  const f = fixture(branch);
  f.start(['hidden']);
  const calls = [];
  f.ctx.modelRegistry.complete = async (_model, context, options) => {
    const input = context.messages.flatMap(m => m.role === 'system'
      ? [{role:'developer', type:'additional_tools', tools:m.toolsAdded}, {role:'developer', content:m.content}]
      : m.role === 'assistant' ? [m] : [wireUser(m)]);
    if (context.systemPrompt) input.unshift(header);
    calls.push(options.onPayload(body(input), _model).input);
    if (options.onProviderStreamEvent) {
      options.onProviderStreamEvent(done({...checkpoint, encrypted_content:'fresh'}));
      options.onProviderStreamEvent(finish);
    }
    return {stopReason:'stop', usage, content:[{type:'text', text:'Portable handoff'}]};
  };
  return {...f, calls};
}

for (const reason of ['threshold','overflow']) {
  test(reason + ': automatic V2 verifies an earlier inline prefix without replaying the kept tail', async () => {
    const f = inlineMaintenance(JSON.parse(JSON.stringify(inlineBranch())));
    const event = automaticEvent(reason);
    event.preparation.previousSummary = undefined;
    event.preparation.messagesToSummarize = [user,answer];
    const { compaction } = await f.compact(event);
    assert.deepEqual(f.calls[0], [header, checkpoint, wireUser(event.preparation.turnPrefixMessages[0]),
      {type:'compaction_trigger'}]);
    assert.equal(f.calls[1][1].encrypted_content, 'fresh');
    assert.equal(compaction.firstKeptEntryId, 'keep');
    assert.equal(compaction.summary, 'Portable handoff');
    assert(!JSON.stringify(f.calls).includes(user.content));
    assert(!JSON.stringify(f.calls).includes(next.content));
  });
}

test('V2 reproduces nine subagent notices and a goal event before validating the inline prefix', async () => {
  const branch = inlineBranch();
  const notices = Array.from({ length: 9 }, (_, i) => ({
    type: 'custom_message', id: 'notice' + i,
    customType: i % 2 ? 'subagent-notify' : 'subagent-incremental-child-notify',
    content: 'worker ' + i, display: true,
  }));
  const goal = { type: 'custom_message', id: 'goal', customType: 'pi-goal-event', content: 'continue', display: true };
  const view = { type: 'custom_message', id: 'view', customType: 'subagent-slash-text-result',
    content: 'not model visible', details: { viewOnly: true }, display: true };
  branch.splice(2, 0, ...notices, view, goal);
  branch.forEach((e, i) => { e.parentId = branch[i - 1]?.id ?? null; });
  const input = [{role:'developer', type:'additional_tools', tools:[{name:'read'}]}, header, wireUser(user),
    ...notices.map(m => wireUser({content: '<pi_subagents_notice type="' + m.customType +
      '" origin="automated message from the pi-subagents extension, not typed by the user">\n' +
      m.content + '\n</pi_subagents_notice>'})), wireUser(goal)];
  const capture = new Capture();
  for (const event of [done(answer), done(checkpoint), finish]) capture.observe(event);
  branch.find(e => e.id === 'earlier').data = capture.save(model.id, input, 'inline');
  const f = inlineMaintenance(branch);
  const {compaction} = await f.compact(automaticEvent());
  assert.equal(compaction.firstKeptEntryId, 'keep');
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls[0][1], checkpoint);
  assert.doesNotMatch(JSON.stringify(f.calls), /worker|not model visible|continue/);
  notices[0].content = 'changed';
  const changed = inlineMaintenance(branch);
  assert.equal(await changed.compact(automaticEvent()), undefined);
  assert.equal(changed.calls.length, 0);
});

test('V2 never falls back to a multi-million token native request or a different provider', async () => {
  const f = fixture();
  f.ctx.modelRegistry.complete = async () => { throw Error('unavailable'); };
  const event = automaticEvent('overflow');
  event.preparation.tokensBefore = 3440000;
  assert.deepEqual(await f.compact(event), {cancel:true});
  for (const phase of [1,2]) {
    const g = fixture();
    let sends = 0;
    g.ctx.modelRegistry.complete = async (m, context, o) => {
      const resolved = sends + 1 === phase ? {...m, baseUrl:'https://other.invalid'} : m;
      o.onPayload(body(context.messages.map(wireUser)), resolved);
      sends++;
      o.onProviderStreamEvent?.(done(checkpoint));
      o.onProviderStreamEvent?.(finish);
      return {stopReason:'stop', usage, content:[{type:'text',text:'handoff'}]};
    };
    assert.deepEqual(await g.compact(automaticEvent()), {cancel:true});
    assert.equal(sends, phase-1);
  }
});

test('an oversized foreground item aborts rather than falling through to the raw request', async () => {
  const f = fixture(); let aborts=0;
  f.ctx.abort = () => { aborts++; };
  assert.equal(await f.request([{role:'user',content:'x'.repeat(33*1024*1024)}]), undefined);
  assert.equal(aborts, 1);
  assert.match(f.notes.at(-1), /Oversized/);
});

test('automatic inline replay rejects changed prefixes and covered output before sending', async () => {
  for (const i of [1,2]) {
    const branch = inlineBranch();
    branch[i].message = i === 1 ? next : {...answer, content:[]};
    const f = inlineMaintenance(branch);
    assert.equal(await f.compact(automaticEvent()), undefined);
    assert.deepEqual(f.calls, []);
    assert.match(f.notes.at(-1), /falling back to Pi/);
  }
});

test('reset, model mismatch and Pi boundaries stop the backward checkpoint search', async () => {
  for (const barrier of [{type:'custom',customType:'codex-compact/checkpoint-v1',data:null},
    {type:'custom',customType:'codex-compact/checkpoint-v1',data:{mode:'inline',model:'other'}},
    {type:'compaction'}]) {
    const f = inlineMaintenance([...inlineBranch(),barrier]);
    await f.compact(automaticEvent());
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[0].some(item => item.type === 'compaction'), false);
  }
});

test('invalid V2, provider errors and truncated or empty handoffs defer to native Pi without cancelling retry', async () => {
  for (const failure of [{ events: [done(checkpoint)] }, { events: [done(answer), finish] },
    { stopReason:'length' }, { stopReason:'error' }, { text:'  ' }, 'network']) {
    const f = fixture();
    if (failure === 'network') f.ctx.modelRegistry.complete = async () => { throw Error('unavailable'); };
    else maintenance(f, failure);
    assert.equal(await f.compact(automaticEvent('overflow')), undefined);
    assert.match(f.notes.at(-1), /falling back to Pi/);
    assert.equal(f.branch.length, 0);
  }
});

test('manual, off, paused, cancelled and unsupported contexts bypass automatic V2', async () => {
  const f = fixture();
  const calls = maintenance(f);
  assert.equal(await f.compact(automaticEvent('manual')), undefined);
  assert.equal(await f.compact(automaticEvent('threshold', AbortSignal.abort())), undefined);
  await f.command('off');
  assert.equal(await f.compact(automaticEvent()), undefined);
  await f.command('on');
  await f.request([user]);
  f.end([], 'error', {stopReason:'error', errorMessage:'unsupported context_management'});
  assert.equal(await f.compact(automaticEvent()), undefined);
  await f.command('reset');
  f.ctx.modelRegistry.isUsingOAuth = () => false;
  assert.equal(await f.compact(automaticEvent()), undefined);
  assert.equal(calls.length, 0);
});

test('cancellation during V2 stops before the handoff and does not report a fallback', async () => {
  const f = fixture(), controller = new AbortController();
  let calls = 0;
  f.ctx.modelRegistry.complete = async (_model, _context, options) => {
    calls++;
    controller.abort();
    assert(options.signal.aborted);
    options.onProviderStreamEvent(done(checkpoint));
    options.onProviderStreamEvent(finish);
    return { stopReason: 'stop', usage };
  };
  assert.equal(await f.compact(automaticEvent('threshold', controller.signal)), undefined);
  assert.equal(calls, 1);
  assert.deepEqual(f.notes, []);
});
