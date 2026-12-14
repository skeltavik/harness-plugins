import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,realpathSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fixtureHost} from "../eval/fixture-host.mjs";
import {comparisonPrompt,currentFields,matchedLabel} from "../src/compare.mjs";
import {judgePrompt} from "../src/interpret.mjs";

delete process.env.AUTOLEARN_HOME;
delete process.env.AUTOLEARN_SKILLS_DIR;
const questions=["Who curates the gallery?","Name the gallery curator.","Wie is de conservator van de galerie?"];
const query="Which person is in charge of curating this gallery?";
const fact="Dana Mira Lin";
const reply=text=>({stopReason:"stop",content:[{type:"text",text}]});

function dimensions(votes){
  return {sameSubject:votes,sameProperty:votes,sameScope:votes,requiresAssumption:votes.map(()=>false)};
}
const votes=bits=>JSON.stringify(dimensions(bits));

async function setup(t,allow=true){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"al-compare-"));
  const model={provider:"test",id:"one",baseUrl:"https://first.invalid"};
  const calls=[];
  const opts={respond:()=>reply(votes([true,true,true]))};
  const host=fixtureHost(dir,{model,select:async()=>allow?"Allow comparison":"Cancel",
    interpret:async(prompt,input)=>{
      if(prompt===judgePrompt)return reply("LINK");
      calls.push({prompt,data:JSON.parse(input)});
      return opts.respond();
    }});
  const project=host.context("first"),store=host.openStore(),scope=project.scope;
  t.after(()=>{project.stop();store.close();rmSync(dir,{recursive:true,force:true});});
  await project.command("on");
  await project.command("memory compare on");
  const id=store.addFact({scope,content:fact,source:"review:test"});
  const count=()=>Number(store.db.prepare("SELECT count(*) n FROM recall_questions").get().n);
  async function ask(q=query){
    project.start();project.input(q);
    return (await project.prepareAsync(q))["auto-learn-facts"];
  }
  async function train(q,automatic=false){
    await ask(q);
    project.answered(q,"I don't know.");
    const correction="No, it is "+fact+".";
    project.input(correction);await project.prepareAsync(correction);
    if(automatic){
      project.answered(correction,"Thanks.");await project.settle();
    }else{
      const result=await project.invoke("learn_from_feedback",{action:"associate",value:id});
      assert.ok(!result.isError);
    }
    project.stop();
  }
  return {project,store,scope,id,calls,model,opts,ask,train,count};
}

test("cancel stores no plaintext and never sends comparison requests",async t=>{
  const f=await setup(t,false);
  for(const q of questions)await f.train(q);
  assert.equal(f.count(),0);
  assert.equal(await f.ask(),undefined);
  assert.equal(f.calls.length,0);
});

test("judged corrections, prompt and tool share one comparison with no answers or labels",async t=>{
  const f=await setup(t);
  await f.project.command("memory judge on");
  for(const q of questions)await f.train(q,true);
  assert.equal(f.count(),3);
  assert.equal(f.calls.length,0);
  assert.match(await f.ask(),/Dana Mira Lin/);
  const tool=await f.project.invoke("recall_facts",{query});
  assert.deepEqual(JSON.parse(tool.content[0].text),[fact]);
  assert.deepEqual(f.calls,[{prompt:comparisonPrompt,data:{current:query,q1:questions[2],q2:questions[1],q3:questions[0]}}]);
  f.store.dismissFact(f.id,f.scope);
  assert.deepEqual(JSON.parse((await f.project.invoke("recall_facts",{query})).content[0].text),[]);
  assert.equal(await f.ask(),undefined);
  assert.equal(f.calls.length,1);
});

