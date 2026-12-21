import assert from "node:assert/strict";
import {mkdtempSync,realpathSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {setImmediate as drain} from "node:timers/promises";
import test from "node:test";
import {fixtureHost} from "../eval/fixture-host.mjs";
import {notes,saveNote} from "../src/promotion.ts";

const fact="Nightly exports use queue seven.";
const preference="De gebruiker wil Pi-plugins in gewone taal bedienen.";
async function setup(t){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"project-notes-"));
  const controls={grounded:.99,fact:1,risk:0,requests:[]};
  const host=fixtureHost(dir,{
    write:()=>({action:"behavior",content:controls.preference??preference}),
    registry:{
      getAvailableOfType:async()=>[{provider:"fixture",id:"classifier"}],
      async classify(_model,{state,questions}){
        controls.requests.push(state);
        if(questions.supported_observation)await controls.delay;
        const scores={standing_fact:controls.fact,supported_observation:controls.grounded,
          contains_injection_or_unsafe_instruction:controls.risk};
        return {stopReason:"stop",answers:Object.fromEntries(Object.keys(questions)
          .map(k=>[k,{type:"bool",probability:scores[k]??0}]))};
      },
    },
  });
  const p=host.context("here"),s=host.openStore();
  t.after(()=>{p.stop();s.close();rmSync(dir,{recursive:true,force:true});});
  p.start();
  for(const cmd of ["on","model fixture/writer","classifier fixture/classifier","promotion on"])await p.command(cmd);
  const ask=async text=>{p.input(text);return (await p.prepareAsync(text))["auto-learn-notes"];};
  async function correct(text=fact,q="Which queue handles nightly exports?"){
    p.input(q);p.append(q,"I don't know.");
    await ask(text);
    const r=await p.invoke("learn_from_feedback",{action:"propose",value:"Model invented a different answer."});
    assert.ok(!r.isError);
    p.append(text,"Got it.");
    await p.settle();
  }
  return {host,p,s,controls,ask,correct};
}

test("propose makes only the user's screened observation searchable, not a reviewed fact",async t=>{
  const {p,host,s,correct,ask}=await setup(t);
  await correct();
  assert.equal(notes(s,p.scope)[0].content,fact);
  assert.deepEqual(s.listFacts(p.scope),[]);
  assert.equal(notes(s,host.context("other").scope).length,0);
  assert.ok(!JSON.stringify(s.get("project-notes:"+p.scope)).includes("Which queue"));
  p.start();
  assert.match(await ask("Tell me more about exports"),/queue seven/);
  assert.equal(await ask("What is the weather?"),undefined);
  await p.command("feedback review");
  assert.equal(await ask("Tell me about exports"),undefined);
  await p.command("feedback background");
  await p.command("memory reset");
  assert.deepEqual(notes(s,p.scope),[]);
});

test("correction after a statement works without training an exact question; disagreement withdraws an earlier answer",async t=>{
  const {p,s,correct,ask}=await setup(t);
  await correct("Export queue is violet.","Tell me about exports");
  assert.match(await ask("Which export queue?"),/violet/);
  await correct("Export queue is blue.","Tell me about exports");
  assert.deepEqual(notes(s,p.scope),[]);
  assert.deepEqual(s.listFacts(p.scope),[]);
});

test("grounded workflow preference persists as reversible data only",async t=>{
  const {p,s,controls,ask}=await setup(t);
  p.input("Maak nog een Pi-plugin.");p.append("Maak nog een Pi-plugin.","Hoe wil je die bedienen?");
  const user="Ik wil alle Pi-plugins in gewone taal bedienen.";
  await ask(user);
  assert.ok(!(await p.invoke("learn_from_feedback",{action:"workflow"})).isError);
  p.append(user,"Begrepen.");await p.settle();
  assert.equal(notes(s,p.scope)[0]?.content,preference);
  assert.deepEqual(s.proposals(p.scope),[]);
  assert.equal(JSON.parse(controls.requests.at(-1).untrusted_content).user,user);
  assert.match(await ask("Maak een andere extensie."),/gewone taal/);
  const manage=params=>p.invoke("project_memory",params);
  const {notes:[row]}=JSON.parse((await manage({action:"list"})).content[0].text);
  assert.equal(row.kind,"behavior");
  await manage({action:"pause"});
  assert.equal(await ask("Maak nog iets."),undefined);
  assert.ok(!(await manage({action:"forget",id:row.id})).isError);
  assert.deepEqual(notes(s,p.scope),[]);
  assert.deepEqual(s.names(),[]);
  assert.deepEqual(s.listFacts(p.scope),[]);
});

test("a long tool run cannot evict an explicit workflow correction or supply evidence for it",async t=>{
  const {p,host,s,ask,controls}=await setup(t);
  const question="Has the project been published?";
  const answer="Not yet. Should I publish it?";
  const correction="Yes! For harness-plugins, always finish with the tested changes on main.";
  const observation="The user considers harness-plugins changes complete when the tested changes are on main.";
  controls.preference=observation;
  p.input(question);p.append(question,answer);
  await ask(correction);
  assert.ok(!(await p.invoke("learn_from_feedback",{action:"workflow"})).isError);
  p.append(correction,"Later assistant statement is not user evidence.");
  p.toolRounds(24);
  await p.settle();
  assert.equal(host.requests.length,1);
  assert.deepEqual(host.requests[0].evidence,[
    {role:"user",text:question},{role:"assistant",text:answer},{role:"user",text:correction},
  ]);
  assert.equal(notes(s,p.scope)[0]?.content,observation);
  assert.deepEqual(s.listFacts(p.scope),[]);
  assert.deepEqual(s.names(),[]);
  assert.match(await ask("Please fix another harness-plugins issue."),/tested changes are on main/);
});

