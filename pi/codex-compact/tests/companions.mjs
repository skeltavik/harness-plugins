// Optional external compatibility probe. Pass installed package CODE directories only.
// Never point HOME, cwd or PI_CODING_AGENT_DIR at the source profile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFileSync,readFileSync } from 'node:fs';
import { fixture } from './fixture.mjs';
import { notices } from '../src/notices.ts';
import { convertToLlm } from '@earendil-works/pi-coding-agent';

const [goal, subs] = process.argv.slice(2);
assert.equal(JSON.parse(readFileSync(join(goal,'package.json'))).version, '0.1.7');
assert.equal(JSON.parse(readFileSync(join(subs,'package.json'))).version, '0.90.0');
const src = fileURLToPath(new URL('../src/',import.meta.url));
let attempts=0;
globalThis.fetch = () => { attempts++;throw Error('offline'); };
function install(dir) {
  const wrapper = join(dir,'goal.ts');
  writeFileSync(wrapper, 'import goal from '+JSON.stringify(join(goal,'.pi/extensions/pi-goal/index.ts'))+
    '; import {withGoalGuard} from '+JSON.stringify(join(src,'goal.ts'))+';export default withGoalGuard(goal);');
  return [join(src,'index.ts'), wrapper, join(subs,'bundle/index.js')];
}
test('real pi-goal and pi-subagents: one continuation, no error loop, exact notice representation', {timeout:10000}, async t=>{
  const f=await fixture(t,['stop','error','stop'],{install,autoBind:false,tools:['get_goal','update_goal','create_goal']});
  const now=Date.now();
  f.manager.appendCustomEntry('pi-goal',{goal:{version:1,id:'fixture',objective:'synthetic only',status:'active',
    tokenBudget:null,tokensUsed:0,timeUsedSeconds:0,createdAt:now,updatedAt:now}});
  await f.bind();
  const names=f.session.extensionRunner.getAllRegisteredTools().map(x=>x.definition.name);
  for(const name of ['get_goal','update_goal','create_goal','subagent'])assert.equal(names.filter(n=>n===name).length,1,name);
  const messages=Array.from({length:9},(_,i)=>({role:'custom',customType:i%2?'subagent-notify':'subagent-incremental-child-notify',
    content:i%2?'fixture '+i:[{type:'text',text:'fixture '+i}],display:true,timestamp:now}));
  messages.push({role:'custom',customType:'subagent-slash-text-result',content:'private view only',details:{viewOnly:true},display:true,timestamp:now});
  for (const m of messages) await f.session.sendCustomMessage(m);
  await f.session.prompt('fixture');
  assert.equal(f.requests.length,2,JSON.stringify(f.trace));
  const rendered=f.requests[0].input.filter(m=>JSON.stringify(m).includes('pi_subagents_notice'));
  assert.equal(rendered.length,9);
  const contents=ms=>ms.map(m=>m.content);
  assert.deepEqual(contents(rendered),contents(convertToLlm(notices(messages))));
  assert.doesNotMatch(JSON.stringify(f.requests[0]),/private view only/);
  const continuations=f.manager.getBranch().filter(e=>e.customType==='pi-goal-event' && e.details?.kind==='continuation');
  assert.equal(continuations.length,1);
  assert.equal(f.manager.getBranch().filter(e=>e.customType==='pi-goal').at(-1).data.goal.status,'active');
  assert.equal(attempts,0);
  assert.deepEqual(f.errors,[]);
  await f.session.extensionRunner.emit({type:'session_shutdown',reason:'quit'});
});
