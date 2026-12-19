import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Store } from "../src/store.mjs";
import { hash } from "../src/patch.mjs";
import { decideRecall, signature } from "../src/recall.mjs";

test("the length-prefiltered lookup matches unfiltered recall and sees other writers", () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "al-length-"));
  const state = join(dir, "state"), skills = join(dir, "skills");
  const scope = "repo:" + hash("length fixture");
  const other = "repo:" + hash("other fixture");
  let store, writer;
  try {
    store = new Store(state, skills);
    writer = new Store(state, skills);
    const content = "Use the orange crates.";
    const id = writer.addFact({scope, content, source:"review:fixture"});
    writer.addFact({scope, content:"Turnips go in the pantry.", source:"review:fixture"});
    const yes = "which violet warehouse route";
    const veto = "when will morning rail dispatch";
    for (const suffix of ["alpha", "beta", "gamma", "delta"]) {
      writer.teachRecall(scope, id, yes + " " + suffix);
      writer.teachRecall(scope, "none", veto + " " + suffix);
      writer.teachRecall(other, "none", yes + " " + suffix);
    }
    const lookup = (query) => store.lookup(scope, query, "", false);
    const legacyDecision = (query) => decideRecall(
      signature(query, store.get("recall-key", null), scope),
      store.recallExamples(scope),
      store.get("recall-order-model:" + scope, null).threshold,
      store.fixedSupport(scope),
    );
    for (const query of [yes+" preview", veto+" preview", yes+" preview now",
      yes+" which preview", "pantry turnips", "x", "x".repeat(2001)]) {
      const expected = legacyDecision(query);
      if (expected === id) assert.deepEqual(lookup(query), {facts:[{content}], linked:true});
      else if (expected === "none") assert.deepEqual(lookup(query), {facts:[], linked:false, abstained:true});
      else assert.deepEqual(lookup(query), {facts:store.facts(scope, query), linked:false});
    }
    assert.equal(legacyDecision(yes+" preview"), id);
    assert.equal(legacyDecision(veto+" preview"), "none");
    assert.equal(legacyDecision(yes+" preview now"), undefined);
    assert.equal(lookup("pantry turnips").facts[0].content, "Turnips go in the pantry.");
    writer.dismissFact(id, scope);
    assert.deepEqual(lookup(yes+" preview"), {facts:[], linked:false});
    writer.clearRecall(scope);
    assert.deepEqual(lookup(veto+" preview"), {facts:[], linked:false});
    assert.equal(store.lookup(other, yes+" preview", "", false).abstained, true);
  } finally {
    writer?.close();
    store?.close();
    rmSync(dir, {recursive:true, force:true});
  }
});
