import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { fixtureHost } from "../eval/fixture-host.mjs";
import { guardianSelection } from "../src/helpers.ts";

function setup(t,registry={}){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"al-guardian-"));
  const file=join(dir,"auto-mode.json");
  const config={enabled:false,classifier:"fixture/classifier",similarityBackend:"embeddings",embeddingModel:"local/harrier"};
  writeFileSync(file,JSON.stringify(config));
  const approvals=[];
  let approve=false, baseUrl="http://127.0.0.1:8000/v1";
  const host=fixtureHost(dir,{
    select:async(title,choices)=>{approvals.push(title);return approve?choices[1]:choices[0];},
    registry:{ getProvider:()=>({baseUrl}), ...registry },
  });
  const a=host.context("one"),b=host.context("two"),store=host.openStore();
  a.start();
  t.after(()=>{a.stop();store.close();rmSync(dir,{recursive:true,force:true});});
  return {a,b,store,dir,file,config,approvals,host,approve:()=>{approve=true;},endpoint:value=>{baseUrl=value;}};
}

test("Guardian import is consented, project scoped, pinned and independent of Guardian activation",async t=>{
  const {a,b,store,file,config,approvals,approve}=setup(t);
  const key="helpers:"+a.scope;
  await a.command("memory guardian on");
  assert.equal(store.get(key,null),null);
  assert.match(approvals[0],/local\/harrier/);
  approve();
  await a.command("memory guardian on");
  const saved=store.get(key,null);
  assert.deepEqual(saved,{decision:"fixture/classifier",embedding:"local/harrier",endpoint:"http://127.0.0.1:8000/v1/embeddings"});
  assert.equal(store.get("mode","off"),"off");
  assert.equal(store.get("helpers:"+b.scope,null),null);
  assert.deepEqual(JSON.parse(readFileSync(file,"utf8")),config);
  writeFileSync(file,JSON.stringify({...config,classifier:"fixture/missing"}));
  await a.command("memory guardian on");
  assert.deepEqual(store.get(key,null),saved);
  await a.command("memory embedding local/alternate");
  assert.equal(store.get(key,null).decision,saved.decision);
  assert.equal(store.get(key,null).embedding,"local/alternate");
  await a.command("memory decision off");
  assert.equal(store.get(key,null).decision,"");
  await a.command("memory decision fixture/classifier");
  assert.equal(store.get(key,null).decision,saved.decision);
  await a.command("memory guardian off");
  assert.deepEqual(store.get(key,null),{decision:"",embedding:"",endpoint:""});
});

test("no guessed model or remote endpoint; resolve the explicit host embedding selector",async t=>{
  const {a,store,dir,file,config,approve,endpoint}=setup(t);
  approve();
  writeFileSync(file,JSON.stringify({...config,embeddingModel:"auto"}));
  writeFileSync(join(dir,"settings.json"),JSON.stringify({embeddingModel:{provider:"local",id:"other"}}));
  assert.equal(guardianSelection(dir).embedding,"local/other");
  endpoint("https://remote.invalid/v1");
  await a.command("memory guardian on");
  assert.equal(store.get("helpers:"+a.scope,null),null);
  writeFileSync(file,JSON.stringify({...config,classifier:"auto"}));
  assert.throws(()=>guardianSelection(dir));
});

test("approved decision model judges corrections without a chat judge and cannot approve new facts",async t=>{
  let score=0.98;
  const calls=[];
  const {a,store,approve}=setup(t,{classify:async(model,{state,questions},options)=>{
    calls.push({model,state,questions,session:options.sessionId});
    return {stopReason:"stop",answers:{link:{type:"bool",probability:score}}};
  }});
  approve();
  await a.command("on");
  await a.command("memory decision fixture/classifier");
  const content="Nightly service team.";
  const id=store.addFact({scope:a.scope,content,source:"review:test"});
  async function correct(question,reply){
    a.input(question);a.answered(question,"I don't know.");
    a.input(reply);await a.prepareAsync(reply);
    a.answered(reply,"Thanks");await a.settle();
  }
  await correct("Where should exports go?","Actually, the nightly service team.");
  assert.equal(calls[0].session,"one");
  assert.equal(calls[0].state.fact,content);
  assert.deepEqual(store.recallExamples(a.scope).map(e=>e.label),[id]);
  score=0.7;
  await correct("Who should approve invoices?","Actually, the nightly service team.");
  await correct("Who handles urgent requests?","Actually, the legal department.");
  await a.command("memory decision off");
  await correct("Who repairs printers?","Actually, the nightly service team.");
  assert.equal(calls.length,2);
  assert.equal(store.recallExamples(a.scope).length,1);
  assert.equal(store.listFacts(a.scope).length,1);
});

