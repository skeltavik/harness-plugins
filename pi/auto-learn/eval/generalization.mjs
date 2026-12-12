// Opt-in and billable. Only the committed synthetic prompts go to the
// selected model; no tools, project files or actual user history are sent.
import assert from "node:assert/strict";
import {mkdtempSync, readFileSync, realpathSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ModelRegistry, ModelRuntime} from "@earendil-works/pi-coding-agent";
import {fixtureHost} from "./fixture-host.mjs";
import {decodeIntent, intentPrompt} from "../src/interpret.mjs";

delete process.env.AUTOLEARN_HOME;
delete process.env.AUTOLEARN_SKILLS_DIR;
const spec=process.argv[2];
assert.ok(spec?.includes("/"),"Usage: node eval/generalization.mjs provider/model");
const sample=process.argv[3]??"1";
assert.ok(["1","2"].includes(sample),"Choose sample 1 or 2");
const file=sample==="1"?"./generalization.json":"./generalization-2.json";
const cases=JSON.parse(readFileSync(new URL(file,import.meta.url),"utf8"));
const registry=new ModelRegistry(await ModelRuntime.create());
const model=registry.getAvailable().find(m=>m.provider+"/"+m.id===spec);
assert.ok(model,"Unavailable model");

async function evaluate({domain,fact,train,paraphrases,contrasts}){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"al-domains-"));
  const groups=new Map(), attempts=[];
  const host=fixtureHost(dir,{model,interpret:async(systemPrompt,content,options)=>{
    assert.equal(systemPrompt,intentPrompt);
    try {
      const reply=await registry.streamSimple(model,{
        systemPrompt,messages:[{role:"user",content,timestamp:Date.now()}],
      },options).result();
      const raw=reply.content.filter(b=>b.type==="text").map(b=>b.text).join("").trim();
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
  const result={domain,training:[],probes:[]};
  async function ask(query){
    project.start();
    project.input(query);
    const start=attempts.length;
    const prompt=await project.prepareAsync(query);
    const tool=await project.invoke("recall_facts",{query});
    assert.ok(!tool.isError);
    const hit=JSON.parse(tool.content[0].text).includes(fact);
    assert.equal(hit,!!prompt["auto-learn-facts"]?.includes(fact));
    return {normalization:attempts.slice(start),hit};
  }
  try{
    await project.command("on");
    await project.command("memory semantic on");
    const id=store.addFact({scope,content:fact,source:"review:fixture"});
    for(const query of train){
      const answer=await ask(query);
      result.training.push(answer.normalization);
      project.answered(query,"Unknown.");
      const correction="Correction: "+fact;
      project.input(correction);
      await project.prepareAsync(correction);
      const linked=await project.invoke("learn_from_feedback",{action:"associate",value:id});
      assert.ok(!linked.isError,"Scripted training label failed");
      project.stop();
    }
    assert.equal(store.recallExamples(scope).length,3);
    result.coverage=store.intentCoverage(scope);
    for(const [kind,questions] of [["paraphrase",paraphrases],["contrast",contrasts]]){
      for(const query of questions){
        const baseline=store.recall(scope,query).some(f=>f.content===fact);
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
console.log(JSON.stringify({spec,sample,domains,
  baseline:probes.filter(p=>p.baseline).length,
  semanticHits:probes.filter(p=>p.kind==="paraphrase"&&!p.baseline&&p.hit).length,
  falseHits:probes.filter(p=>p.kind==="contrast"&&p.hit).length,
  errors:probes.filter(p=>!p.normalization.length||p.normalization.some(s=>["error","aborted","length","invalid"].includes(s))).length,
}));
