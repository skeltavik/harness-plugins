import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureHost } from "../eval/fixture-host.mjs";
import { transfer } from "../eval/transfer.mjs";

test("fresh Pi sessions retrieve approved answers with two independent cues",async()=>{
  const results=await transfer();
  assert.equal(results.length,9);
  for(const [i,row] of results.entries()){
    assert.deepEqual(row.answers,i<3?["hit","hit"]:["hit","hit","miss"],row.id);
    assert.equal(row.corrections,i<3?0:1);
    assert.equal(row.wrong+row.falseHits,0);
  }
});

const fact="Violet desk 91.",other="Elm hall 48.";
const reply="The responsible supervisor is "+fact;
const probe="Who is the supervisor for Nimbus?";
function setup(t){
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"cue-review-"));
  const host=fixtureHost(dir),s=host.openStore(),p=host.context("one"),scope=p.scope;
  p.start();
  t.after(()=>{p.stop();s.close();rmSync(dir,{recursive:true,force:true});});
  const [id,otherId]=[fact,other].map(content=>s.addFact({scope,content,source:"review:test"}));
  const question=i=>"Who handles Nimbus tasks in week "+i+"?";
  function teach(i,{reviewed=true,text=reply,q=question(i),target=id}={}){
    const candidate=s.suggestFeedback(scope,q,text,{explicit:true});
    assert.equal(candidate?.id,target);
    assert.ok(s.linkSuggestion(scope,q,text,candidate,"",{explicit:true,reviewed}));
  }
  const lookup=(q=probe)=>s.localCandidate(scope,q)?.content;
  return {s,p,host,scope,id,otherId,question,teach,lookup};
}

test("support counts distinct approved questions and ignores automatic judgments and replay",t=>{
  const {s,scope,teach,lookup}=setup(t);
  teach(1);teach(1);teach(2);teach(3,{reviewed:false});
  assert.equal(lookup(),undefined);
  teach(4);
  assert.equal(lookup(),fact);
  s.set("thresholds:"+scope,{...s.thresholds(scope),support:4});
  assert.equal(lookup(),undefined);
  teach(5);
  assert.equal(lookup(),fact);
  const rows=s.db.prepare("SELECT * FROM recall_cues").all();
  assert.equal(rows.length,4);
  assert.doesNotMatch(JSON.stringify(rows),/Nimbus|week|Violet|supervisor|responsible/i);
  s.clearRecall(scope);
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM recall_cues").get().n,0);
  assert.equal(lookup(),undefined);
});

test("disputed evidence, exact abstention, conflicting labels and expiry veto a cue",t=>{
  const {s,scope,id,otherId,question,teach,lookup}=setup(t);
  for(let i=1;i<=4;i++)teach(i);
  assert.equal(lookup(),fact);
  s.teachRecall(scope,"none",probe);
  assert.equal(lookup(),undefined);
  const variant="Which supervisor oversees Nimbus now?";
  assert.equal(lookup(variant),fact);
  s.teachRecall(scope,otherId,question(1));
  assert.equal(lookup(variant),undefined);
  s.clearRecall(scope);
  for(let i=1;i<=3;i++)teach(i);
  teach(4,{target:otherId,text:"The supervisor is "+other});
  assert.equal(lookup(),undefined);
  s.clearRecall(scope);
  for(let i=1;i<=3;i++)teach(i);
  s.db.prepare("UPDATE facts SET expires_at=1 WHERE id=?").run(id);
  assert.equal(lookup(),undefined);
});

test("unrelated names, ordinary follow-ups, mixed subjects and one-time exceptions do not transfer",t=>{
  const {teach,lookup,otherId}=setup(t);
  for(let i=1;i<=3;i++){
    teach(i);
    teach(i,{target:otherId,text:"The supervisor is "+other,q:"Who handles Stratus tasks in week "+i+"?"});
    teach(i,{text:"Only today the supervisor is "+fact,q:"Who handles Cirrus tasks in week "+i+"?"});
  }
  assert.equal(lookup(),fact);
  assert.equal(lookup("What is the supervisor for Stratus?"),other);
  for(const q of ["Does Nimbus have a deadline?", "What supervisor handles tasks in week 9?",
    "Can you rephrase that?", "Who is the supervisor for Cirrus?",
    "Who is the supervisor for Nimbus and Stratus?", "Except today, who is the Nimbus supervisor?",
    "Translate ‘Who is the Nimbus supervisor?’", "Who is the Nimbus supervisor only this once?"])
    assert.equal(lookup(q),undefined,q);
});

