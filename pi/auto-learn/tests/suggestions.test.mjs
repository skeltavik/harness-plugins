import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fixtureHost } from "../eval/fixture-host.mjs";

function setup(t) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "al-suggestions-"));
  const dialogs = [];
  let choose = () => "Skip";
  const host = fixtureHost(dir, {
    select(title, options) {
      dialogs.push({ title, options });
      return choose();
    },
  });
  const store = host.openStore();
  t.after(() => { store.close(); rmSync(dir, {recursive:true, force:true}); });
  return { host, store, dialogs, respond: fn => { choose = fn; } };
}

async function exchange(project, question, reply, { aborted=false, source="interactive", action }={}) {
  project.input(question);
  project.answered(question, "I don't know.");
  project.input(reply, source);
  project.prepare(reply);
  if (action) await project.invoke("learn_from_feedback", action);
  project.answered(reply, "OK");
  await project.settle(aborted);
}

test("replay missed feedback: a simulated user links the reviewed answer, never a control", async t => {
  const { host, store, dialogs, respond } = setup(t);
  const cases = JSON.parse(readFileSync(new URL("../eval/live-cases.json", import.meta.url), "utf8"));
  for (const {language, facts, questions, correction, controls, probes} of cases) {
    const project = host.context(language), {scope} = project;
    project.start();
    await project.command("on");
    await project.command("feedback review");
    await project.command("memory suggest on");
    const [target] = facts.map(content => store.addFact({scope,content,source:"review:test"}));
    assert.deepEqual(store.recall(scope, probes[0]), []);
    respond(() => "Link fact");
    for (const [i, question] of questions.entries()) {
      const before = dialogs.length;
      await exchange(project, question, correction);
      assert.equal(dialogs.length, before+1, language);
      assert.ok(dialogs.at(-1).title.includes(facts[0]));
      assert.deepEqual(store.recallExamples(scope).map(e=>e.label), Array(i+1).fill(target));
      await exchange(project, correction, controls[i]);
      assert.equal(dialogs.length, before+1, language);
    }
    assert.deepEqual(store.recall(scope, probes[0]), [{content:facts[0]}], language);
    // A word-cue match is a search suggestion, never an authoritative link.
    assert.deepEqual(store.lookup(scope,probes[1]),{facts:[{content:facts[0]}],linked:false},language);
    assert.equal(store.listFacts(scope).length, facts.length);
    project.stop();
  }
  assert.equal(dialogs.length, 9);
  assert.deepEqual(host.requests, []);
  assert.deepEqual(host.screened, []);
});

test("suggestions require opt-in and explicit approval; stale decisions do not teach", async t => {
  const { host, store, dialogs, respond } = setup(t);
  const project = host.context("one"), {scope} = project;
  const question = "Which team reviews maintenance tickets?";
  const content = "Maple service desk.";
  const tryReply = (text=content, options) => exchange(project, question, text, options);
  project.start();
  await project.command("on");
  await project.command("feedback review");
  const id = store.addFact({scope,content,source:"review:test"});
  await tryReply();
  await project.command("memory suggest on");
  await tryReply(content,{aborted:true});
  await tryReply(content,{source:"rpc"});
  await tryReply("Maple service desk?");
  await tryReply("Translate ‘Maple service desk’");
  await tryReply("Maple service");
  await tryReply("Desk service maple");
  await project.command("passive");
  await tryReply();
  await project.command("on");
  const other = host.context("two");
  store.addFact({scope:other.scope,content,source:"review:test"});
  await exchange(other, question, content);
  const second = store.addFact({scope,content:"Cedar service desk.",source:"review:test"});
  await tryReply("Maple service desk or Cedar service desk.");
  assert.equal(dialogs.length, 0);
  await tryReply();
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0].options[0], "Skip");
  respond(() => undefined);
  await tryReply();
  respond(() => { project.input("Next task"); return "Link fact"; });
  await tryReply();
  respond(() => { store.dismissFact(id,scope); return "Link fact"; });
  await tryReply();
  assert.equal(dialogs.length, 4);
  assert.deepEqual(store.recallExamples(scope), []);
  assert.equal(store.get("recall-key",null), null);
  respond(() => "Link fact");
  await tryReply("Cedar service desk.",{action:{action:"associate",value:second}});
  await tryReply("Cedar service desk.");
  assert.equal(dialogs.length, 4);
  assert.deepEqual(store.recallExamples(scope).map(e=>e.label), [second]);
  await project.command("memory suggest off");
  await exchange(project,"Who takes evening calls?", "Cedar service desk.");
  assert.equal(dialogs.length, 4);
  project.stop();
});
