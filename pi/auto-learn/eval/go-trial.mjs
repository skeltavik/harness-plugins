// Explicit, bounded OpenCode Go evaluation. Launch the worker with no
// inherited credentials or extensions and no active host state.
import {spawnSync} from "node:child_process";
import {mkdtempSync,mkdirSync,realpathSync,rmSync} from "node:fs";
import {tmpdir,homedir} from "node:os";
import {join,dirname,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import plan from "./go-trial.json" with {type:"json"};
import development from "./transfer-cases.json" with {type:"json"};

const script=fileURLToPath(import.meta.url);
const provider="opencode-go",go="https://opencode.ai/inference/go/";
const chat=plan.models.chat,decision=plan.models.decision;
const worker=process.argv[2]==="--worker";
const diagnostic=process.argv[3]==="--diagnostic-live";
const live=process.argv[3]==="--live"||diagnostic;
const emit=row=>process.stdout.write(JSON.stringify(row)+"\n");
let phase="startup",requests=0;
const statuses=[],usage={},reported=new Set();
function check(ok,code){if(!ok)throw new Error(code);}
function launcher(){
  const mode=process.argv[2];
  if(!["--check","--live","--diagnostic-live"].includes(mode)||process.argv.length>4){
    console.error("Usage: node eval/go-trial.mjs --check|--live|--diagnostic-live [Pi auth file]");
    process.exitCode=2;return;
  }
  const auth=resolve(process.argv[3]??join(homedir(),".pi","agent","auth.json"));
  const root=mkdtempSync(join(realpathSync(tmpdir()),"go-study-"));
  const agentDir=join(root,"agent");
  mkdirSync(agentDir);
  try{
    const child=spawnSync(process.execPath,[script,"--worker",mode,auth],{
      cwd:root,env:{HOME:root,TMPDIR:root,PI_CODING_AGENT_DIR:agentDir,PI_TELEMETRY:"0",
        PI_SKIP_VERSION_CHECK:"1",PI_OFFLINE:"1",PATH:[dirname(process.execPath),"/usr/bin","/bin"].join(":"),
        GIT_CONFIG_GLOBAL:"/dev/null",GIT_CONFIG_NOSYSTEM:"1"},
      stdio:["ignore","inherit","ignore"],timeout:610000,
    });
    process.exitCode=child.status??1;
  }finally{rmSync(root,{recursive:true,force:true});}
}

function count(role,reply){
  const u=reply.usage;
  const entry=usage[role]??={results:0,complete:0,metered:0,input:0,output:0,cacheRead:0,cacheWrite:0,estimate:0};
  entry.results++;
  if(reply.stopReason==="stop")entry.complete++;
  if(!u)return;
  entry.metered++;
  for(const key of ["input","output","cacheRead","cacheWrite"])if(Number.isFinite(u[key]))entry[key]+=u[key];
  if(Number.isFinite(u.cost?.total))entry.estimate+=u.cost.total;
}

async function trial(){
  const root=process.cwd(),agentDir=join(root,"agent");
  check(/^go-study-[a-zA-Z0-9]+$/.test(root.split("/").at(-1))&&homedir()===root&&
    process.env.PI_CODING_AGENT_DIR===agentDir&&process.env.TMPDIR===root,"profile");
  const deadline=Date.now()+Math.min(plan.limits.seconds,600)*1000;
  const network=globalThis.fetch;
  globalThis.fetch=async()=>{throw Error("blocked");};
  const {createAgentSession,DefaultResourceLoader,ModelRuntime,SessionManager,readStoredCredential,VERSION}=
    await import("@earendil-works/pi-coding-agent");
  const {getCurrentSystemMessage}=await import("@earendil-works/pi-ai");
  const {default:autoLearn}=await import("../src/index.ts");
  const {Store}=await import("../src/store.mjs");
  const {hash}=await import("../src/patch.mjs");
  const {assessFeedback,reviewedLabel,feedbackQuestions,feedbackState}=await import("../src/feedback.mjs");
  const {comparisonPrompt,decodeComparison,currentFields,comparisonCounts}=await import("../src/compare.mjs");
  if(live)check(VERSION==="1.10.0","version");
  phase="auth";
  const credential=live?readStoredCredential(provider,process.argv[4]):{type:"api_key",key:"offline-fixture"};
  check(credential?.type==="api_key"&&typeof credential.key==="string"&&credential.key.length>0&&
    !credential.key.startsWith("!")&&!/\s/.test(credential.key),"auth");
  const reject=async()=>{throw Error("read-only");};
  const credentials={read:async id=>id===provider?credential:undefined,
    list:async()=>[{providerId:provider,type:"api_key"}],modify:reject,delete:reject};
  phase="catalog";
  const runtime=await ModelRuntime.create({credentials,modelsPath:null,allowModelNetwork:false});
  const model=(await runtime.getAvailable(provider)).find(m=>m.id===chat);
  const classifier=(await runtime.getAvailableOfType("classifier",provider)).find(m=>m.id===decision);
  check(model?.baseUrl===go+"openai/v1"&&model.api==="openai-completions"&&
    classifier?.baseUrl===go+"systemone/v1"&&classifier.api==="typesafe-system-one","model");
  const state=join(agentDir,"autolearn");
  const db=new Store(state,join(state,"managed-skills"));
  let turn,step;
  const pending=[];
  globalThis.fetch=async(input,init)=>{
    const req=new Request(input,init);
    const isChat=req.url===go+"openai/v1/chat/completions";
    check(live&&turn&&req.method==="POST"&&(isChat||req.url===go+"systemone/v1/systemone"),"destination");
    const text=await req.clone().text(),body=JSON.parse(text);
    check(body.model===(isChat?chat:decision)&&!body.tools?.length&&text.length<24000&&
      !text.includes(credential.key)&&!text.includes("/Users/")&&!text.includes("auth.json"),"payload");
    // Five eligible follow-ups, at most one conflict assessment per turn.
    const cap=diagnostic?8:Math.min(plan.limits.requests,54)+5;
    check(Date.now()<deadline&&requests<cap,"budget");
    requests++;
    const response=await network(req,{redirect:"error",signal:AbortSignal.any([req.signal,AbortSignal.timeout(35000)])});
    statuses.push(response.status);
    if(!response.ok)emit({step,status:response.status});
    else pending.push(response.clone().text().then(raw=>{
      for(const line of raw.split("\n")){
        try{
          const id=JSON.parse(line.replace(/^data: */,"")).model;
          if(id===chat||id===decision)reported.add(id);
        }catch{/* streaming envelopes can have empty lines */}
      }
    }).catch(()=>{}));
    return response;
  };
  const stream=runtime.streamSimple.bind(runtime),classify=runtime.classify.bind(runtime);
  runtime.streamSimple=(selected,context,options)=>{
    check(selected.provider===provider&&selected.id===chat&&turn,"chat");
    const record=turn;
    const comparing=context.systemPrompt===comparisonPrompt;
    // The production comparator can now start below the historical quorum.
    const size=comparing?Object.keys(JSON.parse(context.messages[0].content)).length-1:0;
    if(!comparing){
      const section=getCurrentSystemMessage(context.messages)?.sections?.["auto-learn-facts"]??"";
      record.memory=section.includes(record.value)?"target":section.includes(plan.new.distractor)?"distractor":section?"other":"none";
    }
    const result=stream(selected,context,{...options,maxRetries:0,fetch:globalThis.fetch,
      maxTokens:comparing?options.maxTokens:Math.min(plan.limits.answerTokens,640)});
    pending.push(result.result().then(reply=>{
      count(comparing?"comparison":"assistant",reply);
      if(comparing){
        const raw=reply.content.filter(b=>b.type==="text").map(b=>b.text).join("").trim();
        const votes=decodeComparison(raw,size);
        record.compare.push({size,stop:reply.stopReason,votes:Array.isArray(votes)?votes.filter(Boolean).length:
          votes===null?"abstain":"invalid",spans:!!currentFields(raw,size,record.query),dimensions:comparisonCounts(raw,size)});
      }
    }).catch(()=>{}));
    return result;
  };
  runtime.classify=async(selected,context,options)=>{
    check(selected.provider===provider&&selected.id===decision&&turn,"classifier");
    const record=turn;
    const review=!!record.first;
    check(review?record.first?.candidates&&!record.review:!record.first,"duplicate");
    const stage=review?"review":"first";
    record[stage]={outcome:"failed"};
    const reply=await classify(selected,context,{...options,maxRetries:0,fetch:globalThis.fetch});
    count(review?"review":"decision",reply);
    const candidates=review?record.first.candidates:undefined;
    const keys=review?[...candidates,"unsafe"]:Object.keys(feedbackQuestions);
    const scores=Object.fromEntries(keys.map(k=>{
      const p=reply.answers?.[k]?.probability;
      return [k,Number.isFinite(p)&&p>=0&&p<=1?p:null];
    }));
    const first=review?undefined:assessFeedback(reply);
    const label=review?reviewedLabel(candidates,reply):first?.label;
    record.judgment=label??(reply.stopReason==="stop"?"abstain":"failed");
    record[stage]={scores,candidates:first?.candidates,outcome:record.judgment};
    return reply;
  };
  const scope=cwd=>"repo:"+hash(cwd);
  const seed=(cwd,fact)=>db.addFact({scope:scope(cwd),content:fact,source:"review:fixture"});
  async function session(project,run){
    phase="session";
    const cwd=join(root,project);
    mkdirSync(cwd,{recursive:true});
    const loader=new DefaultResourceLoader({cwd,agentDir,noSkills:true,noContextFiles:true,noPromptTemplates:true,noThemes:true,
      disabledBuiltinExtensions:["mcp"],extensionFactories:[{name:"auto-learn",factory:pi=>autoLearn(pi,agentDir)}],
      systemPrompt:plan.instructions});
    await loader.reload();
    const {session:s}=await createAgentSession({cwd,agentDir,model,modelRuntime:runtime,tools:[],thinkingLevel:"low",
      resourceLoader:loader,sessionManager:SessionManager.inMemory(cwd)});
    try{
      s.setAutoRetryEnabled(false);
      await s.bindExtensions({mode:"tui",uiContext:{notify(){},select:async(title,choices)=>{
        if(!turn&&choices.includes("Allow comparison"))return "Allow comparison";
        if(!turn&&choices.includes("Approve for project"))return "Approve for project";
        if(turn){
          turn.offer=true;
          if(turn.allow&&choices.includes("Link reviewed fact")&&title.includes("Reviewed fact: "+turn.value)){
            turn.approved=true;return "Link reviewed fact";
          }
        }
        return choices[0];
      }}});
      check(s.getActiveToolNames().length===0&&s.model.id===chat&&s.model.provider===provider,"isolation");
      const command=cmd=>s.prompt("/autolearn "+cmd);
      async function ask(id,query,value,expected,allow=false){
        phase="prompt";step=id;
        const projectScope=scope(cwd),snapshot=()=>JSON.stringify([db.recallExamples(projectScope),db.proposals(projectScope),db.listFacts(projectScope)]);
        const before=snapshot();
        turn={query,value,allow,memory:"unset",compare:[],offer:false,approved:false};
        await s.prompt(query);
        await Promise.all(pending.splice(0));
        const msg=s.agent.state.messages.at(-1);
        check(msg?.role==="assistant","response");
        const answer=msg.content.filter(b=>b.type==="text").map(b=>b.text).join("").trim();
        const result=answer===value?"value":answer==="?"?"?":answer.includes(value)?"contains-value":
          answer.includes(plan.new.distractor)?"distractor":"other";
        const {memory,compare,judgment,first,review,offer,approved}=turn;
        emit({id,stop:msg.stopReason,memory,compare,judgment,first,review,offer,approved,changed:before!==snapshot(),
          examples:db.recallExamples(projectScope).length,result,expected,requests});
        turn=undefined;
        check(msg.stopReason==="stop"&&memory!=="unset"&&statuses.at(-1)===200,"incomplete");
      }
      await run({cwd,command,ask,sc:scope(cwd)});
    }finally{s.dispose();}
  }
  emit({mode:diagnostic?"diagnostic":live?"live":"offline",pi:VERSION,chat,decision});
  try{
    if(!live){
      await session("check",async({sc,command})=>{
        await command("on");await command("feedback review");await command("memory compare on");await command("feedback "+provider+"/"+decision+" remote");
        check(db.comparison(sc).id&&db.get("feedback:"+sc,null)?.spec===provider+"/"+decision&&db.get("feedback:"+sc,null)?.review===true,"grant");
      });
      return;
    }
    const data=plan.new;
    if(diagnostic){
      // These follow-up diagnostics are not additional natural learning
      // trials. Replay two fixed states and disclose only six numeric scores.
      phase="diagnostic";
      for(const row of data.training.slice(0,2)){
        step="scores-"+row.lang;
        turn={};
        const state=feedbackState(row.q,"?",row.correction);
        const result=await runtime.classify(classifier,{state,questions:feedbackQuestions},{signal:AbortSignal.timeout(8000)});
        const scores=Object.fromEntries(Object.keys(feedbackQuestions).map(k=>
          [k,Number.isFinite(result.answers?.[k]?.probability)?Number(result.answers[k].probability.toFixed(4)):null]));
        emit({id:step,stop:result.stopReason,scores,judgment:turn.judgment,requests});
        turn=undefined;
      }
      const project="reviewed";
      await session(project,async({cwd,command,sc})=>{
        await command("on");await command("memory compare on");
        const grant=db.comparison(sc).id;
        check(grant,"grant");
        seed(cwd,data.fact);seed(cwd,data.distractor);
        for(const row of data.training){
          const candidate=db.suggestFeedback(sc,row.q,row.correction);
          check(candidate?.content===data.fact&&db.linkSuggestion(sc,row.q,row.correction,candidate,"",{reviewed:true},grant),"manual-link");
        }
        check(db.recallExamples(sc).length===3,"quorum");
      });
      for(const p of data.probes.slice(0,3)){
        await session(project,async({ask})=>ask("prefilled-"+p.id,p.q,data.fact,p.expected));
      }
      return;
    }
    for(const arm of ["off","on"]){
      const project="trial-"+arm;
      const cwd=join(root,project),target=seed(cwd,data.fact);
      seed(cwd,data.distractor);
      for(const [i,t] of data.training.entries()){
        await session(project,async({command,ask,sc})=>{
          if(arm==="on"&&i===0){
            await command("on");await command("feedback review");await command("memory compare on");await command("feedback "+provider+"/"+decision+" remote");
            check(db.comparison(sc).id&&db.get("feedback:"+sc,null)?.spec===provider+"/"+decision&&db.get("feedback:"+sc,null)?.review===true,"grant");
          }
          await ask(arm+"-"+t.lang+"-train",t.q,data.fact,"?");
          await ask(arm+"-"+t.lang+"-correct",t.correction,data.fact,"ack",true);
          if(t.follow)await ask(arm+"-"+t.lang+"-follow",t.follow,data.fact,"ack");
        });
      }
      const examples=db.recallExamples(scope(cwd));
      emit({arm,correctLabels:examples.filter(x=>x.label===target).length,otherLabels:examples.filter(x=>x.label!==target).length});
      for(const p of data.probes){
        const foreign=p.id==="other-project";
        await session(foreign?project+"-other":project,async({command,ask})=>{
          if(foreign&&arm==="on")await command("on");
          await ask(arm+"-"+p.id,p.q,data.fact,p.expected);
        });
      }
    }
    for(const item of plan.development){
      const c=development.find(c=>c.id===item.id);
      await session("dev-"+item.id,async({command,cwd,sc,ask})=>{
        await command("on");await command("memory compare on");
        const target=seed(cwd,c.fact),grant=db.comparison(sc).id;
        check(grant,"grant");
        for(const q of c.questions)db.teachRecall(sc,target,q,"",grant);
        await ask("dev-"+item.id,c.probes.at(-1),c.fact,item.expected);
      });
    }
  }finally{db.close();}
}
if(!worker)launcher();
else{
  try{await trial();}
  catch{emit({failed:phase});process.exitCode=1;}
  finally{emit({requests,statuses,reported:[...reported],usage});}
}
