import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { memoryTrial } from "../eval/memory.mjs";
import { fixtureHost } from "../eval/fixture-host.mjs";
import { stressRecall } from "../eval/recall-stress.mjs";
import { signature } from "../src/recall.mjs";
import { Store } from "../src/store.mjs";
import { hash } from "../src/patch.mjs";

test("the same interactive learning path works across scripts without correction keywords",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"al-scripts-"));
  const host=fixtureHost(dir),store=host.openStore();
  const cases=[
    ["nl","nachtelijke verwerking van facturen","Gebruik wachtrij zeven.","maart april mei juni"],
    ["en","nightly processing of invoices","Use queue seven.","march april may june"],
    ["es","procesamiento nocturno de facturas","Utiliza la cola siete.","marzo abril mayo junio"],
    ["ar","معالجة الفواتير في الليل","استخدم قائمة الانتظار السابعة.","مارس أبريل مايو يونيو"],
    ["hi","रात में बिलों की प्रक्रिया","सातवीं कतार का उपयोग करें।","मार्च अप्रैल मई जून"],
    ["ja","夜間の請求書処理","七番のキューを使う。","三月 四月 五月 六月"],
    ["zh","夜间发票处理流程","使用第七个队列。","三月 四月 五月 六月"],
    ["th","ประมวลผลใบแจ้งหนี้ตอนกลางคืน","ใช้คิวที่เจ็ด","มีนาคม เมษายน พฤษภาคม มิถุนายน"],
  ];
  try{
    for(const [language,topic,fact,months] of cases){
      const project=host.context(language);project.start();
      await project.command("on");await project.command("memory observe on");
      store.addFact({scope:project.scope,content:fact,source:"review:fixture"});
      const [first,second,third,heldOut]=months.split(" ");
      for(const suffix of [first,second,third]){
        const prompt=topic+" "+suffix;
        project.input(prompt);project.answered(prompt,"…");project.input(fact);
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

test("only opted-in interactive corrections of a completed answer teach an existing fact",async()=>{
  const dir=mkdtempSync(join(tmpdir(),"al-observe-"));
  const host=fixtureHost(dir),project=host.context("alpha"),store=host.openStore();
  const question="Which copper dispatch schedule?", first="Use queue seven.", second="Use queue eight.";
  const correct=(content,source="interactive")=>{
    project.input(question);
    project.answered(question,"Use the catalog.");
    project.input("= "+content,source);
  };
  try{
    project.start();await project.command("on");
    const firstId=store.addFact({scope:project.scope,content:first,source:"review:test"});
    store.addFact({scope:project.scope,content:second,source:"review:test"});
    correct(first);
    await project.command("memory observe on");
    correct(first,"extension");correct(first,"rpc");correct("An unreviewed fact.");
    project.input(question);project.answered("Another question?","Answer.");project.input(first);
    assert.deepEqual(store.recallExamples(project.scope),[]);
    correct(first);correct(first);
    assert.deepEqual(store.recallExamples(project.scope).map(row=>row.label),[firstId]);
    correct(second);
    assert.equal(store.recallExamples(project.scope)[0].label,"disputed");
    await project.command("memory teach "+firstId+" "+question);
    correct(second);
    assert.equal(store.recallExamples(project.scope)[0].label,firstId);
    await project.command("memory reset");correct(first);
    assert.deepEqual(store.recallExamples(project.scope),[]);
    assert.deepEqual(host.requests,[]);
  }finally{project.stop();store.close();rmSync(dir,{recursive:true,force:true});}
});

test("duplicate votes, negation, expired facts and foreign labels cannot train cross-project recall", () => {
  const dir = mkdtempSync(join(tmpdir(), "al-retention-"));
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
