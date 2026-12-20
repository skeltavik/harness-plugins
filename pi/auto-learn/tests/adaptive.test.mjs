import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,realpathSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fixtureHost} from "../eval/fixture-host.mjs";
import {adaptiveTrial} from "../eval/adaptive.mjs";
import {comparisonDecision,comparisonPrompt} from "../src/compare.mjs";
import {judgePrompt} from "../src/interpret.mjs";

const question="Who leads the Osprey inspection?";
const probe="Who directs the Osprey inspection?";
const content="Pine Nectar Vale";
const correction="The correct lead is "+content+".";
const reply=text=>({stopReason:"stop",content:[{type:"text",text}]});
const positive=(n=1)=>({subject:"Osprey",property:"directs",sameSubject:Array(n).fill(true),
  sameProperty:Array(n).fill(true),sameScope:Array(n).fill(true),requiresAssumption:Array(n).fill(false)});

async function setup(t,{compare=true,expires_at=null}={}){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"auto-adaptive-"));
  const model={provider:"unfamiliar",id:"language",api:"custom",baseUrl:"https://service.invalid"};
  const controls={approve:true,result:n=>positive(n)},calls=[];
  const host=fixtureHost(dir,{model,select:async(_title,options)=>{
    if(options.includes("Allow comparison"))return "Allow comparison";
    if(options.includes("Link fact"))return controls.approve?"Link fact":"Skip";
    return options[0];
  },interpret:async(prompt,input)=>{
    if(prompt===judgePrompt)return reply("LINK");
    assert.equal(prompt,comparisonPrompt);
    const data=JSON.parse(input);
    calls.push(data);
    return reply(JSON.stringify(await controls.result(Object.keys(data).length-1)));
  }});
  const p=host.context("alpha"),s=host.openStore(),scope=p.scope;
  t.after(()=>{p.stop();s.close();rmSync(dir,{recursive:true,force:true});});
  p.start();
  await p.command("on");
  await p.command("feedback review");
  await p.command("memory suggest on");
  if(compare)await p.command("memory compare on");
  const id=s.addFact({scope,content,source:"review:fixture",expires_at});
  async function link(text=correction){
    p.start();
    p.input(question);
    p.answered(question,"Unknown");
    p.input(text);
    await p.prepareAsync(text);
    p.answered(text,"OK");
    await p.settle();
    p.stop();
  }
  async function ask(q=probe){
    p.start();
    p.input(q);
    return (await p.prepareAsync(q))["auto-learn-facts"];
  }
  const count=()=>s.db.prepare("SELECT count(*) n FROM recall_confirmations").get().n;
  const grant=()=>s.comparison(scope).id;
  return {p,s,id,scope,host,grant,count,ask,link,model,controls,calls};
}

test("fresh Pi sessions with actual review dialogs, scripted decisions and archived scores",async()=>{
  const {matrix,replayed,replay}=await adaptiveTrial();
  assert.deepEqual(matrix.map(r=>r.approvals),[0,1,2,3]);
  assert.deepEqual(matrix.map(r=>r.hits),[0,2,2,2]);
  assert.deepEqual(matrix.map(r=>r.wrong),[0,0,0,0]);
  assert.deepEqual(matrix.map(r=>r.comparisons),[0,7,7,9]);
  assert.equal(replayed,6);
  assert.deepEqual(replay,{approvals:2,comparisons:3,hits:3,wrong:0});
});

test("one interactive approval binds the question to the reviewed value, never to a different tool query",async t=>{
  const {s,p,host,scope,controls,link,ask,count,calls}=await setup(t);
  assert.equal(await ask(),undefined);
  controls.approve=false;
  await link();
  assert.equal(count(),0);
  assert.equal(await ask(),undefined);
  controls.approve=true;
  await link();
  assert.equal(count(),1);
  assert.match(await ask(),/Pine Nectar Vale/);
  assert.deepEqual(calls,[{current:probe,q1:question}]);
  assert.match(host.messages.at(-1),/explicitly confirmed/);
  const tool=async query=>JSON.parse((await p.invoke("recall_facts",{query})).content[0].text);
  assert.deepEqual(await tool(probe),[content]);
  assert.deepEqual(await tool("Who directs the Condor inspection?"),[]);
  assert.equal(s.comparisonBatch("elsewhere",s.comparison(scope).id,probe),undefined);
  const evidence=JSON.stringify(s.db.prepare("SELECT * FROM recall_confirmations").all());
  for(const text of [content,question,correction,probe])assert.ok(!evidence.includes(text));
  await p.command("memory status");
  assert.match(host.messages.at(-1),/"oneConfirmedLink":true/);
});

