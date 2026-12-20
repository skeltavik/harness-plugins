import assert from "node:assert/strict";
import { mkdirSync, realpathSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import autoLearn from "../eval/disposable.mjs";
import { hash } from "../src/patch.mjs";
import { Store } from "../src/store.mjs";

test("Pi dispatches feedback from a normal follow-up through the active session model", async t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "autolearn-session-"));
  const agentDir = join(dir, "agent"), cwd = join(dir, "project"), state = join(agentDir, "autolearn");
  mkdirSync(agentDir);
  mkdirSync(cwd);
  writeFileSync(join(agentDir, "auth.json"), JSON.stringify({openai:{type:"api_key",key:"offline-fixture"}}));
  const loader = new DefaultResourceLoader({
    cwd, agentDir, disabledBuiltinExtensions:["mcp"],
    extensionFactories:[{name:"auto-learn",factory:pi=>autoLearn(pi,agentDir)}],
  });
  const model = {
    id:"offline", name:"Offline", api:"openai-responses", provider:"openai",
    baseUrl:"https://fixture.invalid", reasoning:false, input:["text"], contextWindow:16384, maxTokens:1024,
    cost:{input:0,output:0,cacheRead:0,cacheWrite:0},
  };
  const store = new Store(state, join(state,"managed-skills"));
  let session;
  try {
    await loader.reload();
    ({ session } = await createAgentSession({cwd, agentDir, model, resourceLoader:loader, sessionManager:SessionManager.inMemory(cwd)}));
    const dialogs=[];
    await session.bindExtensions({mode:"tui",uiContext:{
      notify(){},
      select:async(title,options)=>{dialogs.push({title,options});if(options.includes("Approve for project")||options.includes("Link reviewed fact"))return options[1];return options.includes("Allow comparison")?"Allow comparison":"Link fact";},
    }});
    await session.prompt("/autolearn on");
    const scope = "repo:"+hash(cwd);
    const id = store.addFact({scope,content:"Invoices use queue seven.",source:"review:fixture"});
    const turns = [
      {type:"text",text:"Use queue two."},
      {type:"toolCall",id:"feedback",name:"learn_from_feedback",arguments:{action:"associate",value:id}},
      {type:"text",text:"Understood."},
    ];
    const requests=[];
    session.agent.streamFunction = (_model, context) => {
      requests.push(context.messages.filter(message=>message.role==="system").map(m=>m.sections));
      const block = turns.shift();
      assert.ok(block,"unexpected model turn");
      if(block.type==="toolCall"){
        const system=context.messages.filter(message=>message.role==="system");
        assert.ok(system.some(message=>message.toolsAdded?.some(tool=>tool.name===block.name)));
        assert.ok(system.some(message=>message.sections?.["auto-learn-feedback"]?.includes("Interpret the user")));
      }
      const stream = createAssistantMessageEventStream();
      const reason = block.type==="toolCall"?"toolUse":"stop";
      const message = {
        role:"assistant",api:model.api,provider:model.provider,model:model.id,stopReason:reason,
        timestamp:Date.now(),content:[block],usage:{...model.cost,totalTokens:0,cost:{...model.cost,total:0}},
      };
      stream.push({type:"start",partial:message});
      if(block.type==="toolCall")stream.push({type:"toolcall_end",toolCall:block,contentIndex:0,partial:message});
      stream.push({type:"done",reason,message});
      stream.end();
      return stream;
    };
    await session.prompt("Which queue handles the invoices?");
    await session.prompt("Actually they belong in the seventh one.");
    const result = session.agent.state.messages.find(m=>m.role==="toolResult"&&m.toolCallId==="feedback");
    assert.equal(result?.isError,false,JSON.stringify(result?.content??session.agent.state.messages.at(-1)?.errorMessage??"Missing feedback result"));
    assert.deepEqual(store.recallExamples(scope).map(example=>example.label),[id]);
    assert.deepEqual(turns,[]);
    assert.deepEqual(dialogs,[]);

    // An ordinary enabled project: no extra tool turn, model, or permission dialog.
    const extra=store.addFact({scope,content:"Redwood service team.",source:"review:fixture"});
    turns.push({type:"text",text:"Unknown."},{type:"text",text:"Understood."});
    const beforeCorrection=requests.length;
    await session.prompt("Who handles parcel returns?");
    await session.prompt("Correctie: Redwood service team.");
    assert.equal(requests.length,beforeCorrection+2);
    assert.deepEqual(dialogs,[]);
    assert.ok(store.recallExamples(scope).some(row=>row.label===extra));
    assert.equal(store.db.prepare("SELECT count(*) n FROM recall_confirmations").get().n,0);

    // In optional review mode, the session model abstains and a person approves.
    await session.prompt("/autolearn feedback review");
    await session.prompt("/autolearn memory suggest on");
    const route=store.addFact({scope,content:"Dispatch via Elm Grove.",source:"review:fixture"});
    turns.push({type:"text",text:"I don't know."},{type:"text",text:"Understood."});
    await session.prompt("How should I send the parcels?");
    await session.prompt("Actually, dispatch via Elm Grove.");
    assert.equal(dialogs.length,1);
    assert.deepEqual(dialogs[0].options,["Skip","Link fact"]);
    assert.match(dialogs[0].title,/How should I send the parcels\?/);
    assert.match(dialogs[0].title,/Dispatch via Elm Grove\./);
    assert.deepEqual(store.recallExamples(scope).map(example=>example.label).sort(),[id,route,extra].sort());
    assert.deepEqual(turns,[]);

    // Check Pi's real per-turn system section patches, not only the hook fixture.
    await session.prompt("/autolearn memory suggest off");
    await session.prompt("/autolearn memory compare on");
    const grant=store.comparison(scope).id;
    assert.ok(grant);
    const author=store.addFact({scope,content:"Nova Vale",source:"review:fixture"});
    for(const text of ["Who wrote the manual?","Name the manual author.","Who is the author of the handbook?"])
      store.teachRecall(scope,author,text,"",grant);
    const replies=[true,false].map(match=>{
      const votes=Array(3).fill(match);
      return JSON.stringify({sameSubject:votes,sameProperty:votes,sameScope:votes,requiresAssumption:[false,false,false]});
    });
    t.mock.method(session.modelRuntime,"streamSimple",()=>({
      result:async()=>({stopReason:"stop",content:[{type:"text",text:replies.shift()}]}),
    }));
    turns.push({type:"text",text:"Nova Vale"},{type:"text",text:"Unknown."});
    await session.prompt("Which person wrote our handbook?");
    const hit=requests.at(-1).findLast(s=>s?.["auto-learn-facts"]);
    assert.match(hit?.["auto-learn-facts"],/Nova Vale/);
    await session.prompt("Which person translated our handbook?");
    const miss=requests.at(-1).findLast(s=>s?.["auto-learn-lookup"]);
    assert.match(miss?.["auto-learn-lookup"],/no verified answer/);
    assert.ok(!miss["auto-learn-facts"]);
    assert.deepEqual(replies,[]);

    // Independent acquisition should also run on real Pi settlement, with no tool call.
    await session.prompt("/autolearn memory compare off");
    const calls=[];
    t.mock.method(session.modelRuntime,"getAvailableOfType",async()=>[
      {provider:"fixture",id:"feedback",api:"fixture",baseUrl:"http://localhost:9000"},
    ]);
    t.mock.method(session.modelRuntime,"classify",async(_model,{state,questions})=>{
      calls.push(state);
      return {stopReason:"stop",answers:Object.fromEntries(Object.keys(questions).map(k=>
        [k,{type:"bool",probability:k==="correction"?1:0}]))};
    });
    await session.prompt("/autolearn feedback background");
    await session.prompt("/autolearn feedback fixture/feedback");
    const before=dialogs.length;
    const question="Where do the boxes go?",followUp="Actually, dispatch via Elm Grove.";
    turns.push({type:"text",text:"Unknown."},{type:"text",text:"Thanks."});
    await session.prompt(question);
    await session.prompt(followUp);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(dialogs.length,before);
    assert.deepEqual(calls,[{question,answer:"Unknown.",followUp}]);
    assert.deepEqual(store.recallExamples(scope).filter(e=>e.label===route).length,2);
  } finally {
    session?.dispose();
    store.close();
    rmSync(dir,{recursive:true,force:true});
  }
});