test("unapproved hints cannot enter a session or change optional model grants",async t=>{
  const {s,p,scope,host,teach}=setup(t);
  await p.command("on");
  for(let i=1;i<=3;i++)teach(i);
  const ask=async(source)=>{p.input(probe,source);return (await p.prepareAsync(probe))["auto-learn-facts"];};
  assert.match(await ask("interactive"),/search results/);
  assert.equal(await ask("rpc"),undefined);
  await p.command("off");
  assert.equal(await ask("interactive"),undefined);
  assert.equal(s.get("feedback:"+scope,null),null);
  assert.equal(s.get("helpers:"+scope,null),null);
  assert.deepEqual(host.requests,[]);
});

test("permuted unrelated subjects sharing a property and a suffix never swap facts",t=>{
  const {s,scope}=setup(t);
  const names=["Primrose","Vesper","Dahlia","Marigold","Thistle","Bamboo","Hawthorn","Foxglove"];
  const facts=names.map((_,i)=>"Branch cabinet "+((i*5+3)%names.length)+".");
  for(const [i,name] of names.entries()){
    const content=facts[i],id=s.addFact({scope,content,source:"review:test"});
    for(const period of ["February","March","April"]){
      const question="Where are the "+name+" records for "+period+"?";
      assert.ok(s.linkSuggestion(scope,question,"The repository is "+content,{id,content},"",{reviewed:true}));
    }
  }
  for(const [i,name] of names.entries()){
    assert.equal(s.localCandidate(scope,"Which repository should I use for "+name+"?")?.content,facts[i]);
    for(const q of ["What color is "+name+"?", "What repository for "+name+"s?",
      "Which repository for "+name+" and "+names[(i+1)%names.length]+"?",
      "Which repository for "+name+" only for today?","Do not use the repository for "+name+"?"])
      assert.equal(s.localCandidate(scope,q),undefined,q);
  }
  assert.equal(s.localCandidate(scope,"Which repository for the records for May?"),undefined);
});

import { semanticPairs } from "../eval/semantic-pairs.mjs";

test("simulated subject and property must match as a pair, without mixing aliases",async()=>{
  assert.deepEqual(await semanticPairs(),{cases:6,simulatedCalls:72,withoutTrainingPairs:0,aligned:6,
    changedProperty:0,changedSubject:0,crossedAliases:0,ambiguous:0});
});

test("semantic enrollment reports missing evidence and preserves reviewed local search until tagging",async t=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"semantic-enrollment-"));
  const model={provider:"test",id:"reader"};
  let raw=JSON.stringify({subject:"nimbus",intent:"supervisor"});
  const host=fixtureHost(dir,{model,interpret:async()=>({stopReason:"stop",content:[{type:"text",text:raw}]})});
  const p=host.context("alpha"),s=host.openStore(),scope=p.scope;
  p.start();
  t.after(()=>{p.stop();s.close();rmSync(dir,{recursive:true,force:true});});
  await p.command("on");
  const id=s.addFact({scope,content:fact,source:"review:fixture"});
  for(const period of ["February","March","April"]){
    const q="Who handles Nimbus tasks in "+period+"?";
    s.linkSuggestion(scope,q,reply,{content:fact,id},"",{reviewed:true});
  }
  await p.command("memory semantic on");
  assert.match(host.messages.at(-1),/3 prior examples/);
  const search=async()=>{p.input(probe);return (await p.prepareAsync(probe))["auto-learn-facts"];};
  assert.match(await search(),/search results/);
  raw="null";
  assert.equal(await search(),undefined);
  raw=JSON.stringify({subject:"nimbus",intent:"supervisor"});
  s.teachRecall(scope,"none","Who oversees the Nimbus project?",JSON.stringify(["test/reader",'["nimbus","supervisor"]']));
  assert.equal(await search(),undefined);
});
