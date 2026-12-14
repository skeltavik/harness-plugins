import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fixtureHost } from "../eval/fixture-host.mjs";
import { decisionBinding, guardianSelection, searchReviewed } from "../src/helpers.ts";
import { defaults } from "../src/thresholds.mjs";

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
  assert.deepEqual(saved,{decision:"fixture/classifier",decisionBinding:decisionBinding({provider:"fixture",id:"classifier"}),embedding:"local/harrier",endpoint:"http://127.0.0.1:8000/v1/embeddings"});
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

test("no implicit remote endpoint; resolve the explicit host embedding selector",async t=>{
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

test("Guardian import keeps provider-qualified nested IDs and never guesses a transport",t=>{
  const {dir,file,config}=setup(t);
  writeFileSync(join(dir,"settings.json"),JSON.stringify({embeddingModel:"other/default"}));
  const read=overrides=>{
    writeFileSync(file,JSON.stringify({...config,...overrides}));
    return guardianSelection(dir).embedding;
  };
  assert.equal(read({embeddingModel:undefined}),"");
  assert.equal(read({embeddingModel:"auto"}),"other/default");
  for(const embeddingModel of ["org/vector","custom/org/vector"]){
    assert.equal(read({embeddingProvider:"custom",embeddingModel}),"custom/org/vector");
  }
  assert.throws(()=>read({embeddingProvider:"custom",embeddingModel:"auto"}));
  assert.throws(()=>read({embeddingProvider:null}));
  assert.throws(()=>read({embeddingAdapter:"native"}));
  writeFileSync(join(dir,"settings.json"),JSON.stringify({embeddingModel:{id:"vector"}}));
  assert.throws(()=>read({embeddingModel:"auto"}));
});

test("remote embedding requires HTTPS, a separate flag and approval pinned to the displayed endpoint",async t=>{
  const {a,store,endpoint,approve,approvals}=setup(t,{getProviderAuth:async()=>undefined});
  const requests=[];
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    requests.push({url,redirect:opts.redirect});
    return new Response(null,{status:503});
  });
  const key="helpers:"+a.scope;
  const query="Which group maintains the editor?";
  store.addFact({scope:a.scope,content:"Redwood service team.",source:"review:test"});
  const lookup=async()=>{a.input(query);await a.prepareAsync(query);};
  await a.command("on");
  endpoint("http://embeddings.invalid/v1");
  await a.command("memory guardian on remote");
  assert.equal(approvals.length,0);
  endpoint("https://embeddings.invalid/v1");
  await a.command("memory guardian on");
  assert.equal(approvals.length,0);
  await a.command("memory guardian on remote");
  assert.match(approvals[0],/REMOTE.*https:\/\/embeddings.invalid\/v1\/embeddings/);
  assert.equal(store.get(key,null),null);
  approve();
  await a.command("memory guardian on remote");
  assert.equal(store.get(key,null).remote,true);
  await lookup();
  assert.deepEqual(requests,[{url:"https://embeddings.invalid/v1/embeddings",redirect:"error"}]);
  endpoint("https://different.invalid/v1");
  await lookup();
  assert.equal(requests.length,1);
  await a.command("memory embedding custom/new-model remote");
  assert.equal(store.get(key,null).embedding,"custom/new-model");
  await a.command("memory embedding off");
  assert.equal(store.get(key,null).remote,undefined);
});

