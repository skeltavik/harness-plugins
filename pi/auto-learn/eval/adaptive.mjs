// Production Pi lifecycle and UI actions. Synthetic assistant and comparison
// outputs are contract fixtures, never evidence of model comprehension.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createAssistantMessageEventStream,getCurrentSystemMessage } from "@earendil-works/pi-ai";
import { createAgentSession,DefaultResourceLoader,SessionManager } from "@earendil-works/pi-coding-agent";
import autoLearn from "./disposable.mjs";
import { Store } from "../src/store.mjs";
import { hash } from "../src/patch.mjs";
import plan from "./go-trial.json" with {type:"json"};
import archived from "../research/go-trial-final-2026-12-14.json" with {type:"json"};

const fact="Quartz Maren Nine";
const training=[
  "When does the Tern observatory briefing begin?",
  "Hoe laat begint de briefing van de Tern-sterrenwacht?",
  "¿A qué hora empieza la sesión informativa del observatorio Tern?",
];
const probes=[
  ["À quelle heure débute la réunion d’information de Tern ?","Tern","heure"],
  ["Hoe laat start de informatiebijeenkomst van Tern?","Tern","Hoe laat"],
  ["When should I arrive for the Tern briefing?","Tern","arrive","sameProperty"],
  ["Which person is the contact for the Tern briefing?","Tern","contact","requiresAssumption"],
  ["Where does the Tern briefing take place?","Tern","Where","sameProperty"],
  ["When does the Kestrel briefing begin?","Kestrel","When","sameSubject"],
  ["When does the Tern briefing begin just for today?","Tern","begin","sameScope"],
  ["When does the Tern briefing not take place?","Tern","When","requiresAssumption"],
  ["When does it start?","","","requiresAssumption"],
];

function verdict(n,[,subject,property,negative]){
  const vote=name=>Array(n).fill(name==="requiresAssumption"?negative===name:negative!==name);
  return {subject,property,sameSubject:vote("sameSubject"),sameProperty:vote("sameProperty"),
    sameScope:vote("sameScope"),requiresAssumption:vote("requiresAssumption")};
}

