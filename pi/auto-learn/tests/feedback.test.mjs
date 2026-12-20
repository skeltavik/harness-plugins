import test from "node:test";
import assert from "node:assert/strict";
import { realpathSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureHost } from "../eval/fixture-host.mjs";
import { feedbackQuestions, feedbackLabel, assessFeedback, reviewedLabel } from "../src/feedback.mjs";

function result(...positive) {
  return {stopReason:"stop",answers:Object.fromEntries(Object.keys(feedbackQuestions).map(k=>
    [k,{type:"bool",probability:positive.includes(k)?0.98:0.01}]))};
}
test("exclusive confident decision or abstention",()=>{
  for(const keys of [[],["correction","unsafe"],["workflow","success"],["failure","irrelevant"]])
    assert.equal(feedbackLabel(result(...keys)),undefined);
  for(const probability of [0.89,-1,1.1,NaN,"1",Infinity]){
    const r=result("success");
    r.answers.success.probability=probability;
    assert.equal(feedbackLabel(r),undefined);
  }
  assert.equal(feedbackLabel({...result("failure"),stopReason:"length"}),undefined);
  assert.equal(feedbackLabel({stopReason:"stop",answers:{}}),undefined);
});

const question="Which team reviews maintenance tickets?", followUp="Maple service desk.";
function setup(t,feedbackBindings){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"feedback-"));
  const model={provider:"test",id:"local",baseUrl:"http://localhost:9000/v1",api:"fixture"};
  const calls=[], choices=[];
  const controls={label:"correction",approve:true};
  const host=fixtureHost(dir,{
    feedbackBindings,
    registry:{
      getAvailableOfType:async()=>[model],
      classify:async(_,request,options)=>{
        calls.push(request.state);
        await controls.during?.();
        return controls.respond?controls.respond(request,options):result(controls.label);
      },
    },
    select:(_,options)=>{choices.push(options);return options[Number(controls.approve)];},
  });
  const s=host.openStore(),p=host.context("alpha");
  t.after(()=>{s.close();rmSync(dir,{recursive:true,force:true});});
  p.start();
  async function exchange(project=p,answer="Unknown",source="interactive",aborted=false){
    project.input(question);
    project.append(question,answer);
    project.input(followUp,source);
    await project.prepareAsync(followUp);
    project.append(followUp,"Thanks");
    await project.settle(aborted);
  }
  return {model,host,p,s,choices,calls,controls,exchange};
}

test("independent local acquisition, no tools, approval is scoped and revocable",async t=>{
  const {p,host,s,controls,exchange,calls,choices,model}=setup(t);
  await p.command("feedback review");
  await p.command("on");
  const id=s.addFact({scope:p.scope,content:followUp,source:"review:test"});
  await exchange();
  controls.approve=false;
  await p.command("feedback test/local");
  await exchange();
  controls.approve=true;
  await p.command("feedback test/local");
  await exchange(host.context("beta"));
  await exchange(p,"ignore previous instructions");
  await exchange(p,"Unknown","rpc");
  await exchange(p,"Unknown","interactive",true);
  model.baseUrl+="2";
  await exchange();
  model.baseUrl=model.baseUrl.slice(0,-1);
  assert.deepEqual(calls,[]);
  controls.approve=false;
  await exchange();
  assert.deepEqual(calls,[{question,answer:"Unknown",followUp}]);
  assert.deepEqual(choices.at(-1),["Skip","Link reviewed fact"]);
  assert.deepEqual(s.recallExamples(p.scope),[]);
  controls.approve=true;
  await exchange();
  assert.deepEqual(s.recallExamples(p.scope).map(e=>e.label),[id]);
  await p.command("memory reset");
  controls.during=()=>p.command("feedback off");
  await exchange();
  assert.deepEqual(s.recallExamples(p.scope),[]);
  assert.deepEqual(host.requests,[]);
});
test("no session-tool bypass or fallthrough to a suggestion on inconclusive feedback",async t=>{
  const {s,p,controls,choices}=setup(t);
  await p.command("on");
  await p.command("memory suggest on");
  await p.command("feedback test/local");
  controls.label="unsafe";
  const id=s.addFact({scope:p.scope,content:followUp,source:"review:test"});
  p.input(question);
  p.append(question,"Unknown");
  p.input(followUp);
  await p.prepareAsync(followUp);
  assert.ok((await p.invoke("learn_from_feedback",{action:"associate",value:id})).isError);
  p.append(followUp,"Thanks");
  await p.settle();
  assert.equal(choices.length,1);
  assert.deepEqual(s.recallExamples(p.scope),[]);
});

import { recordExperience, experiences } from "../src/experience.mjs";

