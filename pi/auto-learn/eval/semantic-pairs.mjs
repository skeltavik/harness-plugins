// Contract test, not a recognizer. Feed the same question different synthetic
// parser outputs. A hit tests the wiring and quorum, never model comprehension.
import assert from "node:assert/strict";
import { mkdtempSync,realpathSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join,resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fixtureHost } from "./fixture-host.mjs";
import cases from "./transfer-cases.json" with {type:"json"};

// These describe the training questions. Equivalence of each probe is an
// independent human judgment. In particular arrival and start can differ.
const pairs=[
  ["Bracken minutes","storage location"],
  ["Oriole rehearsal","start time"],
  ["cherry exhibition","reception location"],
  ["Mirador plans","reviewer"],
  ["Magnolia bookings","coordinator"],
  ["Aster bookings","coordinator"],
];

export async function semanticPairs(){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"semantic-pairs-"));
  const model={provider:"fixture",id:"pair-reader"};
  let response,calls=0;
  const host=fixtureHost(dir,{model,interpret:async()=>{
    calls++;
    return {stopReason:"stop",content:[{type:"text",text:JSON.stringify(response)}]};
  }});
  const store=host.openStore();
  const totals={withoutTrainingPairs:0,aligned:0,changedProperty:0,changedSubject:0,crossedAliases:0,ambiguous:0};
  try{
    for(const [i,{id,fact,questions,probes}] of cases.entries()){
      const p=host.context(id),scope=p.scope,probe=probes.at(-1);
      const [subject,intent]=pairs[i];
      const [other,property]=pairs[(i+1)%pairs.length];
      const changed=property===intent?"price":property;
      p.start();
      await p.command("on");
      const label=store.addFact({scope,content:fact,source:"review:fixture"});
      for(const q of questions)store.teachRecall(scope,label,q);
      assert.deepEqual(store.intentCoverage(scope),{tagged:0,missing:3});
      await p.command("memory semantic on");
      async function section(q,record){
        response=record;
        p.input(q);
        return (await p.prepareAsync(q))["auto-learn-facts"];
      }
      async function score(key,record){
        const result=await section(probe,record);
        if(result){
          assert.ok(result.includes(fact));
          totals[key]++;
        }
      }
      await score("withoutTrainingPairs",{subject,intent});
      // Re-create the training events under the semantic opt-in. Simulate
      // identical parser outputs for three distinct approved signatures.
      store.clearRecall(scope);
      for(const q of questions){
        await section(q,{subject,intent});
        p.answered(q,"Unknown");
        await section(fact,null);
        const result=await p.invoke("learn_from_feedback",{action:"associate",value:label});
        assert.ok(!result.isError);
      }
      assert.deepEqual(store.intentCoverage(scope),{tagged:3,missing:0});
      await score("aligned",{subject,intent});
      await score("changedProperty",{subject,intent:changed});
      await score("changedSubject",{subject:other,intent});
      await score("crossedAliases",{subject,intent:changed,aliases:[[other,intent]]});
      await score("ambiguous",null);
      assert.equal(store.recallExamples(scope).length,3);
      p.stop();
    }
    return {cases:cases.length,simulatedCalls:calls,...totals};
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href)
  console.log(await semanticPairs());
