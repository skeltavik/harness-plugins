import assert from "node:assert/strict";
import { realpathSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { memoryTrial } from "../eval/memory.mjs";
import { fixtureHost } from "../eval/fixture-host.mjs";
import { stressRecall } from "../eval/recall-stress.mjs";
import { decideRecall, signature } from "../src/recall.mjs";
import { Store } from "../src/store.mjs";
import { hash } from "../src/patch.mjs";

test("shared word order, multiplicity and dissent after dropping a word all matter",()=>{
  const example=(words,label="yes")=>({order:words.split(""),terms:[...new Set(words)],label});
  const votes=[example("abcde"),example("abcdf")];
  const query=example("abcdg");
  assert.equal(decideRecall(query,votes,0.5),"yes");
  for(const other of ["abcaa","acbde","abcda"]){
    assert.equal(decideRecall(query,[...votes,example(other,"no")],0.5),"yes");
    assert.equal(decideRecall(example(other),[query,query],0.5),undefined);
  }
  // 3/7 misses at first, but 3/6 can veto after dropping an unmatched term.
  assert.equal(decideRecall(query,[...votes,example("abcxy","no")],0.5),undefined);
});

test("the same interactive learning path works across scripts without correction keywords",async()=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"al-scripts-"));
  const host=fixtureHost(dir),store=host.openStore();
  const cases=JSON.parse(readFileSync(new URL("./fixtures/conversation-feedback.json",import.meta.url),"utf8"));
  try{
    for(const {language,topic,fact,months,feedback} of cases){
      const project=host.context(language);project.start();
      await project.command("on");
      store.addFact({scope:project.scope,content:fact,source:"review:fixture"});
      const [first,second,third,heldOut]=months;
      for(const suffix of [first,second,third]){
        const prompt=topic+" "+suffix;
        project.input(prompt);project.answered(prompt,"…");project.input(feedback);
        assert.ok(project.prepare(feedback)["auto-learn-feedback"]);
        const matches=await project.invoke("learn_from_feedback",{action:"find",value:feedback});
        const candidate=JSON.parse(matches.content[0].text).find(x=>x.content===fact);
        assert.ok(candidate,language);
        assert.ok(!(await project.invoke("learn_from_feedback",{action:"associate",value:candidate.id})).isError);
      }
      assert.equal(store.get("recall-order-model:"+project.scope,null)?.supported,3,language);
      assert.deepEqual(store.recall(project.scope,topic+" "+heldOut),[{content:fact}],language);
      project.stop();
    }
  }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test("calibration retains supported predictions and rejects weak overlap across generated probes",()=>{
  assert.deepEqual(stressRecall(),{
    examples:24,probes:128,answerable:32,
    nearest:{correctOverrides:32,wrongOverrides:64,abstentions:32},
    calibrated:{correctOverrides:32,wrongOverrides:0,abstentions:96},
  });
  const forward=signature("copy records from the source to the destination","key","scope");
  const reverse=signature("copy records from the destination to the source","key","scope");
  assert.deepEqual(forward.terms,reverse.terms);
  assert.notDeepEqual(forward.order,reverse.order);
});

test("held-out retrieval beats the lexical control and withdraws after contradictory feedback", async () => {
  assert.deepEqual(await memoryTrial(), {
    trials: 6, baseline: 2, learned: 4, model: { threshold: 0.5, supported: 6, total: 6 },
    isolated: true, withdrawn: true, restored: true, toolFacts: ["Route the nightly export through queue seven."],
  });
});