test("fresh Pi conversations compare disabled learning, reviewed corrections, paraphrases and a second project",async t=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"autolearn-dialogue-"));
  const agentDir=join(dir,"agent"),state=join(agentDir,"autolearn");
  mkdirSync(agentDir);
  writeFileSync(join(agentDir,"auth.json"),JSON.stringify({openai:{type:"api_key",key:"offline-fixture"}}));
  const store=new Store(state,join(state,"managed-skills"));
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  const scope=name=>"repo:"+hash(join(dir,name));
  const fact="Violet Harbor Station.";
  const questions=[
    "Where should the spring samples be delivered?",
    "Which location accepts the April specimens?",
    "What is our destination for seasonal parcels?",
  ];
  const probe="Waarheen gaan de lentepakketten?";
  const correction="No, the correct answer is Violet Harbor Station.";
  const control="Could you explain that last step in Dutch?";
  const classifications=[],approvals=[];
  const id=store.addFact({scope:scope("orchard"),content:fact,source:"review:fixture"});
  async function conversation(project,commands,inputs){
    const cwd=join(dir,project);
    mkdirSync(cwd,{recursive:true});
    const loader=new DefaultResourceLoader({cwd,agentDir,disabledBuiltinExtensions:["mcp"],
      extensionFactories:[{name:"auto-learn",factory:pi=>autoLearn(pi,agentDir)}]});
    await loader.reload();
    const model={id:"offline",name:"Offline",api:"openai-responses",provider:"openai",baseUrl:"https://fixture.invalid",
      reasoning:false,input:["text"],contextWindow:16384,maxTokens:1024,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}};
    const {session}=await createAgentSession({cwd,agentDir,model,resourceLoader:loader,sessionManager:SessionManager.inMemory(cwd)});
    const hits=[];
    try{
      await session.bindExtensions({mode:"tui",uiContext:{
        notify(){},async select(_title,choices){
          if(choices.includes("Approve for project"))return "Approve for project";
          approvals.push(choices);
          return choices.includes("Link reviewed fact")?"Link reviewed fact":"Skip";
        },
      }});
      t.mock.method(session.modelRuntime,"getAvailableOfType",async()=>[
        {provider:"fixture",id:"decision",api:"fixture",baseUrl:"http://localhost:9000"},
      ]);
      t.mock.method(session.modelRuntime,"classify",async(_model,{state,questions})=>{
        classifications.push(state);
        // One incompatible score on the first pass. The second pass
        // receives the same exchange with only the candidate and risk test.
        const scores=state.followUp===correction?{correction:.96,success:.23}:{};
        return {stopReason:"stop",answers:Object.fromEntries(Object.keys(questions).map(k=>
          [k,{type:"bool",probability:scores[k]??.01}]))};
      });
      // Fixed synthetic semantic oracle. No model or credential leaves the fixture.
      t.mock.method(session.modelRuntime,"streamSimple",(_model,{messages})=>({
        result:async()=>{
          const {question}=JSON.parse(messages[0].content);
          const topic=[...questions,probe].includes(question)?{subject:"spring shipment",intent:"destination"}:null;
          return {stopReason:"stop",content:[{type:"text",text:JSON.stringify(topic)}]};
        },
      }));
      session.agent.streamFunction=(_model,context)=>{
        const sections=context.messages.filter(m=>m.role==="system").at(-1)?.sections;
        const found=Boolean(sections?.["auto-learn-facts"]?.includes(fact));
        hits.push(found);
        const stream=createAssistantMessageEventStream();
        const msg={role:"assistant",api:model.api,provider:model.provider,model:model.id,stopReason:"stop",timestamp:Date.now(),
          content:[{type:"text",text:found?fact:"I do not know."}],usage:{...model.cost,totalTokens:0,cost:{...model.cost,total:0}}};
        stream.push({type:"start",partial:msg});
        stream.push({type:"done",reason:"stop",message:msg});
        stream.end();
        return stream;
      };
      for(const command of commands)await session.prompt("/autolearn "+command);
      for(const input of inputs)await session.prompt(input);
      assert.equal(hits.length,inputs.length);
      return hits;
    }finally{session.dispose();}
  }
  const dialogue=questions.flatMap(q=>[q,correction,control]);
  assert.deepEqual(await conversation("orchard",[],[...dialogue,probe]),Array(10).fill(false));
  assert.equal(classifications.length,0);
  assert.equal(store.recallExamples(scope("orchard")).length,0);
  await conversation("orchard",["on","feedback review","memory semantic on","feedback fixture/decision"],dialogue);
  assert.equal(approvals.length,3);
  const reviewed=classifications.filter(c=>c.followUp===correction);
  assert.equal(reviewed.length,6);
  for(let i=0;i<6;i+=2)assert.deepEqual(reviewed[i],reviewed[i+1]);
  assert.equal(classifications.filter(c=>c.followUp===control).length,3);
  assert.deepEqual(store.recallExamples(scope("orchard")).map(e=>e.label),[id,id,id]);
  assert.deepEqual(await conversation("orchard",[],[probe]),[true]);
  const before=classifications.length;
  assert.deepEqual(await conversation("warehouse",[],[probe,correction,control]),[false,false,false]);
  assert.equal(classifications.length,before);
  assert.equal(store.recallExamples(scope("warehouse")).length,0);
});
