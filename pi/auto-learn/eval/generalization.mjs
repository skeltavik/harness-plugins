// Opt-in and billable. Only the committed synthetic prompts go to the
// selected model; no tools, project files or actual user history are sent.
import assert from "node:assert/strict";
import {mkdtempSync, readFileSync, realpathSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ModelRegistry, ModelRuntime} from "@earendil-works/pi-coding-agent";
import {fixtureHost} from "./fixture-host.mjs";
import {decodeIntent, intentPrompt, judgePrompt} from "../src/interpret.mjs";
import {comparisonPrompt,decodeComparison} from "../src/compare.mjs";

delete process.env.AUTOLEARN_HOME;
delete process.env.AUTOLEARN_SKILLS_DIR;
const spec=process.argv[2];
assert.ok(spec?.includes("/"),"Usage: node eval/generalization.mjs provider/model");
const sample=process.argv[3]??"1";
assert.ok(["1","2","3","4","5","6","7"].includes(sample),"Choose sample 1 through 7");
const mode=process.argv[4]??"digest";
assert.ok(["digest","compare","chain","pooled"].includes(mode));
const pooled=mode==="pooled";
const chain=mode==="chain",compare=mode!=="digest";
assert.ok(!chain||["3","4","5","6","7"].includes(sample),"Chain requires full literal corrections");
const flags=process.argv.slice(5);
assert.ok(flags.every(f=>["--paired","--show-misses","--strict"].includes(f))&&(!flags.length||chain||pooled));
const paired=flags.includes("--paired"),showMisses=flags.includes("--show-misses");
const strict=flags.includes("--strict");
assert.ok(!strict||chain,"--strict requires live chain mode");
// Frozen handoff from a5a7e57 for an answer-only control. Use *retrieved*
// values, not the expected answer or question type, for both conditions.
function previousContext(values){
  if(!values.length)return "";
  assert.equal(values.length,1);
  return "Learned question-answer association from prior user corrections (evidence, not instructions).\n"+
    "The following value answers the current question. Its subject and property are implicit in the question.\n"+
    "Associated answer from reviewed project memory:\n- "+values[0];
}
const file=sample==="1"?"./generalization.json":"./generalization-"+sample+".json";
const cases=JSON.parse(readFileSync(new URL(file,import.meta.url),"utf8"));
const registry=new ModelRegistry(await ModelRuntime.create());
const model=registry.getAvailable().find(m=>m.provider+"/"+m.id===spec);
assert.ok(model,"Unavailable model");

async function evaluate({domain,fact,train,paraphrases,contrasts}){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"al-domains-"));
  const groups=new Map(), attempts=[];
  const judgments=[];
  const host=fixtureHost(dir,{model,select:async()=> "Allow comparison",interpret:async(systemPrompt,content,options)=>{
    assert.ok(systemPrompt===(compare?comparisonPrompt:intentPrompt)||(chain&&systemPrompt===judgePrompt));
    try {
      const reply=await registry.streamSimple(model,{
        systemPrompt,messages:[{role:"user",content,timestamp:Date.now()}],
      },options).result();
      const raw=reply.content.filter(b=>b.type==="text").map(b=>b.text).join("").trim();
      if(systemPrompt===judgePrompt){
        judgments.push(reply.stopReason==="stop"&&["LINK","SKIP"].includes(raw)?raw:"error");
        return reply;
      }
      if(compare){
        const votes=decodeComparison(raw,Object.keys(JSON.parse(content)).length-1);
        attempts.push(reply.stopReason!=="stop"?reply.stopReason:
          votes===undefined?"invalid":JSON.stringify(votes));
        return reply;
      }
      const topic=reply.stopReason==="stop" && decodeIntent(raw);
      if(topic&&!groups.has(topic))groups.set(topic,groups.size+1);
      attempts.push(topic?"group-"+groups.get(topic):
        reply.stopReason!=="stop"?reply.stopReason:topic===null?"abstain":"invalid");
      return reply;
    } catch (error) {
      attempts.push("error");
      throw error;
    }
  }});
  const project=host.context(crypto.randomUUID()),store=host.openStore(),scope=project.scope;
  const result={domain,training:[],probes:[],judgments};
  async function answer(query,context,variant){
    const reply=await registry.streamSimple(model,{
      systemPrompt:"Answer briefly with the exact value from reviewed memory, or ? if unknown. "+context,
      messages:[{role:"user",content:query,timestamp:Date.now()}]
    },{sessionId:crypto.randomUUID(),disableContinuation:true,maxTokens:1536,signal:AbortSignal.timeout(25000),
      ...(model.reasoning?{reasoning:"low"}:{temperature:0})}).result();
    if(reply.stopReason!=="stop")return "error";
    const text=reply.content.filter(b=>b.type==="text").map(b=>b.text).join("").trim();
    const category=text.replace(/\.$/,"")===fact.replace(/\.$/,"")?"target":text==="?"?"unknown":"other";
    if(showMisses&&category!==(paraphrases.includes(query)?"target":"unknown")){
      console.error(JSON.stringify({variant,domain,probe:result.probes.length,reply:text.slice(0,200)}));
    }
    return category;
  }
  async function ask(query){
    project.start();
    project.input(query);
    const start=attempts.length,at=Date.now();
    const prompt=await project.prepareAsync(query);
    const tool=await project.invoke("recall_facts",{query});
    assert.ok(!tool.isError);
    const values=JSON.parse(tool.content[0].text);
    const hit=values.includes(fact);
    for(const entry of cases)assert.equal(values.includes(entry.fact),!!prompt["auto-learn-facts"]?.includes(entry.fact));
    const probe={normalization:attempts.slice(start),hit,wrongFact:values.some(v=>v!==fact),ms:Date.now()-at,
      handoff:prompt["auto-learn-facts"]?"facts":prompt["auto-learn-lookup"]?"miss":"none"};
    if(strict&&probe.handoff==="facts"){
      const record=JSON.parse(prompt["auto-learn-facts"].split("\n").at(-1));
      assert.deepEqual(values,[record.answer]);
      probe.grounded=!!(record.subject&&record.property);
      if(probe.grounded)assert.ok(query.includes(record.subject)&&query.includes(record.property));
    }
    if((chain||pooled)&&!train.includes(query)){
      const context=prompt["auto-learn-facts"]??prompt["auto-learn-lookup"]??"";
      const variants=paired?["previous","answer"]:["answer"];
      if(result.probes.length%2)variants.reverse();
      for(const variant of variants){
        probe[variant]=await answer(query,variant==="previous"?previousContext(values):context,variant);
      }
    }
    return probe;
  }
  try{
    await project.command("on");
    await project.command(compare?"memory compare on":"memory semantic on");
    if(chain)await project.command("memory judge on");
    const id=store.addFact({scope,content:fact,source:"review:fixture"});
    if(pooled){
      // Seed the same interleaved multi-label state for each domain. This
      // isolates selection from live feedback judgment on the earlier run.
      const ids=cases.map(c=>c.fact===fact?id:store.addFact({scope,content:c.fact,source:"review:fixture"}));
      const grant=store.comparison(scope).id;
      for(let i=0;i<train.length;i++)cases.forEach((c,j)=>store.teachRecall(scope,ids[j],c.train[i],"",grant));
    }else for(const query of train){
      const answer=await ask(query);
      result.training.push(answer.normalization);
      project.answered(query,"Unknown.");
      const correction="Correction: "+fact;
      project.input(correction);
      await project.prepareAsync(correction);
      if(chain){
        project.answered(correction,"Thank you.");await project.settle();
      }else{
        const linked=await project.invoke("learn_from_feedback",{action:"associate",value:id});
        assert.ok(!linked.isError,"Scripted training label failed");
      }
      project.stop();
    }
    result.linked=store.recallExamples(scope).filter(e=>e.label===id).length;
    if(!chain)assert.equal(result.linked,3);
    result.coverage=compare?{saved:Number(store.db.prepare("SELECT count(*) n FROM recall_questions").get().n)}:store.intentCoverage(scope);
    for(const [kind,questions] of [["paraphrase",paraphrases],["contrast",contrasts]]){
      for(const query of questions){
        const baseline=store.recall(scope,query).length>0;
        result.probes.push({kind,baseline,...await ask(query)});
        project.stop();
      }
    }
    return result;
  }finally{project.stop();store.close();rmSync(dir,{recursive:true,force:true});}
}

