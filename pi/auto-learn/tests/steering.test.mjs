import assert from "node:assert/strict";
import { mkdirSync, realpathSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import autoLearn from "../eval/disposable.mjs";
import { hash } from "../src/patch.mjs";
import { Store } from "../src/store.mjs";
import { notes } from "../src/promotion.ts";

test("Pi SDK: steering during a tool run supports workflow and supplies the preference on the next prompt", {timeout:10000}, async t=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"workflow-steer-"));
  const agentDir=join(dir,"agent"),cwd=join(dir,"project"),state=join(agentDir,"autolearn");
  mkdirSync(agentDir);mkdirSync(cwd);
  writeFileSync(join(agentDir,"auth.json"),JSON.stringify({openai:{type:"api_key",key:"offline-fixture"}}));
  const loader=new DefaultResourceLoader({cwd,agentDir,disabledBuiltinExtensions:["mcp"],
    extensionFactories:[{name:"auto-learn",factory:pi=>autoLearn(pi,agentDir,undefined,undefined,[cwd])}]});
  const scope="repo:"+hash(cwd);
  const store=new Store(state,join(state,"managed-skills"));
  let session;
  try{
    await loader.reload();
    const model={id:"offline",name:"Offline",api:"openai-responses",provider:"openai",baseUrl:"https://fixture.invalid",
      reasoning:false,input:["text"],contextWindow:32768,maxTokens:1024,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}};
    ({session}=await createAgentSession({cwd,agentDir,model,resourceLoader:loader,sessionManager:SessionManager.inMemory(cwd)}));
    await session.bindExtensions({mode:"tui",uiContext:{notify(){}}});
    await session.prompt("/autolearn on");
    store.set("model:"+scope,"session");
    store.set("classifier:"+scope,"fixture/classifier");
    t.mock.method(session.modelRuntime,"getAvailableOfType",async()=>[{id:"classifier",provider:"fixture"}]);
    t.mock.method(session.modelRuntime,"classify",async(_model,{questions})=>({
      stopReason:"stop",answers:Object.fromEntries(Object.keys(questions).map(k=>
        [k,{type:"bool",probability:k==="supported_observation"?1:0}]))
    }));
    const correction="Please always write documentation in English.";
    const preference="The user prefers English documentation.";
    const evidence=[];
    t.mock.method(session.modelRuntime,"streamSimple",(_model,{messages})=>({
      result:async()=>{
        evidence.push(JSON.parse(messages[0].content).evidence);
        return fauxAssistantMessage(JSON.stringify({action:"behavior",content:preference}));
      }
    }));
    const provider=createFauxCore({provider:"openai",models:[{id:"offline"}]});
    const tool=call=>fauxAssistantMessage(call,{stopReason:"toolUse"});
    let recalled=false;
    provider.setResponses([
      async()=>{
        await session.steer(correction);
        return tool(fauxToolCall("read",{path:"missing.txt"}));
      },
      tool(fauxToolCall("learn_from_feedback",{action:"workflow",value:"Not user evidence."},{id:"workflow"})),
      fauxAssistantMessage("Noted."),
      context=>{
        recalled=context.messages.some(m=>m.role==="system"&&m.sections?.["auto-learn-notes"]?.includes(preference));
        return fauxAssistantMessage("OK");
      }
    ]);
    session.agent.streamFunction=provider.streamSimple;
    await session.prompt("Inspect the project.");
    await new Promise(resolve=>setImmediate(resolve));
    const result=session.agent.state.messages.find(m=>m.role==="toolResult"&&m.toolCallId==="workflow");
    assert.equal(result?.isError,false,JSON.stringify(result??session.agent.state.messages.at(-1)));
    assert.deepEqual(evidence,[[{role:"user",text:correction}]]);
    assert.equal(notes(store,scope)[0]?.content,preference);
    await session.prompt("What should the guide contain?");
    assert.ok(recalled);
  }finally{session?.dispose();store.close();rmSync(dir,{recursive:true,force:true});}
});