test("thresholds are scoped, validated, reversible, and never grant model access",async t=>{
  const {a,b,store,host}=setup(t);
  const defaults=store.thresholds(a.scope);
  await a.command("memory thresholds support 4");
  await a.command("memory thresholds answer 0.95");
  await a.command("memory thresholds correction 0.92");
  await a.command("memory thresholds similarity .6");
  await a.command("memory thresholds alternative .3");
  const expected={support:4,answer:0.95,correction:0.92,similarity:0.6,alternative:0.3};
  for(const invalid of ["support 2","support 4.5","support 257","answer .5","alternative .95",
    "alternative 0","correction NaN","correction 1.01","similarity -1","similarity 1 extra","__proto__ 1"]){
    await a.command("memory thresholds "+invalid);
    assert.deepEqual(store.thresholds(a.scope),expected);
  }
  assert.deepEqual(store.thresholds(b.scope),defaults);
  assert.equal(store.get("helpers:"+a.scope,null),null);
  const id=store.addFact({scope:a.scope,content:"Redwood service team.",source:"review:test"});
  for(const q of ["Who maintains Atlas?", "Where does Atlas belong?", "Who is responsible for Atlas?"])
    store.teachRecall(a.scope,id,q,"stable");
  const probe="Which group has responsibility for Atlas now?";
  assert.deepEqual(store.recall(a.scope,probe),[]);
  assert.deepEqual(store.recall(a.scope,probe,"stable"),[]);
  await a.command("memory thresholds");
  assert.match(host.messages.at(-1),/"support":4/);
  await a.command("memory thresholds reset");
  assert.deepEqual(store.thresholds(a.scope),defaults);
  assert.equal(store.lookup(a.scope,probe,"stable").linked,true);
});

test("retrieval cutoffs independently control screening, selection and ambiguity",async t=>{
  const candidates=[{id:"a",content:"One answer."},{id:"b",content:"Another answer."}];
  const selection={decision:"mock/verification",decisionBinding:decisionBinding({provider:"mock",id:"verification"}),embedding:"vector/test",endpoint:"http://localhost:9001/v1/embeddings"};
  t.mock.method(globalThis,"fetch",async()=>Response.json({data:[
    {embedding:[1,0]},{embedding:[3,4]},{embedding:[3,4]},
  ]}));
  let calls=0;
  const ctx={
    sessionManager:{getSessionId:()=>"test"},
    modelRegistry:{
      getProvider:()=>({baseUrl:"http://localhost:9001/v1"}),
      getProviderAuth:async()=>undefined,
      getAvailableOfType:async()=>[{provider:"mock",id:"verification"}],
      classify:async()=>{
        calls++;
        return {stopReason:"stop",answers:{
          candidate0:{type:"bool",probability:0.87},
          candidate1:{type:"bool",probability:0.38},
        }};
      },
    },
  };
  const lookup=limits=>searchReviewed(ctx,selection,"What is the answer?",candidates,()=>true,{...defaults,...limits});
  assert.equal(await lookup({similarity:0.7}),undefined);
  assert.equal(calls,0);
  assert.equal(await lookup({}),undefined);
  assert.deepEqual(await lookup({answer:0.85}),candidates[0]);
  assert.equal(await lookup({answer:0.85,alternative:0.35}),undefined);
  assert.equal(calls,3);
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
  await a.command("memory thresholds correction 0.65");
  await correct("Who prepares quarterly reports?","Actually, the nightly service team.");
  assert.equal(store.recallExamples(a.scope).length,2);
  await a.command("memory decision off");
  await correct("Who repairs printers?","Actually, the nightly service team.");
  assert.equal(calls.length,3);
  assert.equal(store.recallExamples(a.scope).length,2);
  assert.equal(store.listFacts(a.scope).length,1);
});

test("local similarity proposes candidates; only a unique high-confidence decision retrieves a direct answer",async t=>{
  const query="Wie beheert de webwinkel?",content="Online storefront owner: Blue group.";
  const requests=[],judgments=[];
  let malformed=false,ambiguous=false,revoke=false;
  // CI isolates the process in a network namespace with loopback down.
  // Exercise the HTTP boundary without opening a listening socket.
  const url="http://127.0.0.1:8765/v1";
  let offline=false;
  t.mock.method(globalThis,"fetch",async(resource,options)=>{
    if(offline)throw new TypeError("fetch failed");
    const request=new Request(resource,options);
    const {input,model}=await request.json();
    requests.push({url:request.url,method:request.method,type:request.headers.get("content-type"),input,model});
    const data=input.map((_,index)=>({index,embedding:[1,0]})).reverse();
    if(malformed)data[1].embedding=[0,0];
    return Response.json({data});
  });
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
  assert.equal(requests[0].url,url+"/embeddings");
  assert.equal(requests[0].method,"POST");
  assert.equal(requests[0].type,"application/json");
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
  offline=true;
  await a.command("memory guardian on");
  assert.equal(await ask(),undefined);
  assert.match(await ask("Who is the storefront owner?"),/Blue group/);
  assert.equal(judgments.length,3);
});

