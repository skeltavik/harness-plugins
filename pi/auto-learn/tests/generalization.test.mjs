import assert from "node:assert/strict";
import {mkdtempSync, realpathSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import first from "../eval/generalization.json" with {type:"json"};
import second from "../eval/generalization-2.json" with {type:"json"};
import third from "../eval/generalization-3.json" with {type:"json"};
import fourth from "../eval/generalization-4.json" with {type:"json"};
import fifth from "../eval/generalization-5.json" with {type:"json"};
import sixth from "../eval/generalization-6.json" with {type:"json"};
import seventh from "../eval/generalization-7.json" with {type:"json"};
import eighth from "../eval/generalization-8.json" with {type:"json"};
import {fixtureHost} from "../eval/fixture-host.mjs";

delete process.env.AUTOLEARN_HOME;
delete process.env.AUTOLEARN_SKILLS_DIR;

// Integrity checks only. The live evaluator, not this test, measures the model.
for(const [i,sample] of [first,second,third,fourth,fifth,sixth,seventh,eighth].entries())for(const data of sample){
  test("sample "+(i+1)+" "+data.domain+": distinct labels and no test answers from lexical or order matching",t=>{
    const dir=mkdtempSync(join(realpathSync(tmpdir()),"al-domains-"));
    const host=fixtureHost(dir),store=host.openStore();
    t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
    const {scope}=host.context(data.domain);
    const {fact,train,paraphrases,contrasts}=data;
    assert.deepEqual([train.length,paraphrases.length,contrasts.length],[3,2,2]);
    assert.equal(new Set([...train,...paraphrases,...contrasts]).size,7);
    const id=store.addFact({scope,content:fact,source:"review:fixture"});
    for(const q of train)store.teachRecall(scope,id,q);
    assert.equal(store.recallExamples(scope).length,3);
    for(const q of [...paraphrases,...contrasts]){
      assert.deepEqual(store.recall(scope,q),[],q);
    }
  });
}