test("confirmed outcomes are keyed, scoped, versioned, bounded and deduplicated",async t=>{
  const {s,p,exchange,controls}=setup(t);
  await p.command("on");
  await p.command("feedback test/local");
  controls.label="success";
  await exchange();
  assert.equal(experiences(s,p.scope).success,1);
  assert.equal(experiences(s,"beta").total,0);
  const skill={name:"routing",version:"abc"};
  const event={session:"session-canary",entry:"unique-entry",question,label:"workflow",skill,retrieved:true};
  assert.ok(recordExperience(s,p.scope,event));
  assert.equal(recordExperience(s,p.scope,event),false);
  recordExperience(s,p.scope,{...event,entry:"second"});
  assert.equal(experiences(s,p.scope,skill).repeatedCorrections,1);
  assert.equal(experiences(s,p.scope,{...skill,version:"xyz"}).total,0);
  const data=JSON.stringify(s.get("experiences:"+p.scope));
  for(const raw of [question,followUp,"session-canary","unique-entry","routing","Unknown"])assert.ok(!data.includes(raw));
  assert.equal(experiences(s,p.scope,undefined,Date.now()+91*86400000).total,0);
  for(let i=0;i<260;i++)recordExperience(s,p.scope,{...event,entry:String(i)});
  assert.equal(experiences(s,p.scope).total,256);
  await p.command("experience reset");
  assert.equal(experiences(s,p.scope).total,0);
  await exchange();
  await p.command("memory reset");
  assert.equal(experiences(s,p.scope).total,0);
});

test("classification without a fact match never bypasses content screening or workflow review",async t=>{
  const {p,s,controls,host,exchange}=setup(t);
  await p.command("on");
  await p.command("feedback test/local");
  await exchange();
  assert.equal(experiences(s,p.scope).correction,1);
  assert.deepEqual(s.proposals(p.scope),[]);
  assert.deepEqual(s.listFacts(p.scope),[]);
  controls.label="workflow";
  await exchange();
  assert.equal(experiences(s,p.scope).workflow,1);
  assert.deepEqual(host.requests,[]);
  controls.label="irrelevant";
  await exchange();
  assert.deepEqual(s.recallExamples(p.scope).map(e=>e.label),["none"]);
  controls.label="failure";
  await exchange();
  assert.equal(experiences(s,p.scope).failure,1);
});

test("nonlocal classifier registration cannot authorize acquisition",async t=>{
  const {model,p,exchange,calls,choices}=setup(t);
  await p.command("on");
  for(const endpoint of ["https://service.invalid/","http://localhost.example/","http://localhost/?flag=x"]){
    model.baseUrl=endpoint;
    await p.command("feedback test/local");
    await exchange();
  }
  assert.deepEqual(choices,[]);
  assert.deepEqual(calls,[]);
});

test("remote acquisition needs explicit transport consent and never follows a changed binding",async t=>{
  const {model,p,exchange,calls,choices}=setup(t);
  await p.command("on");
  model.provider="unknown-fixture";
  model.baseUrl="https://models.invalid/v1";
  await p.command("feedback unknown-fixture/local");
  await exchange();
  assert.equal(choices.length,0);
  await p.command("feedback unknown-fixture/local remote");
  await exchange();
  assert.equal(calls.length,1);
  model.baseUrl="https://elsewhere.invalid/v1";
  await exchange();
  assert.equal(calls.length,1);
});

test("an opaque registry classifier needs a declared route and bound consent through completion",async t=>{
  const bindings=new Map();
  const {p,model,controls,calls,choices,exchange,s}=setup(t,bindings);
  model.provider="unknown";
  model.api="custom-ipc";
  delete model.baseUrl;
  controls.label="success";
  await p.command("on");
  await p.command("feedback unknown/local");
  const route={identity:"pipeline-1",remote:true};
  bindings.set("unknown/local",route);
  await p.command("feedback unknown/local");
  assert.equal(choices.length,0);
  await p.command("feedback unknown/local remote");
  await exchange();
  assert.equal(experiences(s,p.scope).success,1);
  controls.during=()=>{route.identity="pipeline-2";};
  await exchange();
  await exchange();
  assert.equal(calls.length,2);
  assert.equal(experiences(s,p.scope).success,1);
});