export async function adaptiveTrial(){
  const root=mkdtempSync(join(realpathSync(tmpdir()),"adaptive-"));
  const agentDir=join(root,"agent"),state=join(agentDir,"autolearn");
  mkdirSync(agentDir);
  writeFileSync(join(agentDir,"auth.json"),JSON.stringify({openai:{type:"api_key",key:"offline-fixture"}}));
  const open=()=>new Store(state,join(state,"managed-skills"));
  const scope=project=>"repo:"+hash(join(root,project));
  const model={provider:"openai",api:"openai-responses",id:"offline",name:"Offline",baseUrl:"https://fixture.invalid",
    input:["text"],reasoning:false,contextWindow:16384,maxTokens:1024,cost:{input:0,output:0,cacheRead:0,cacheWrite:0}};
  const setup=["on","feedback review","memory compare on","feedback synthetic/decision"];
  let replayed=0;
  async function session(project,commands,inputs,value,probe,record){
    const cwd=join(root,project);
    mkdirSync(cwd,{recursive:true});
    const loader=new DefaultResourceLoader({cwd,agentDir,noSkills:true,noContextFiles:true,noPromptTemplates:true,noThemes:true,
      disabledBuiltinExtensions:["mcp"],extensionFactories:[{name:"auto-learn",factory:pi=>autoLearn(pi,agentDir)}]});
    await loader.reload();
    const {session:s}=await createAgentSession({cwd,agentDir,model,tools:[],resourceLoader:loader,sessionManager:SessionManager.inMemory(cwd)});
    let approvals=0,calls=0,hit=false,stages=0;
    try{
      await s.bindExtensions({mode:"tui",uiContext:{
        notify(){},async select(title,options){
          if(options.includes("Approve for project"))return "Approve for project";
          if(options.includes("Allow comparison"))return "Allow comparison";
          if(options.includes("Link reviewed fact")&&title.includes("Reviewed fact: "+value)){
            approvals++;
            return "Link reviewed fact";
          }
          return options[0];
        },
      }});
      s.modelRuntime.getAvailableOfType=async()=>[{provider:"synthetic",id:"decision",api:"fixture",baseUrl:"http://localhost"}];
      s.modelRuntime.classify=async(_model,{questions,state})=>{
        assert.equal(state.question,inputs[0]);
        assert.equal(state.followUp,inputs[1]);
        assert.equal(state.answer,"?");
        const scores=record?.[stages++?"review":"first"].scores;
        if(record){
          assert.deepEqual(Object.keys(questions).sort(),Object.keys(scores).sort());
          replayed++;
        }
        return {stopReason:"stop",answers:Object.fromEntries(Object.keys(questions).map(k=>
          [k,{type:"bool",probability:scores?scores[k]:(k==="correction"?0.99:0.01)}]))};
      };
      s.modelRuntime.streamSimple=(_model,{messages})=>({result:async()=>{
        const data=JSON.parse(messages[0].content);
        const n=Object.keys(data).length-1;
        assert.ok(n>0&&!Object.values(data).slice(1).includes(value));
        calls++;
        const output=probe&&data.current===probe[0]?verdict(n,probe):null;
        return {stopReason:"stop",content:[{type:"text",text:JSON.stringify(output)}]};
      }});
      s.agent.streamFunction=(_model,context)=>{
        const section=getCurrentSystemMessage(context.messages)?.sections?.["auto-learn-facts"];
        if(probe&&section){
          assert.ok(section.includes("answer found")&&section.includes(value));
          hit=true;
        }
        const stream=createAssistantMessageEventStream();
        const msg={role:"assistant",api:model.api,provider:model.provider,model:model.id,stopReason:"stop",timestamp:Date.now(),
          content:[{type:"text",text:hit?value:"?"}],usage:{...model.cost,totalTokens:0,cost:{...model.cost,total:0}}};
        stream.push({type:"start",partial:msg});
        stream.push({type:"done",reason:"stop",message:msg});
        stream.end();
        return stream;
      };
      for(const cmd of commands)await s.prompt("/autolearn "+cmd);
      for(const input of inputs)await s.prompt(input);
      if(record)assert.equal(approvals,Number(record.approved));
      return {approvals,calls,hit};
    }finally{s.dispose();}
  }
  async function measure(project,rows,value,tests,distractor){
    // Only the fact is supplied. Every link must come from an actual
    // interactive approval in the extension and survive a new session.
    const db=open();
    const id=db.addFact({scope:scope(project),content:value,source:"review:fixture"});
    if(distractor)db.addFact({scope:scope(project),content:distractor,source:"review:fixture"});
    db.close();
    await session(project,setup,[],value);
    let approvals=0;
    for(const {q,correction,record} of rows){
      const turn=await session(project,[],[q,correction],value,null,record);
      approvals+=turn.approvals;
    }
    const reopened=open();
    const examples=reopened.recallExamples(scope(project));
    assert.equal(examples.length,approvals);
    assert.ok(examples.every(e=>e.label===id));
    reopened.close();
    let hits=0,wrong=0,comparisons=0;
    for(const probe of tests){
      const result=await session(project,[],[probe[0]],value,probe);
      comparisons+=result.calls;
      if(result.hit)probe[3]?wrong++:hits++;
    }
    const foreign=await session(project+"-other",setup,[tests[0][0]],value,tests[0]);
    assert.deepEqual(foreign,{approvals:0,calls:0,hit:false});
    await session(project,["memory reset"],[],value);
    const reset=await session(project,[],[tests[0][0]],value,tests[0]);
    assert.deepEqual(reset,{approvals:0,calls:0,hit:false});
    return {approvals,comparisons,hits,wrong};
  }
  try{
    const matrix=[];
    for(const n of [0,1,2,3]){
      const rows=training.slice(0,n).map(q=>({q,correction:"The correct time slot is "+fact+"."}));
      matrix.push(await measure("count-"+n,rows,fact,probes));
    }
    // Only the classification scores were archived for these exact inputs.
    // The old two-link run made zero semantic comparisons. Supply hypothetical
    // aligned verdicts here, including synthetic verbatim spans.
    const data=plan.new;
    const rows=data.training.map(t=>{
      const initial=archived.attempts[0].find(r=>r.id==="on-"+t.lang+"-train");
      assert.equal(initial.result,"?");
      return {...t,record:archived.attempts[0].find(r=>r.id==="on-"+t.lang+"-correct")};
    });
    const replay=await measure("replay",rows,data.fact,data.probes.slice(0,3).map((p,i)=>
      [p.q,"Pelora",["code","identifier","clave"][i]]),data.distractor);
    assert.equal(replayed,6);
    return {matrix,replayed,replay};
  }finally{rmSync(root,{recursive:true,force:true});}
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  console.log(JSON.stringify(await adaptiveTrial(),null,2));
