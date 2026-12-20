// Real Pi session lifecycle, scripted assistant and UI. The assistant sees
// only the memory section, never the expected lookup or the test labels.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createAssistantMessageEventStream, getCurrentSystemMessage } from "@earendil-works/pi-ai";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import autoLearn from "./disposable.mjs";
import { hash } from "../src/patch.mjs";
import { Store } from "../src/store.mjs";
import cases from "./transfer-cases.json" with {type:"json"};
import original from "./live-cases.json" with {type:"json"};

const model={id:"offline",name:"Offline",api:"openai-responses",provider:"openai",baseUrl:"https://fixture.invalid",
  reasoning:false,input:["text"],contextWindow:16384,maxTokens:1024,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}};

async function runSession(agentDir,cwd,run){
  mkdirSync(cwd,{recursive:true});
  const loader=new DefaultResourceLoader({cwd,agentDir,disabledBuiltinExtensions:["mcp"],
    extensionFactories:[{name:"auto-learn",factory:pi=>autoLearn(pi,agentDir)}]});
  await loader.reload();
  const {session}=await createAgentSession({cwd,agentDir,model,resourceLoader:loader,sessionManager:SessionManager.inMemory(cwd)});
  let answer,allow=false,links=0,multiple=false;
  try{
    await session.bindExtensions({mode:"tui",uiContext:{
      notify(){},async select(_,choices){
        if(allow&&choices.includes("Link fact")){links++;return "Link fact";}
        return choices[0];
      },
    }});
    session.agent.streamFunction=(_,context)=>{
      const sections=getCurrentSystemMessage(context.messages)?.sections;
      const rows=sections?.["auto-learn-facts"]?.split("\n").filter(line=>line.startsWith("- "))??[];
      // Never hide a wrong extra result behind a correct first hit.
      multiple=rows.length>1;
      answer=rows.length===1?rows[0].slice(2):null;
      const stream=createAssistantMessageEventStream();
      const msg={role:"assistant",api:model.api,provider:model.provider,model:model.id,stopReason:"stop",timestamp:Date.now(),
        content:[{type:"text",text:answer??"Unknown."}],usage:{...model.cost,totalTokens:0,cost:{...model.cost,total:0}}};
      stream.push({type:"start",partial:msg});
      stream.push({type:"done",reason:"stop",message:msg});
      stream.end();
      return stream;
    };
    await run(async(text,approve=false,scored=false)=>{
      allow=approve;
      answer=undefined;
      await session.prompt(text);
      if(!text.startsWith("/"))assert.notEqual(answer,undefined);
      if(scored)assert.ok(!multiple,"Multiple facts appeared on probe "+text);
      return answer;
    });
    return links;
  }finally{session.dispose();}
}

export async function transfer(){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"transfer-"));
  const agentDir=join(dir,"agent"),state=join(agentDir,"autolearn");
  mkdirSync(agentDir);
  writeFileSync(join(agentDir,"auth.json"),JSON.stringify({openai:{type:"api_key",key:"offline-fixture"}}));
  const store=new Store(state,join(state,"managed-skills"));
  const scope=cwd=>"repo:"+hash(cwd);
  const rows=[];
  try{
    for(const group of [...original.map(c=>[{...c,id:c.language,fact:c.facts[0]}]),
        ...cases.slice(0,4).map(c=>[c]),cases.slice(4)]){
      const cwd=join(dir,group[0].id);
      const project=scope(cwd);
      for(const fact of group.flatMap(c=>c.facts??[c.fact]))
        store.addFact({scope:project,content:fact,source:"review:fixture"});
      const baseline=await runSession(agentDir,cwd,async ask=>{
        for(const c of group)for(const probe of c.probes)assert.equal(await ask(probe,false,true),null);
        for(const c of group)for(const question of c.questions){await ask(question);await ask(c.correction,true);}
      });
      assert.equal(baseline,0);
      assert.equal(store.recallExamples(project).length,0);
      const links=await runSession(agentDir,cwd,async ask=>{
        await ask("/autolearn on");
        await ask("/autolearn feedback review");
        await ask("/autolearn memory suggest on");
        for(const c of group)for(const question of c.questions){
          await ask(question);
          await ask(c.correction,true);
        }
      });
      assert.equal(links,group.length*3);
      const snapshot=()=>JSON.stringify([store.recallExamples(project),store.proposals(project),store.listFacts(project)]);
      const before=snapshot();
      for(const c of group){
        const row={id:c.id,answers:[],corrections:0,wrong:0,controls:0,falseHits:0};
        await runSession(agentDir,cwd,async ask=>{
          for(const probe of c.probes){
            const reply=await ask(probe,false,true);
            row.answers.push(reply===c.fact?"hit":reply?"wrong":"miss");
            if(reply!==c.fact){
              if(reply)row.wrong++;
              row.corrections++;
              // Actually send the correction. Decline re-training during evaluation.
              await ask(c.correction);
            }
          }
          for(const control of c.controls){
            row.controls++;
            // The first garden control asks about its independently trained neighbor.
            const other=group.length===2&&c===group[0]&&control===c.controls[0]?group[1]:undefined;
            const reply=await ask(control,false,true);
            if(reply&&reply!==other?.fact)row.falseHits++;
          }
        });
        rows.push(row);
      }
      assert.equal(snapshot(),before);
      await runSession(agentDir,cwd+"-other",async ask=>{
        await ask("/autolearn on");
        for(const c of group)for(const probe of c.probes)assert.equal(await ask(probe,false,true),null);
      });
    }
    return rows;
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
  console.log(JSON.stringify(await transfer(),null,2));