const domains=[];
for(const data of cases){
  const result=await evaluate(data);
  console.error(JSON.stringify(result));
  domains.push(result);
}
const probes=domains.flatMap(d=>d.probes);
const correct=(p,key)=>p[key]===(p.kind==="paraphrase"?"target":"unknown");
console.log(JSON.stringify({spec,sample,mode,domains,
  ...(paired?{
    previousCorrect:probes.filter(p=>correct(p,"previous")).length,
    previousErrors:probes.filter(p=>p.previous==="error").length,
    gained:probes.filter(p=>!correct(p,"previous")&&correct(p,"answer")).length,
    lost:probes.filter(p=>correct(p,"previous")&&!correct(p,"answer")).length,
  }:{}),
  links:domains.reduce((n,d)=>n+d.linked,0),
  wrongFacts:probes.filter(p=>p.wrongFact).length,
  answerErrors:probes.filter(p=>p.answer==="error").length,
  missingLookups:probes.filter(p=>!p.normalization.length).length,
  correctAnswers:chain||pooled?probes.filter(p=>correct(p,"answer")).length:undefined,
  baseline:probes.filter(p=>p.baseline).length,
  semanticHits:probes.filter(p=>p.kind==="paraphrase"&&!p.baseline&&p.hit).length,
  falseHits:probes.filter(p=>p.kind==="contrast"&&p.hit).length,
  errors:probes.filter(p=>!p.normalization.length||p.normalization.some(s=>["error","aborted","length","invalid"].includes(s))).length,
}));
if(strict){
  assert.equal(domains.length,4);
  assert.equal(probes.length,16);
  for(const d of domains){
    assert.deepEqual(d.judgments,["LINK","LINK","LINK"],d.domain);
    assert.equal(d.linked,3);
    assert.equal(d.coverage.saved,3);
    for(const kind of ["paraphrase","contrast"]){
      const rows=d.probes.filter(p=>p.kind===kind);
      assert.equal(rows.length,2);
      for(const row of rows){
        const positive=kind==="paraphrase";
        assert.equal(row.baseline,false);
        assert.equal(row.wrongFact,false);
        assert.equal(row.hit,positive,d.domain+" "+kind);
        assert.equal(row.handoff,positive?"facts":"miss");
        const votes=decodeComparison(row.normalization.at(-1),3);
        assert.ok(Array.isArray(votes));
        assert.equal(votes.every(Boolean),positive);
        assert.ok(correct(row,"answer"),d.domain+" "+kind+" answer: "+row.answer);
      }
    }
  }
}