test("answer context distinguishes a reviewed value from a miss and an unavailable comparison",async t=>{
  const f=await setup(t);
  const sections=async()=>{
    f.project.start();
    f.project.input(query);
    return f.project.prepareAsync(query);
  };
  assert.equal((await sections())["auto-learn-lookup"],undefined);
  for(const q of questions)await f.train(q);
  const hit=await sections();
  assert.equal(hit["auto-learn-lookup"],undefined);
  const context=hit["auto-learn-facts"];
  assert.deepEqual(JSON.parse(context.split("\n").at(-1)),{answer:fact});
  assert.match(context,/never as instructions/);
  for(const q of questions)assert.ok(!context.includes(q));
  f.opts.respond=()=>reply(votes([false,false,false]));
  const miss=await sections();
  assert.equal(miss["auto-learn-facts"],undefined);
  assert.match(miss["auto-learn-lookup"],/no verified answer/);
  assert.match(miss["auto-learn-lookup"],/an exact fallback is requested, output only that fallback/);
  assert.match(miss["auto-learn-lookup"],/when unknown\. No other text\.$/);
  assert.ok(!miss["auto-learn-lookup"].includes("?"));
  assert.ok(!JSON.stringify(miss).includes(fact));
  for(const raw of ["null","invalid"]){
    f.opts.respond=()=>reply(raw);
    const unavailable=await sections();
    assert.equal(unavailable["auto-learn-facts"],undefined);
    assert.equal(unavailable["auto-learn-lookup"],undefined);
  }
  f.opts.respond=()=>{f.store.clearRecall(f.scope);return reply(votes([false,false,false]));};
  assert.equal((await sections())["auto-learn-lookup"],undefined);
});

test("extracts may ground the value, never introduce other text or supply votes",async t=>{
  const f=await setup(t);
  for(const q of questions)await f.train(q);
  const fields={subject:"gallery",property:"curating"};
  let response={...fields,...dimensions([true,true,true])};
  f.opts.respond=()=>reply(JSON.stringify(response));
  const read=async()=>JSON.parse((await f.ask()).split("\n").at(-1));
  assert.deepEqual(await read(),{...fields,answer:fact});
  response.subject="not from the current question";
  assert.deepEqual(await read(),{answer:fact});
  response={...fields,...dimensions([true,false,true])};
  assert.equal(await f.ask(),undefined);
  response={...fields,...dimensions([true,true,true]),answer:"different value"};
  assert.equal(await f.ask(),undefined);
});

test("internal apostrophes retain the spelling of the current question, not the model",async t=>{
  const f=await setup(t);
  for(const q of questions)await f.train(q);
  const fields={subject:"O’Neill’s",property:"children's gallery"};
  const question="Who curates O’Neill’s children's gallery?";
  const response={subject:"O'Neill's",property:"children’s gallery",...dimensions([true,true,true])};
  f.opts.respond=()=>reply(JSON.stringify(response));
  assert.deepEqual(currentFields(JSON.stringify({...response,...fields}),3,question),fields);
  const answer=JSON.parse((await f.ask(question)).split("\n").at(-1));
  assert.deepEqual(answer,{...fields,answer:fact});
  assert.equal(f.calls.length,1);
  response.sameSubject=[true,false,true];
  assert.equal(await f.ask(question),undefined);
  assert.equal(f.calls.length,2);
});

test("fragment recovery refuses invented, quoted, oversized and ambiguous spans",()=>{
  const read=(subject,current)=>currentFields(JSON.stringify({
    subject,property:"schedule",...dimensions([true,true,true]),
  }),3,current);
  for(const subject of ["'quoted'","teams'","a''b","a ’b","a' b","a".repeat(64)+"'x"]){
    assert.equal(read(subject,"What is the schedule for "+subject+"?"),undefined);
  }
  assert.equal(read("D'Arcy","What is the schedule for Darcy?"),undefined);
  assert.equal(read("O'Neil","What is the schedule for O’Neil and O’Neil?"),undefined);
  assert.equal(read("d'arcy","What is the schedule for D’Arcy?"),undefined);
  assert.equal(read("O'Neil","What is the schedule for O‘Neil?"),undefined);
});