test("feedback requires a real follow-up to a completed answer, is scoped and counts once per turn",async()=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"al-feedback-"));
  const host=fixtureHost(dir),project=host.context("alpha"),other=host.context("beta"),store=host.openStore();
  const question="Which copper dispatch schedule?", feedback="Actually that belongs on the seventh queue.";
  const apply=(value,ctx=project)=>ctx.invoke("learn_from_feedback",{action:"associate",value});
  function follow(source="interactive",answered=question){
    project.input(question);project.answered(answered,"Use the catalog.");
    project.input(feedback,source);project.prepare(feedback);
  }
  try{
    project.start();await project.command("on");
    const id=store.addFact({scope:project.scope,content:"Use queue seven.",source:"review:test"});
    const otherId=store.addFact({scope:other.scope,content:"Use queue nine.",source:"review:test"});
    for(const source of ["extension","rpc"]){follow(source);assert.ok((await apply(id)).isError);}
    follow("interactive","Different question");assert.ok((await apply(id)).isError);
    follow();assert.ok((await apply(otherId)).isError);assert.ok((await apply(id,other)).isError);
    assert.deepEqual(store.recallExamples(project.scope),[]);
    assert.ok(!(await apply(id)).isError);
    assert.ok((await project.invoke("learn_from_feedback",{action:"abstain"})).isError);
    follow();await apply(id);
    assert.deepEqual(store.recallExamples(project.scope).map(row=>row.label),[id]);
    follow();await project.invoke("learn_from_feedback",{action:"abstain"});
    assert.equal(store.recallExamples(project.scope)[0].label,"disputed");
    await project.command("memory reset");assert.deepEqual(store.recallExamples(project.scope),[]);
    follow();await project.command("off");assert.ok((await apply(id)).isError);
    assert.deepEqual(host.requests,[]);
  }finally{project.stop();store.close();rmSync(dir,{recursive:true,force:true});}
});

test("a new fact is screened, shown, confirmed in chat and trained against the original question",async()=>{
  const dir=mkdtempSync(join(realpathSync(tmpdir()),"al-confirm-"));
  const host=fixtureHost(dir),project=host.context("alpha"),store=host.openStore();
  const question="Which queue handles nightly exports?", correction="Those go to the overflow queue.", content="Nightly exports use the overflow queue.";
  const invoke=(action,value)=>project.invoke("learn_from_feedback",{action,value});
  function follow(question,answer,reply){
    project.answered(question,answer);project.input(reply);project.prepare(reply);
  }
  try{
    project.start();await project.command("on");await project.command("feedback review");await project.command("classifier fixture/classifier");
    for(const shown of [false,true]){
      project.input(question);follow(question,"Use the main queue.",correction);
      assert.ok(!(await invoke("propose",content)).isError);
      assert.equal(store.listFacts(project.scope).length,0);
      assert.ok((await invoke("confirm")).isError);
      follow(correction,shown?"Save this? "+content:"Save this?", "Yes, that is correct.");
      assert.equal(Boolean((await invoke("confirm")).isError),!shown);
    }
    const [fact]=store.listFacts(project.scope);
    assert.equal(fact.content,content);
    const [row]=store.recallExamples(project.scope);
    assert.equal(row.label,fact.id);
    assert.deepEqual(row.order,signature(question,store.get("recall-key",null),project.scope).order);
    assert.equal(host.screened.length,3);
  }finally{project.stop();store.close();rmSync(dir,{recursive:true,force:true});}
});

test("duplicate votes, negation, expired facts and foreign labels cannot train cross-project recall", () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "al-retention-"));
  const scope = "repo:" + hash("example"), other = "repo:" + hash("elsewhere");
  let store = new Store(join(dir,"state"),join(dir,"skills"));
  const content = "Use queue seven.";
  const topic = "copper midnight rail dispatch";
  try {
    const id = store.addFact({scope, content, source:"review:fixture"});
    assert.throws(() => store.teachRecall(other,id,topic));
    for(let i=0;i<4;i++) store.teachRecall(scope,id,topic+" alpha");
    assert.equal(store.recallExamples(scope).length,1);
    assert.equal(store.get("recall-order-model:"+scope,null).threshold,null);
    for(const word of ["beta","gamma"])store.teachRecall(scope,id,topic+" "+word);
    store.close();
    store = new Store(join(dir,"state"),join(dir,"skills"));
    assert.deepEqual(store.recall(scope,topic+" release"),[{content}]);
    assert.deepEqual(store.recall(scope,"never "+topic+" release"),[]);
    assert.ok(!JSON.stringify(store.recallExamples(scope)).includes("copper"));
    store.db.prepare("UPDATE facts SET expires_at=1 WHERE id=?").run(id);
    assert.deepEqual(store.recall(scope,topic+" release"),[]);
  } finally {
    store.close();
    rmSync(dir,{recursive:true,force:true});
  }
});
