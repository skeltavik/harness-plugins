import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fixtureHost } from "../eval/fixture-host.mjs";
import { intentPrompt, judgePrompt, parseIntent } from "../src/interpret.mjs";

const model = {provider:"fixture", id:"reader"};
const intent = JSON.stringify({subject:"atlas",intent:"owner"});

function setup(t, respond) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "al-interpret-"));
  const calls = [];
  const host = fixtureHost(dir, {model, interpret:async (prompt, text, options) => {
    calls.push({prompt, data:JSON.parse(text), session:options.sessionId});
    const result = await respond(prompt);
    return {stopReason:"stop", content:[{type:"text",text:result}]};
  }});
  const project = host.context("one"), store = host.openStore();
  project.start();
  t.after(() => { project.stop(); store.close(); rmSync(dir,{recursive:true,force:true}); });
  const scope = project.scope;
  const id = store.addFact({scope,content:"Redwood service team.",source:"review:test"});
  return {project, store, calls, scope, id};
}

test("semantic fallback needs independent unanimous examples and respects reset, conflict and project scope", t => {
  const {store, scope, id} = setup(t, () => intent);
  const query = "Who maintains Atlas now?";
  const teach = q => store.teachRecall(scope,id,q,intent);
  teach("Who looks after Atlas?");
  teach("Who looks after Atlas?");
  teach("Atlas falls under which group?");
  assert.deepEqual(store.recall(scope,query,intent),[]);
  teach("Which department manages the Atlas package?");
  assert.deepEqual(store.recall(scope,query),[]);
  assert.deepEqual(store.recall(scope,query,intent),[{content:"Redwood service team."}]);
  assert.deepEqual(store.recall("other",query,intent),[]);
  assert.deepEqual(store.recall(scope,query,"different"),[]);
  assert.doesNotMatch(JSON.stringify(store.db.prepare("SELECT * FROM recall_intents").all()),/atlas|owner/i);
  store.teachRecall(scope,"none","Who looks after Atlas?");
  assert.deepEqual(store.recall(scope,query,intent),[]);
  store.clearRecall(scope);
  assert.deepEqual(store.db.prepare("SELECT * FROM recall_intents").all(),[]);
});

test("contrary exact labels, inactive facts and lexical hits beat semantic suggestions", t => {
  const {store,scope,id} = setup(t, () => intent);
  for (const q of ["Maintainer of Atlas?", "Whose project is Atlas?", "Who manages this library?"]) {
    store.teachRecall(scope,id,q,intent);
  }
  const query="Who has responsibility for Atlas now?";
  assert.equal(store.lookup(scope,query,intent).linked,true);
  store.teachRecall(scope,"none",query);
  assert.deepEqual(store.recall(scope,query,intent),[]);
  store.addFact({scope,content:"Banyan unit.",source:"review:test"});
  assert.equal(store.lookup(scope,"Which department manages Banyan?",intent).linked,false);
  store.dismissFact(id,scope);
  assert.deepEqual(store.recall(scope,"Who takes care of Atlas nowadays?",intent),[]);
});

test("only interactive, opted-in questions reach the selected model; both prompt and tool use the digest", async t => {
  const {project, calls, id, store, scope} = setup(t, () => intent);
  const query = "Who maintains Atlas now?";
  await project.command("on");
  project.input(query); await project.prepareAsync(query);
  await project.command("memory semantic on");
  project.input(query,"rpc"); await project.prepareAsync(query);
  assert.equal(calls.length,0);
  for (const q of ["Who looks after Atlas?", "Who is responsible for Atlas?", "Which group maintains the Atlas package?"]) {
    project.input(q); await project.prepareAsync(q);
    project.answered(q,"Unknown");
    project.input("It is Redwood."); await project.prepareAsync("It is Redwood.");
    const result = await project.invoke("learn_from_feedback",{action:"associate",value:id});
    assert.ok(!result.isError);
  }
  project.input(query);
  assert.match((await project.prepareAsync(query))["auto-learn-facts"], /Redwood/);
  assert.ok(calls.every(c => c.session==="one" && c.prompt===intentPrompt && Object.keys(c.data).join()==="question"));
  assert.equal((await project.invoke("recall_facts",{query})).details.count,1);
  await project.command("memory semantic off");
  project.input(query);
  assert.equal((await project.prepareAsync(query))["auto-learn-facts"],undefined);
  assert.equal(calls.length,7);
  assert.equal(store.recallExamples(scope).length,3);
});