test("local similarity proposes candidates; only a unique high-confidence decision retrieves a direct answer",async t=>{
  const query="Wie beheert de webwinkel?",content="Online storefront owner: Blue group.";
  const requests=[],judgments=[];
  let malformed=false,ambiguous=false,revoke=false;
  const server=createServer(async(req,res)=>{
    let body="";
    for await(const chunk of req)body+=chunk;
    const {input,model}=JSON.parse(body);
    requests.push({url:req.url,input,model});
    const data=input.map((_,index)=>({index,embedding:[1,0]})).reverse();
    if(malformed)data[1].embedding=[0,0];
    res.setHeader("Content-Type","application/json");
    res.end(JSON.stringify({data}));
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{if(server.listening)server.close();});
  const {a,b,store,approve,endpoint}=setup(t,{
    getProviderAuth:async()=>undefined,
    classify:async(_model,{state,questions})=>{
      judgments.push(state);
      const answers=Object.fromEntries(Object.keys(questions).map(k=>[k,{
        type:"bool",probability:ambiguous||state[k]===content?0.98:0.01,
      }]));
      if(revoke)await a.command("memory guardian off");
      return {stopReason:"stop",answers};
    },
  });
  const url="http://127.0.0.1:"+server.address().port+"/v1";
  endpoint(url);
  const add=(scope,content)=>store.addFact({scope,content,source:"review:test"});
  const id=add(a.scope,content);
  add(a.scope,"Online storefront opening time: noon.");
  add(b.scope,"Foreign observation.");
  async function ask(text=query,source="interactive"){
    a.input(text,source);return (await a.prepareAsync(text))["auto-learn-facts"];
  }
  await a.command("on");
  assert.equal(await ask(),undefined);
  approve();await a.command("memory guardian on");
  await ask(query,"rpc");
  await ask("Who is the storefront owner?");
  assert.equal(requests.length,0);
  assert.match(await ask(),/Blue group/);
  assert.equal(requests[0].url,"/v1/embeddings");
  assert.equal(requests[0].model,"harrier");
  assert.equal(requests[0].input.length,3);
  assert.ok(!requests[0].input.includes("Foreign observation."));
  assert.equal((await a.invoke("recall_facts",{query})).details.count,1);
  assert.equal(requests.length,1);
  assert.equal(judgments.length,1);
  assert.deepEqual(store.recallExamples(a.scope),[]);
  ambiguous=true;
  assert.equal(await ask(),undefined);
  ambiguous=false;malformed=true;
  assert.equal(await ask(),undefined);
  assert.equal(judgments.length,2);
  malformed=false;
  endpoint(url+"/changed");
  assert.equal(await ask(),undefined);
  assert.equal(requests.length,3);
  endpoint(url);
  store.teachRecall(a.scope,"none",query);
  assert.equal(await ask(),undefined);
  assert.equal(requests.length,3);
  store.clearRecall(a.scope);
  revoke=true;
  assert.equal(await ask(),undefined);
  assert.equal(judgments.length,3);
  assert.ok(store.activeFact(a.scope,id));
  server.close();
  await once(server,"close");
  await a.command("memory guardian on");
  assert.equal(await ask(),undefined);
  assert.match(await ask("Who is the storefront owner?"),/Blue group/);
  assert.equal(judgments.length,3);
});
