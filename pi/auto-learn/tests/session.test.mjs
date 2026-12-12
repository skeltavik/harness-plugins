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

test("Pi dispatches feedback from a normal follow-up through the active session model", async () => {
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
    await session.bindExtensions({});
    await session.prompt("/autolearn on");
    const scope = "repo:"+hash(cwd);
    const id = store.addFact({scope,content:"Invoices use queue seven.",source:"review:fixture"});
    const turns = [
      {type:"text",text:"Use queue two."},
      {type:"toolCall",id:"feedback",name:"learn_from_feedback",arguments:{action:"associate",value:id}},
      {type:"text",text:"Understood."},
    ];
    session.agent.streamFunction = (_model, context) => {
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
  } finally {
    session?.dispose();
    store.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
