import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import autoLearn from "../src/index.ts";
import { hash } from "../src/patch.mjs";
import { Store } from "../src/store.mjs";

test("Pi dispatches feedback from a normal follow-up through the active session model", async t => {
  const dir = mkdtempSync(join(tmpdir(), "autolearn-session-"));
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
      select:async(title,options)=>{dialogs.push({title,options});return options.includes("Allow comparison")?"Allow comparison":"Link fact";},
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

    // The session model abstains, then acknowledges the answer without using a tool.
    await session.prompt("/autolearn memory suggest on");
    const route=store.addFact({scope,content:"Dispatch via Elm Grove.",source:"review:fixture"});
    turns.push({type:"text",text:"I don't know."},{type:"text",text:"Understood."});
    await session.prompt("How should I send the parcels?");
    await session.prompt("Actually, dispatch via Elm Grove.");
    assert.equal(dialogs.length,1);
    assert.deepEqual(dialogs[0].options,["Skip","Link fact"]);
    assert.match(dialogs[0].title,/How should I send the parcels\?/);
    assert.match(dialogs[0].title,/Dispatch via Elm Grove\./);
    assert.deepEqual(store.recallExamples(scope).map(example=>example.label).sort(),[id,route].sort());
    assert.deepEqual(turns,[]);

    // Check Pi's real per-turn system section patches, not only the hook fixture.
    await session.prompt("/autolearn memory suggest off");
    await session.prompt("/autolearn memory compare on");
    const grant=store.comparison(scope).id;
    assert.ok(grant);
    const author=store.addFact({scope,content:"Nova Vale",source:"review:fixture"});
    for(const text of ["Who wrote the manual?","Name the manual author.","Who is the author of the handbook?"])
      store.teachRecall(scope,author,text,"",grant);
    const replies=["[[\"current\",\"q1\",\"q2\",\"q3\"]]","[[\"current\"],[\"q1\",\"q2\",\"q3\"]]"];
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
  } finally {
    session?.dispose();
    store.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