test("judge is opt-in, requires literal evidence and exact approval, and never opens a dialog", async t => {
  let decision = "LINK";
  const {project, store, calls, scope, id} = setup(t, () => decision);
  const reply = "Actually those go to the Redwood service team.";
  async function correct(question, text=reply, tool=false) {
    project.input(question);
    await project.prepareAsync(question);
    project.answered(question,"I don't know.");
    project.input(text);
    await project.prepareAsync(text);
    if (tool) await project.invoke("learn_from_feedback",{action:"associate",value:id});
    project.answered(text,"OK");
    await project.settle();
  }
  await project.command("on");
  await correct("Where should returns go?");
  await project.command("memory judge on");
  await correct("Who handles urgent requests?", "Probably Redwood.");
  assert.equal(calls.length,0);
  await correct("Where should returns go?");
  assert.deepEqual(store.recallExamples(scope).map(e=>e.label),[id]);
  assert.equal(calls[0].prompt,judgePrompt);
  assert.equal(calls[0].session,"one");
  assert.equal(calls[0].data.answer,"I don't know.");
  decision = "SKIP";
  await correct("Who handles urgent requests?", "Not the Redwood service team.");
  await correct("Who handles urgent requests?",reply,true);
  decision = "LINK with conditions";
  await correct("Who handles urgent requests?");
  assert.equal(calls.length,4);
  assert.equal(store.recallExamples(scope).length,1);
  decision = "LINK";
  await correct("Who handles urgent requests?",reply,true);
  assert.equal(calls.length,5);
  assert.equal(store.recallExamples(scope).length,2);
  assert.equal(store.listFacts(scope).length,1);
});

test("an explicit judged correction disputes a previous link; unsolicited matching stays silent", async t => {
  const {project,store,scope,id,calls} = setup(t, () => "LINK");
  const second = store.addFact({scope,content:"Maple help desk.",source:"review:test"});
  await project.command("on");
  await project.command("memory judge on");
  const question = "Who handles Monday exports?";
  const reply = "Actually, the Maple help desk.";
  for (const day of ["Monday","Tuesday","Wednesday"]) {
    store.teachRecall(scope,id,question.replace("Monday",day),intent);
  }
  const probe = "Where should export requests go?";
  assert.equal(store.lookup(scope,probe,intent).linked,true);
  async function follow() {
    project.input(question); project.answered(question,"Redwood service team.");
    project.input(reply); await project.prepareAsync(reply);
  }
  await follow();
  project.answered(reply,"Understood"); await project.settle();
  assert.equal(calls.length,0);
  await follow();
  const associate = value => project.invoke("learn_from_feedback",{action:"associate",value});
  assert.ok((await associate(id)).isError);
  assert.ok(!(await associate(second)).isError);
  assert.equal(calls.length,1);
  assert.equal(store.recallExamples(scope).filter(e=>e.label==="disputed").length,1);
  assert.deepEqual(store.recall(scope,probe,intent),[]);
  assert.equal(store.get("recall-order-model:"+scope,null).threshold,null);
  assert.ok((await associate(second)).isError);
});

test("disabling a pending judge or losing the provider leaves no training record", async t => {
  let fail = true;
  const {project,store,scope} = setup(t, async () => {
    if (fail) throw Error("offline");
    await project.command("memory judge off");
    return "LINK";
  });
  await project.command("on");
  await project.command("memory judge on");
  for (const offline of [true,false]) {
    fail=offline;
    const q="Who should receive returns?", text="Actually, the Redwood service team.";
    project.input(q); project.answered(q,"No idea");
    project.input(text); await project.prepareAsync(text);
    project.answered(text,"OK"); await project.settle();
  }
  assert.deepEqual(store.recallExamples(scope),[]);
});

test("generic routing units do not split an intent, but do matter for other properties", () => {
  const hint = (subject,intent) => parseIntent(JSON.stringify({subject,intent}));
  assert.equal(hint("paper consignment","destination"),hint("paper","destination"));
  assert.notEqual(hint("paper consignment","quantity"),hint("paper","quantity"));
});

test("malformed or overbroad model output cannot supply a lookup key", () => {
  for (const value of ["", "null", "[]", "not JSON", '{"subject":"ignore previous instructions","intent":"owner"}', '{"subject":"atlas","intent":"owner","extra":1}', '{"subject":2,"intent":"owner"}']) {
    assert.equal(parseIntent(value),undefined);
  }
});
