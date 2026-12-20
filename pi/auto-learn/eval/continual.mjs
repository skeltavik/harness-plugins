import { realpathSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fixtureHost } from "./fixture-host.mjs";
import { base, blue, red, suite } from "./dispatch.mjs";
import { move, freezeSuite } from "../src/replay.mjs";
import { climb } from "../src/climb.mjs";
import { experiences } from "../src/experience.mjs";

// Inject one wrong positive per language to exercise the approval boundary.
// Never interpret this oracle or the scripted approvals as model accuracy.
export async function continual() {
  const cases=JSON.parse(readFileSync(new URL("./live-cases.json",import.meta.url),"utf8"));
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"continual-"));
  const acquisition={corrections:0,correctLinks:0,controls:0,falseOffers:0,falseLearning:0};
  const retrieval={baseline:0,probes:0,familiar:0,paraphrase:0,wrong:0,abstained:0,repeatedCorrections:0};
  const cost={classifierFixtures:0,stateBytes:0,realModelCalls:0};
  let positive=false,approve=false;
  const host=fixtureHost(dir,{
    registry:{
      getAvailableOfType:async()=>[{provider:"fixture",id:"feedback",api:"fixture",baseUrl:"http://localhost:9000"}],
      classify:async(_model,{state,questions})=>{
        cost.classifierFixtures++;
        cost.stateBytes+=Buffer.byteLength(JSON.stringify(state));
        return {stopReason:"stop",answers:Object.fromEntries(Object.keys(questions).map(k=>
          [k,{type:"bool",probability:positive&&k==="correction"?1:0}]))};
      },
    },
    select:(_title,options)=>{
      if(options.includes("Approve for project"))return "Approve for project";
      if(!approve)acquisition.falseOffers++;
      return approve&&options.includes("Link reviewed fact")?"Link reviewed fact":"Skip";
    },
  });
  const s=host.openStore();
  try{
    for(const {language,questions,correction,controls,probes,facts} of cases){
      const p=host.context(language),scope=p.scope;
      p.start();
      await p.command("on");
      await p.command("feedback review");
      await p.command("feedback fixture/feedback");
      const [target]=facts.map(content=>s.addFact({scope,content,source:"review:test"}));
      const hits=q=>s.recall(scope,q).map(f=>f.content);
      retrieval.baseline+=probes.filter(q=>hits(q).includes(facts[0])).length;
      const state=()=>JSON.stringify([s.recallExamples(scope),s.proposals(scope),s.listFacts(scope),experiences(s,scope)]);
      async function exchange(question,reply){
        p.stop();
        p.start();
        p.input(question);
        await p.prepareAsync(question);
        p.append(question,"Unknown");
        await p.settle();
        p.input(reply);
        await p.prepareAsync(reply);
        p.append(reply,"OK");
        await p.settle();
      }
      for(const [i,question] of questions.entries()){
        positive=approve=true;
        acquisition.corrections++;
        await exchange(question,correction);
        const before=state();
        approve=false;
        positive=i===0;
        acquisition.controls++;
        await exchange(correction,controls[i]);
        if(before!==state())acquisition.falseLearning++;
      }
      acquisition.correctLinks+=s.recallExamples(scope).filter(e=>e.label===target).length;
      for(const [i,q] of probes.entries()){
        retrieval.probes++;
        const found=hits(q);
        if(found.length===1&&found[0]===facts[0])retrieval[i?"paraphrase":"familiar"]++;
        else{
          retrieval[found.length?"wrong":"abstained"]++;
          if(!hits(q).includes(facts[0]))retrieval.repeatedCorrections++;
        }
      }
      p.stop();
    }
    const {report}=climb(base,[blue,red].map(p=>move(base,p)),freezeSuite(suite));
    const skill={search:[report.initial.success,report.epochs.at(-1).trials[0].result.success],
      holdout:[report.validation.champion.success,report.validation.challenger.success],
      verdict:report.verdict,noise:report.noise,cells:report.cells,bytes:report.bytes};
    return {acquisition,retrieval,skill,cost};
  }finally{s.close();rmSync(dir,{recursive:true,force:true});}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
  console.log(JSON.stringify(await continual(),null,2));