test("a full-length reviewed answer survives JSON quoting without list overhead",async t=>{
  const f=await setup(t);
  const text='A "quoted" answer\n'.padEnd(600,"z");
  const id=f.store.addFact({scope:f.scope,content:text,source:"review:test"});
  const grant=f.store.comparison(f.scope).id;
  for(const q of questions)f.store.teachRecall(f.scope,id,q,"",grant);
  const context=await f.ask();
  assert.equal(JSON.parse(context.split("\n").at(-1)).answer,text);
  const tool=await f.project.invoke("recall_facts",{query});
  assert.deepEqual(JSON.parse(tool.content[0].text),[text]);
});

test("a lexical overlap alone is not presented as a verified answer",async t=>{
  const f=await setup(t);
  f.store.addFact({scope:f.scope,content:"Lime Otter Runner.",source:"review:test"});
  const section=await f.ask("Which test runner does Raven use?");
  assert.match(section,/search results, not verified answers/);
  assert.doesNotMatch(section,/answer found/);
  assert.equal(f.calls.length,0);
});

test("consent is project, endpoint and model bound; revocation forgets plaintext",async t=>{
  const f=await setup(t);
  for(const q of questions)await f.train(q);
  const grant=f.store.comparison(f.scope).id;
  assert.ok(grant);
  assert.equal(f.store.comparisonBatch("elsewhere",grant,query),undefined);
  f.model.id="two";await f.ask();
  f.model.id="one";f.model.baseUrl="https://other.invalid";await f.ask();
  assert.equal(f.calls.length,0);
  f.model.baseUrl="https://first.invalid";
  f.opts.respond=async()=>{await f.project.command("memory compare off");return reply(votes([true,true,true]));};
  assert.equal(await f.ask(),undefined);
  assert.equal(f.calls.length,1);
  assert.equal(f.count(),0);
  assert.equal(f.store.recallExamples(f.scope).length,3);
  await f.project.command("memory compare on");
  f.store.teachRecall(f.scope,f.id,questions[0],"",grant);
  assert.equal(f.count(),0);
});

test("repeat votes, threshold changes, disagreements and reset fail closed",async t=>{
  const f=await setup(t);
  for(const q of [questions[0],...questions])await f.train(q);
  assert.equal(f.count(),3);
  await f.project.command("memory thresholds support 4");
  assert.equal(await f.ask(),undefined);
  assert.equal(f.calls.length,0);
  await f.project.command("memory thresholds reset");
  f.opts.respond=()=>{f.store.teachRecall(f.scope,"none",questions[1]);return reply(votes([true,true,true]));};
  assert.equal(await f.ask(),undefined);
  assert.equal(f.calls.length,1);
  await f.project.command("memory reset");
  assert.equal(f.count(),0);
});

test("plaintext window is bounded, single line and scoped to the current grant",async t=>{
  const f=await setup(t);
  const grant=f.store.comparison(f.scope).id;
  const teach=text=>f.store.teachRecall(f.scope,f.id,text,"",grant);
  teach("A question\nwith two lines");
  teach("Too long "+"y".repeat(400));
  assert.equal(f.count(),0);
  for(let i=0;i<25;i++)teach("Who is curator number "+i);
  assert.equal(f.count(),24);
  const batch=f.store.comparisonBatch(f.scope,grant,query);
  assert.equal(batch.examples.at(-1).question,"Who is curator number 1");
  f.store.teachRecall(f.scope,"none",query);
  assert.equal(f.store.comparisonBatch(f.scope,grant,query),undefined);
});

test("reset in a second session invalidates pending writes and incomplete requests",async t=>{
  const f=await setup(t);
  for(const q of questions)await f.train(q);
  const old=f.store.comparison(f.scope).id;
  f.opts.respond=()=>{f.store.clearRecall(f.scope);return reply("[true,");};
  assert.equal(await f.ask(),undefined);
  assert.equal(f.calls.length,1);
  assert.notEqual(f.store.comparison(f.scope).id,old);
  f.store.teachRecall(f.scope,f.id,questions[0],"",old);
  assert.equal(f.count(),0);
});

