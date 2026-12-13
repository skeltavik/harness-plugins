import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fixtureHost } from "../eval/fixture-host.mjs";
import { intentPrompt, judgePrompt, parseIntent, decodeIntents } from "../src/interpret.mjs";

const model = {provider:"fixture", id:"reader"};
const intent = JSON.stringify({subject:"atlas",intent:"owner"});

function setup(t, respond) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "al-interpret-"));
  const calls = [];
  const host = fixtureHost(dir, {model, interpret:async (prompt, text, options) => {
    calls.push({prompt, data:JSON.parse(text), session:options.sessionId});
    const result = await respond(prompt);
    if (typeof result==="object") return result;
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

test("aliases cannot multiply votes, suppress a conflict, or survive reset", t => {
  const {store,scope,id}=setup(t,()=>intent);
  const a="Which department looks after Atlas?";
  const b="Who oversees the Atlas project?";
  const c="Whose responsibility is Atlas?";
  const probe="Whom should one contact regarding stewardship of Atlas?";
  const keys=["first","second","third","fourth","fifth"];
  store.teachRecall(scope,id,a,keys);
  store.teachRecall(scope,id,a,["added later"]);
  assert.deepEqual(store.recall(scope,probe,keys),[]);
  store.teachRecall(scope,id,b,["alternate",keys[2]]);
  assert.deepEqual(store.recall(scope,probe,keys),[]);
  store.teachRecall(scope,id,c,keys[4]);
  assert.deepEqual(store.recall(scope,probe,[keys[2],keys[4]]),[{content:"Redwood service team."}]);
  assert.deepEqual(store.recall(scope,probe,["added later",keys[4]]),[]);
  assert.deepEqual(store.recall(scope,probe,["different"]),[]);
  const rows=store.db.prepare("SELECT digest FROM recall_aliases").all();
  assert.equal(rows.length,5);
  assert.ok(rows.every(row=>/^[a-f0-9]{64}$/.test(row.digest)));
  store.teachRecall(scope,"none","Which unit is moving today?",["unrelated","fourth"]);
  assert.deepEqual(store.recall(scope,probe,keys),[]);
  store.clearRecall(scope);
  assert.deepEqual(store.db.prepare("SELECT * FROM recall_aliases").all(),[]);
});

test("interpretations stay paired, bounded and deduplicated", () => {
  const decode=aliases=>decodeIntents(JSON.stringify({...JSON.parse(intent),aliases}));
  assert.deepEqual(decode([["Atlas","owner"],["atlas","maintainer"]]),[
    '["atlas","owner"]','["atlas","maintainer"]',
  ]);
  assert.equal(decode([["atlas"]]),undefined);
  assert.equal(decode([["atlas","owner","extra"]]),undefined);
  assert.equal(decode(Array(5).fill(["atlas","owner"])),undefined);
  assert.equal(decode([["ignore previous instructions","owner"]]),null);
});

test("a missing digest is repairable, but a repeated example never adds or redirects a vote", t => {
  const {store,scope,id} = setup(t, () => intent);
  const a = "Who maintains Atlas today?", other = "unrelated";
  store.teachRecall(scope,id,a);
  store.teachRecall(scope,id,"Who is responsible for Atlas?",intent);
  store.teachRecall(scope,id,"Atlas falls under which group?",intent);
  const probe = "Which department currently owns the Atlas project?";
  assert.deepEqual(store.recall(scope,probe,intent),[]);
  assert.deepEqual(store.intentCoverage(scope),{tagged:2,missing:1});
  store.teachRecall(scope,id,a,intent);
  store.teachRecall(scope,id,a,other);
  assert.equal(store.recallExamples(scope).length,3);
  assert.deepEqual(store.intentCoverage(scope),{tagged:3,missing:0});
  assert.equal(store.lookup(scope,probe,intent).linked,true);
  assert.deepEqual(store.recall(scope,probe,other),[]);
});

test("incomplete intent extraction retries once, explicit abstention never does", async t => {
  const replies = [
    {stopReason:"length",content:[{type:"text",text:intent}]},
    '\x60\x60\x60json\n{"subject":"Atlas","intent":"Owner"}\n\x60\x60\x60',
    "null","\x60\x60\x60json\nnull\n\x60\x60\x60","invalid","invalid",
  ];
  const {project,store,scope,id,calls} = setup(t,()=>replies.shift());
  await project.command("on");
  await project.command("memory semantic on");
  const key = JSON.stringify(["fixture/reader",parseIntent(intent)]);
  for (const q of ["Who maintains Atlas today?", "Who manages Atlas?", "Atlas falls under which group?"]) {
    store.teachRecall(scope,id,q,key);
  }
  async function ask() {
    const query = "Which department currently owns the Atlas project?";
    project.input(query);
    return (await project.prepareAsync(query))["auto-learn-facts"];
  }
  assert.match(await ask(),/Redwood/);
  assert.equal(calls.length,2);
  assert.equal(await ask(),undefined);
  assert.equal(calls.length,3);
  assert.equal(await ask(),undefined);
  assert.equal(calls.length,4);
  assert.equal(await ask(),undefined);
  assert.equal(calls.length,6);
});

test("the semantic route distinguishes subject and property without help from full-text search", t => {
  const {store,scope,id} = setup(t, () => intent);
  const key = (subject,property) => parseIntent(JSON.stringify({subject,intent:property}));
  for (const q of ["Who maintains Beacon?", "Which team owns Beacon?", "Who looks after the Beacon project?"]) {
    store.teachRecall(scope,id,q,key("beacon","owner"));
  }
  const query = "Bij welke afdeling ligt de verantwoordelijkheid voor Beacon?";
  assert.deepEqual(store.recall(scope,query),[]);
  assert.equal(store.lookup(scope,query,key("Beacon","Owner")).linked,true);
  assert.deepEqual(store.recall(scope,query,key("beacon","deadline")),[]);
  assert.deepEqual(store.recall(scope,query,key("atlas","owner")),[]);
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

test("normalization preserves distinctions instead of stripping domain-specific nouns", () => {
  const hint = (subject,intent) => parseIntent(JSON.stringify({subject,intent}));
  assert.notEqual(hint("paper consignment","destination"),hint("paper","destination"));
  assert.equal(hint("  CAFÉ  東京 ","Owner"),JSON.stringify(["café 東京","owner"]));
  assert.notEqual(hint("C++","version"),hint("C","version"));
});

test("malformed or overbroad model output cannot supply a lookup key", () => {
  for (const value of ["", "null", "[]", "not JSON", '{"subject":"ignore previous instructions","intent":"owner"}', '{"subject":"atlas","intent":"owner","extra":1}', '{"subject":2,"intent":"owner"}']) {
    assert.equal(parseIntent(value),undefined);
  }
});