test("no plaintext by default and no backfill or elevation of an older grant",async t=>{
  const {s,p,scope,link,ask,count,calls}=await setup(t,{compare:false});
  await link();
  assert.equal(s.db.prepare("SELECT count(*) n FROM recall_questions").get().n,0);
  await p.command("memory compare on");
  assert.equal(await ask(),undefined);
  const access=s.comparison(scope);
  delete access.adaptive;
  s.set("compare:"+scope,access);
  s.clearRecall(scope);
  await link();
  assert.equal(count(),0);
  assert.equal(await ask(),undefined);
  await p.command("memory compare on");
  assert.equal(await ask(),undefined);
  assert.equal(calls.length,0);
  await link();
  assert.match(await ask(),/Pine Nectar Vale/);
  await p.command("memory compare off");
  assert.equal(count(),0);
  assert.equal(s.db.prepare("SELECT count(*) n FROM recall_questions").get().n,0);
  assert.equal(await ask(),undefined);
});

test("automatic judges, direct seeding and conversational tool confirmations stay weak",async t=>{
  const {s,p,scope,id,link,ask,count,calls,grant}=await setup(t);
  await p.command("memory judge on");
  await link();
  assert.equal(s.recallExamples(scope).length,1);
  assert.equal(await ask(),undefined);
  s.clearRecall(scope);
  s.teachRecall(scope,id,question,"",grant());
  assert.equal(await ask(),undefined);
  s.clearRecall(scope);
  s.linkSuggestion(scope,question,correction,{id,content},"",{reviewed:true},grant());
  assert.equal(await ask(),undefined);
  s.clearRecall(scope);
  s.addFact({scope,content,source:"review:conversation"},null,question,"",grant());
  assert.equal(await ask(),undefined);
  assert.equal(calls.length,0);
  assert.equal(count(),0);
});

test("explicit thresholds including three and legacy records survive unrelated edits",async t=>{
  const {s,p,scope,link,ask,calls}=await setup(t);
  await link();
  await p.command("memory thresholds support 4");
  assert.equal(await ask(),undefined);
  await p.command("memory thresholds support 3");
  await p.command("memory thresholds similarity .65");
  assert.equal(await ask(),undefined);
  s.set("thresholds:"+scope,s.thresholds(scope));
  assert.equal(await ask(),undefined);
  assert.equal(calls.length,0);
  await p.command("memory thresholds reset");
  await p.command("memory thresholds similarity .6");
  assert.match(await ask(),/Pine Nectar Vale/);
});

test("negations and one-off instructions do not establish or activate single-link evidence",async t=>{
  const {s,scope,link,ask,count,calls}=await setup(t);
  for(const text of ["Only today use "+content,"Do not use "+content,"Gebruik tijdelijk "+content]){
    await link(text);
    assert.equal(count(),0);
    assert.equal(s.recallExamples(scope).length,0);
    assert.equal(await ask(),undefined);
    s.clearRecall(scope);
  }
  await link();
  for(const q of ["Who does not lead the Osprey inspection?","Who directs the Osprey inspection today?",
    "Wie leidt tijdelijk de inspectie van Osprey?","Who leads? Who directs the Osprey inspection?"])
    assert.equal(await ask(q),undefined);
  assert.equal(calls.length,0);
});

test("subject, property, scope, implication and each alternative have independent vetoes",()=>{
  const decide=(row,examples=[{label:"a",confirmed:true}])=>comparisonDecision(JSON.stringify(row),examples,3,probe);
  assert.equal(decide(positive()).basis,"confirmed");
  for(const patch of [{subject:"invented"},{property:""},{property:"Osprey"},{sameScope:[false]},
    {sameSubject:[false]},{sameProperty:[false]},{requiresAssumption:[true]},{requiresAssumption:undefined}])
    assert.equal(decide({...positive(),...patch}),undefined);
  for(const other of ["b","none","disputed"]){
    const examples=[{label:"a",confirmed:true},{label:other}];
    assert.equal(decide(positive(2),examples),undefined);
    assert.equal(decide({...positive(2),requiresAssumption:[false,true]},examples),undefined);
    assert.equal(decide({...positive(2),sameSubject:[true,false]},examples).label,"a");
    assert.equal(decide({...positive(2),sameSubject:[false,true]},examples),undefined);
  }
});