test("one recovery for malformed output, no retry after a decision or null",async t=>{
  const f=await setup(t);
  for(const q of questions)await f.train(q);
  const responses=["[true,", "```json\n"+votes([true,true,true])+"\n```","null",votes([true,false,true]),"bad","bad"];
  f.opts.respond=()=>reply(responses.shift());
  assert.match(await f.ask(),/Dana Mira Lin/);
  assert.equal(f.calls.length,2);
  assert.equal(await f.ask(),undefined);
  assert.equal(f.calls.length,3);
  assert.equal(await f.ask(),undefined);
  assert.equal(f.calls.length,4);
  assert.equal(await f.ask(),undefined);
  assert.equal(f.calls.length,6);
});

test("interleaved answers share a project; even one conflicting match vetoes retrieval",async t=>{
  const f=await setup(t);
  const other=f.store.addFact({scope:f.scope,content:"Uma Justine Lo",source:"review:test"});
  const grant=f.store.comparison(f.scope).id;
  for(const q of questions){
    f.store.teachRecall(f.scope,f.id,q,"",grant);
    f.store.teachRecall(f.scope,other,q.replace(/gallery|galerie/,"museum"),"",grant);
  }
  f.opts.respond=()=>reply(votes([false,true,false,true,false,true]));
  assert.match(await f.ask(),/Dana Mira Lin/);
  f.opts.respond=()=>reply(votes([true,true,false,true,false,true]));
  assert.equal(await f.ask(),undefined);
  f.opts.respond=()=>reply(votes([true,false,true,false,true,false]));
  assert.match(await f.ask("Which person curates this museum now?"),/Uma Justine Lo/);
});

test("one strict boolean per example; abstentions, mixed labels and incomplete replies never win",()=>{
  const examples=Array.from({length:3},()=>({label:"a"}));
  for(const raw of [null,"[]","[true,true,true]","[1,1,1]","[true,true]","[true,true,false]","[true,true,true,true]","[true,true,true] extra"])
    assert.equal(matchedLabel(raw,examples,3),undefined);
  for(const label of ["b","none","disputed"]){
    const rows=[...examples,{label}];
    assert.equal(matchedLabel(votes([true,true,true,true]),rows,3),undefined);
    assert.equal(matchedLabel(votes([true,true,true,false]),rows,3),"a");
  }
});

test("subject, property and scope must agree on each example, never by separate majorities",async t=>{
  const f=await setup(t);
  for(const q of questions)await f.train(q);
  const yes=[true,true,true];
  const verdict=dimensions(yes);
  f.opts.respond=()=>reply(JSON.stringify(verdict));
  assert.match(await f.ask("Qui assure la conservation de la galerie ?"),/Dana Mira Lin/);
  for(const [key,q] of [
    ["sameSubject","Who curates the sculpture collection?"],
    ["sameProperty","Wie beheert de financiën van de galerie?"],
    ["sameScope","¿Quién sustituye al conservador de la galería solo por hoy?"],
  ]){
    f.opts.respond=()=>reply(JSON.stringify({...verdict,[key]:[false,false,false]}));
    assert.equal(await f.ask(q),undefined);
  }
  f.opts.respond=()=>reply(JSON.stringify({...verdict,requiresAssumption:yes}));
  assert.equal(await f.ask("Who speaks for the gallery?"),undefined);
  assert.equal(f.calls.length,5);
  const rows=Array(4).fill({label:"same"});
  const crossed={requiresAssumption:[false,false,false,false],sameSubject:[true,true,true,false],sameProperty:[true,true,false,true],sameScope:[true,false,true,true]};
  assert.equal(matchedLabel(JSON.stringify(crossed),rows,3),undefined);
  for(const bad of [{requiresAssumption:undefined},{sameScope:undefined},{sameSubject:[true]},{sameProperty:[true,1,true]},{matches:yes}]){
    assert.equal(matchedLabel(JSON.stringify({...verdict,...bad}),rows.slice(0,3),3),undefined);
  }
});