test("non-HTTP embedding adapter and independent decision registry respect project and identity",async t=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"al-adapter-"));
  const calls=[];
  const adapter={
    identity:"local-index-v1",remote:false,
    async embed(model,texts){calls.push(model);return texts.map(()=>[1,2]);},
  };
  const embeddings=new Map([["unknown",adapter]]);
  const host=fixtureHost(dir,{
    embeddings,select:(_,options)=>options[1],
    registry:{
      getAvailableOfType:async()=>[{id:"judge",provider:"independent"}],
      classify:async(model)=>{calls.push(model.id);return {
        stopReason:"stop",answers:{candidate0:{type:"bool",probability:1}},
      };},
    },
  });
  const a=host.context("alpha"),b=host.context("beta"),store=host.openStore();
  a.start();
  t.after(()=>{a.stop();store.close();rmSync(dir,{recursive:true,force:true});});
  await a.command("on");
  await a.command("memory decision independent/judge");
  await a.command("memory embedding unknown/opaque/vector");
  for(const scope of [a.scope,b.scope])store.addFact({scope,content:"Redwood service team.",source:"review:test"});
  const query="Which group maintains the editor?";
  async function lookup(p){p.input(query);return (await p.prepareAsync(query))["auto-learn-facts"];}
  assert.match(await lookup(a),/Redwood/);
  assert.equal(await lookup(b),undefined);
  adapter.identity="local-index-v2";
  assert.equal(await lookup(a),undefined);
  embeddings.clear();
  assert.equal(await lookup(a),undefined);
  assert.deepEqual(calls,["opaque/vector","judge"]);
});

test("a decision grant does not follow a changed API, destination or missing capability",async t=>{
  const model={provider:"unknown",id:"choice",api:"custom",baseUrl:"ipc://approved"};
  let calls=0;
  const {a,approve,store}=setup(t,{
    getAvailableOfType:async()=>[model],
    classify:async()=>{calls++;return {stopReason:"stop",answers:{link:{type:"bool",probability:1}}};},
  });
  approve();
  await a.command("on");
  await a.command("memory decision unknown/choice");
  store.addFact({scope:a.scope,content:"Redwood service team.",source:"review:test"});
  const correct=async question=>{
    a.input(question);a.answered(question,"Unknown");
    const reply="Actually, the Redwood service team.";
    a.input(reply);await a.prepareAsync(reply);a.answered(reply,"Thanks");await a.settle();
  };
  model.baseUrl="https://elsewhere.invalid";
  await correct("Who maintains the routing board?");
  model.baseUrl="ipc://approved";model.api="different";
  await correct("Who maintains the warehouse?");
  assert.equal(calls,0);
  await a.command("memory decision unknown/choice");
  await correct("Who maintains the shipment schedule?");
  assert.equal(calls,1);
  const old=store.get("helpers:"+a.scope);
  delete old.decisionBinding;
  store.set("helpers:"+a.scope,old);
  await correct("Who maintains the team list?");
  assert.equal(calls,1);
});

test("no classifier capability leaves decision helpers inactive",async t=>{
  const {a,approve,store}=setup(t,{classify:undefined});
  approve();
  await a.command("memory decision fixture/classifier");
  assert.equal(store.get("helpers:"+a.scope,null),null);
});