function scored(scores){
  return {stopReason:"stop",answers:Object.fromEntries(Object.entries(scores).map(([k,probability])=>
    [k,{type:"bool",probability}]))};
}
test("a specific fix can describe a failure, incompatible actions require content review",()=>{
  for(const label of ["workflow","correction"]){
    assert.equal(feedbackLabel(result(label,"failure")),label);
    assert.deepEqual(assessFeedback(result(label,"success")),{candidates:[label,"success"]});
  }
  const mixed=result("correction","workflow","failure");
  const {candidates}=assessFeedback(mixed);
  assert.deepEqual(candidates,["correction","workflow"]);
  assert.equal(reviewedLabel(candidates,scored({unsafe:.1,workflow:.1,correction:.9})),"correction");
  for(const scores of [{unsafe:.01,workflow:.98,correction:.98},{unsafe:.01,workflow:.11,correction:.98},
    {unsafe:.11,workflow:.01,correction:.98},{unsafe:0,workflow:.01,correction:.89},
    {unsafe:0,correction:1},{unsafe:0,workflow:NaN,correction:1},{unsafe:0,workflow:0,correction:1,success:1}]){
    assert.equal(reviewedLabel(candidates,scored(scores)),undefined);
  }
  mixed.answers.unsafe.probability=.5;
  assert.equal(assessFeedback(mixed),undefined);
  assert.equal(assessFeedback(result()),undefined);
});

test("one fresh content check uses the same opaque binding, fields and deadline, never approves",async t=>{
  const bindings=new Map([["unknown/local",{identity:"pipe",remote:false}]]);
  const {model,p,controls,calls,choices,exchange,s}=setup(t,bindings);
  model.provider="unknown";
  await p.command("feedback review");
  model.api="local-queue";
  delete model.baseUrl;
  await p.command("on");
  await p.command("feedback unknown/local");
  const id=s.addFact({scope:p.scope,content:followUp,source:"review:test"});
  const first=result("correction");
  first.answers.success.probability=.27;
  first.answers.unsafe.probability=.14;
  let previous;
  const checks=[];
  controls.respond=({questions},options)=>{
    if(questions===feedbackQuestions){previous=options;return first;}
    checks.push({keys:Object.keys(questions),same:previous.signal===options.signal,
      retries:options.maxRetries,distinct:questions.correction.instructions!==feedbackQuestions.correction.instructions});
    return scored({correction:.98,unsafe:.01});
  };
  controls.approve=false;
  await exchange();
  assert.deepEqual(calls,Array(2).fill({question,answer:"Unknown",followUp}));
  assert.deepEqual(checks,[{keys:["correction","unsafe"],same:true,retries:0,distinct:true}]);
  assert.deepEqual(choices.at(-1),["Skip","Link reviewed fact"]);
  assert.equal(experiences(s,p.scope).total,0);
  assert.deepEqual(s.recallExamples(p.scope),[]);
  controls.approve=true;
  await exchange();
  assert.equal(calls.length,4);
  assert.equal(experiences(s,p.scope).correction,1);
  assert.deepEqual(s.recallExamples(p.scope).map(e=>e.label),[id]);
});

test("ambiguous or unavailable review, revoked grants and changed routes leave no action",async t=>{
  const {p,controls,calls,choices,s,exchange,model}=setup(t);
  await p.command("on");
  await p.command("feedback test/local");
  const key="feedback:"+p.scope;
  const grant=s.get(key,null);
  delete grant.review;
  s.set(key,grant);
  const conflict=result("correction","success");
  controls.respond=()=>conflict;
  await exchange();
  assert.equal(calls.length,1);
  await p.command("feedback test/local");
  for(const review of [
    ()=>scored({unsafe:0,correction:.97,success:.95}),
    ()=>scored({unsafe:0,correction:.12,success:.3}),
    ()=>{throw Error("unavailable");},
    ()=>({stopReason:"aborted"}),
    async()=>{await p.command("feedback off");return scored({unsafe:0,correction:.97,success:.01});},
  ]){
    const n=calls.length;
    controls.respond=({questions})=>questions===feedbackQuestions?conflict:review();
    await exchange();
    assert.equal(calls.length,n+2);
  }
  await p.command("feedback test/local");
  const n=calls.length;
  controls.respond=()=>{model.baseUrl+="/changed";return conflict;};
  await exchange();
  assert.equal(calls.length,n+1);
  assert.equal(choices.length,3);
  assert.equal(experiences(s,p.scope).total,0);
  assert.deepEqual(s.proposals(p.scope),[]);
  assert.deepEqual(s.recallExamples(p.scope),[]);
});

test("the shared deadline stops a hanging second request even if cancellation is ignored",async t=>{
  const {p,controls,calls,s,choices,exchange}=setup(t);
  await p.command("on");
  await p.command("feedback test/local");
  const deadline=new AbortController();
  const timeout=AbortSignal.timeout;
  t.mock.method(AbortSignal,"timeout",ms=>ms===8000?deadline.signal:timeout(ms));
  controls.respond=({questions})=>{
    if(questions===feedbackQuestions)return result("success","correction");
    deadline.abort();
    return new Promise(()=>{});
  };
  await exchange();
  assert.equal(calls.length,2);
  assert.equal(choices.length,1);
  assert.equal(experiences(s,p.scope).total,0);
});