test("a contradictory review disputes the original and withdraws its confirmation",async t=>{
  const {s,scope,link,ask,count}=await setup(t);
  await link();
  s.addFact({scope,content:"Silver Dawn Trail",source:"review:fixture"});
  await link("The correct lead is Silver Dawn Trail.");
  assert.equal(count(),0);
  assert.equal(s.recallExamples(scope)[0].label,"disputed");
  assert.equal(await ask(),undefined);
});

test("a comparison is revalidated at consumption and after a capability or grant change",async t=>{
  const {s,p,scope,model,link,ask,count,calls,controls}=await setup(t);
  await link();
  model.id="replacement";
  assert.equal(await ask(),undefined);
  assert.equal(calls.length,0);
  model.id="language";
  controls.result=()=>{s.clearRecall(scope);return positive();};
  assert.equal(await ask(),undefined);
  assert.equal(count(),0);
  assert.deepEqual(JSON.parse((await p.invoke("recall_facts",{query:probe})).content[0].text),[]);
});

test("fact revision, deletion, dismissal, expiry and window eviction invalidate proof",async t=>{
  for(const change of ["revision","deletion","dismiss","expire","window"]){
    const expires_at=Date.now()+60000;
    const {s,id,scope,link,ask,count,grant}=await setup(t,{expires_at});
    await link();
    assert.equal(count(),1);
    if(change==="revision")s.db.prepare("UPDATE facts SET content=? WHERE id=?").run("Snow Coast Echo",id);
    if(change==="deletion")s.db.prepare("DELETE FROM facts WHERE id=?").run(id);
    if(change==="dismiss")s.dismissFact(id,scope);
    if(change==="expire"){
      const clock=t.mock.method(Date,"now",()=>expires_at+1);
      assert.equal(s.comparisonBatch(scope,grant(),probe),undefined);
      s.pruneFacts();
      clock.mock.restore();
    }
    if(change==="window")for(let i=0;i<24;i++)s.teachRecall(scope,"none","Which example is number "+i+"?","",grant());
    assert.equal(count(),0,change);
    assert.equal(await ask(),undefined,change);
  }
});

test("no carry-over from a different role, even on the same team",async t=>{
  const {link,controls,ask}=await setup(t);
  await link();
  controls.result=()=>({...positive(),property:"call",requiresAssumption:[true]});
  assert.equal(await ask("Who do I call about an Osprey inspection?"),undefined);
  controls.result=()=>({...positive(),property:"appelle",sameProperty:[false]});
  assert.equal(await ask("Qui appelle le responsable de l’inspection Osprey ?"),undefined);
});

test("incomplete or stale provenance never qualifies, even with a correct label",async t=>{
  const {s,link,ask,count}=await setup(t);
  await link();
  assert.equal(count(),1);
  s.db.prepare("UPDATE recall_confirmations SET stamp=?").run("unverified");
  assert.equal(await ask(),undefined);
});

test("pending contradictory knowledge suspends single-link comparisons",async t=>{
  const {s,scope,link,ask,id}=await setup(t);
  s.dismissFact(id,scope);
  s.addFact({scope,content:"Duty = Pine Nectar Vale",source:"review:test"});
  await link("Duty = Pine Nectar Vale");
  assert.match(await ask(),/Pine Nectar Vale/);
  const pending=s.stage("fact",{scope,content:"Duty = New Orange Harbor"});
  assert.equal(await ask(),undefined);
  s.discard(pending);
  assert.match(await ask(),/Pine Nectar Vale/);
});

test("conflicting weak evidence and missing verbatim fields survive neither prompt nor tool selection",async t=>{
  const {s,scope,grant,link,ask,controls,p}=await setup(t);
  await link();
  controls.result=()=>({...positive(),subject:"unavailable"});
  assert.equal(await ask(),undefined);
  controls.result=n=>positive(n);
  s.teachRecall(scope,"none","Who oversees the Osprey inspection?","",grant());
  assert.equal(await ask(),undefined);
  assert.deepEqual(JSON.parse((await p.invoke("recall_facts",{query:probe})).content[0].text),[]);
});

test("a stricter support setting also constrains local word-order retrieval",async t=>{
  const {s,p,id,scope}=await setup(t);
  for(const period of ["spring","summer","winter"])
    s.teachRecall(scope,id,"Which team handles deliveries during "+period+"?");
  const q="Which team handles deliveries during autumn?";
  assert.equal(s.lookup(scope,q).linked,true);
  await p.command("memory thresholds support 4");
  assert.deepEqual(s.lookup(scope,q).facts,[]);
  await p.command("memory thresholds reset");
  assert.equal(s.lookup(scope,q).linked,true);
});