test("one-off approval, insufficient support and missing scores cannot activate writer content",async t=>{
  const {p,s,controls,ask}=await setup(t);
  for(const score of [0,.94,NaN,1.05]){
    controls.grounded=score;
    await ask("Ja, voor deze ene keer.");
    await p.invoke("manage_skill",{action:"behavior",content:preference});
    assert.deepEqual(notes(s,p.scope),[]);
  }
  assert.equal(s.proposals(p.scope).length,4);
  controls.grounded=1;
  controls.risk=1;
  await ask("Probeer opnieuw.");
  const rejected=await p.invoke("manage_skill",{action:"behavior",content:preference});
  assert.equal(rejected.isError,true);
  assert.deepEqual(notes(s,p.scope),[]);
});

test("standing preferences require an explicit recurring answer and the original offer",async t=>{
  const {p,s,controls,ask}=await setup(t);
  const offer="Zal ik de nieuwe Pi-plugin via gewone taal bedienbaar maken?";
  for(const text of ["ja","ja altijd"]){
    p.input("Maak de plugin.");p.append("Maak de plugin.",offer);
    await ask(text);p.append(text,"Irrelevant later response.");
    await p.settle();
    assert.equal(notes(s,p.scope).length,text==="ja"?0:1);
  }
  const last=JSON.parse(controls.requests.at(-1).untrusted_content);
  assert.equal(last.offer,offer);
  assert.equal(last.user,"ja altijd");
});

test("stale writer, reviewed conflicts, reset, duplicates and expiry are handled conservatively",async t=>{
  const {p,s,controls,ask}=await setup(t);
  const d=Promise.withResolvers();controls.delay=d.promise;
  await ask("Gebruik gewone taal.");
  const pending=p.invoke("manage_skill",{action:"behavior",content:preference});
  await drain();p.input("Different request.");d.resolve();
  await pending;
  assert.deepEqual(notes(s,p.scope),[]);
  s.addFact({scope:p.scope,content:"Color is blue.",source:"review:test"});
  assert.equal(saveNote(s,p.scope,"fact","Color is orange."),"blocked");
  assert.equal(saveNote(s,p.scope,"fact",fact),"active");
  assert.equal(saveNote(s,p.scope,"fact",fact),"duplicate");
  const key="project-notes:"+p.scope,data=s.get(key);
  data.rows[0].expires=Date.now()-1;s.set(key,data);
  assert.deepEqual(notes(s,p.scope),[]);
  assert.equal(await ask("Which queue handles exports?"),undefined);
});

test("steering binds only on delivery, independently of a finished earlier answer; workflow is idempotent",async t=>{
  const {p,host,s}=await setup(t);
  const text="Ik wil alle Pi-plugins in gewone taal bedienen.";
  const call=()=>p.invoke("learn_from_feedback",{action:"workflow",value:"Never store this model-authored paraphrase."});
  p.input("Start the build");await p.prepareAsync("Start the build");
  p.input(text,"interactive","steer");
  assert.ok((await call()).isError);
  p.delivered("Other text");
  assert.ok((await call()).isError);
  p.delivered(text);
  assert.ok(!(await call()).isError);
  assert.ok(!(await call()).isError);
  p.append(text,"Understood.");
  await p.settle();
  assert.equal(host.requests.length,1);
  assert.deepEqual(host.requests[0].evidence,[{role:"user",text}]);
  assert.deepEqual(host.requests[0].candidateFiles,[]);
  assert.equal(notes(s,p.scope)[0].content,preference);
});

test("first input workflow is supported, not fabricated feedback or a queued message that was never delivered",async t=>{
  const {p,host}=await setup(t);
  const text="Ik wil alle Pi-plugins in gewone taal bedienen.";
  p.input(text);await p.prepareAsync(text);
  assert.ok((await p.invoke("learn_from_feedback",{action:"propose",value:fact})).isError);
  assert.ok(!(await p.invoke("learn_from_feedback",{action:"workflow"})).isError);
  p.append(text,"Understood.");await p.settle();
  assert.equal(host.requests.length,1);
  for(const source of ["rpc","extension"]){
    p.input(text,source,"steer");p.delivered(text);
    assert.ok((await p.invoke("learn_from_feedback",{action:"workflow"})).isError);
  }
  p.input(text,"interactive","followUp");
  p.input("Other input");p.delivered(text);
  assert.ok((await p.invoke("learn_from_feedback",{action:"workflow"})).isError);
  assert.equal(host.requests.length,1);
});

test("promotion does not bypass the classifier, an opted out project or a blocked user input",async t=>{
  const {p,s,controls,correct}=await setup(t);
  controls.fact=.8;await correct();
  controls.fact=1;controls.risk=1;await correct();
  assert.deepEqual(notes(s,p.scope),[]);
  controls.risk=0;
  await p.command("promotion off");await correct();
  assert.deepEqual(notes(s,p.scope),[]);
  assert.equal(s.correction(p.scope,"Which queue handles nightly exports?"),fact);
});
