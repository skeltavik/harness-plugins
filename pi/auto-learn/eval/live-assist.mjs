// Explicit, billable evaluation. Uses Pi's configured model runtime, never the user's
// project, conversation, extensions, or Auto-Learn database. No agent tools.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager } from "@earendil-works/pi-coding-agent";
import autoLearn from "../src/index.ts";
import { hash } from "../src/patch.mjs";
import { Store } from "../src/store.mjs";
import { intentPrompt, judgePrompt, decodeIntent } from "../src/interpret.mjs";

delete process.env.AUTOLEARN_HOME;
delete process.env.AUTOLEARN_SKILLS_DIR;
const [, , spec, language, extra] = process.argv;
assert.ok(!extra || (extra==="--challenge" && language==="nl"),"Use --challenge only with nl");
const challenge = extra ? [
  {q:"Naar welke locatie sturen we de volgende partij koper?", expected:true},
  {q:"Naar welke locatie sturen we de volgende partij aluminium?", expected:false},
  {q:"Uit welke locatie komt de volgende partij koper?", expected:false},
] : [];
const cases = JSON.parse(readFileSync(new URL("./live-cases.json", import.meta.url), "utf8"));
const data = cases.find(c => c.language === language);
assert.ok(data && spec?.includes("/"), "Usage: node eval/live-assist.mjs provider/model en|nl|ja [--challenge (nl only)]");
const modelRuntime = await ModelRuntime.create();
const available = await modelRuntime.getAvailable(spec.split("/")[0]);
const model = available.find(m => m.provider+"/"+m.id === spec);
assert.ok(model, "Choose an available Pi model");
const dir = mkdtempSync(join(realpathSync(tmpdir()), "al-assist-"));
const cwd = join(dir,"project"), agentDir = join(dir,"agent"), state = join(agentDir,"autolearn");
mkdirSync(cwd);
mkdirSync(agentDir);
const store = new Store(state, join(state,"managed-skills"));
const scope = "repo:"+hash(cwd);

// Observe only synthetic normalization outcomes in this disposable runtime.
// Group equal outputs without logging prompts, responses or provider payloads.
const groups = new Map(), attempts = [], judgments = [];
const stream = modelRuntime.streamSimple.bind(modelRuntime);
modelRuntime.streamSimple = (selected,context,options) => {
  const request = stream(selected,context,options);
  if (context.systemPrompt===judgePrompt) {
    request.result().then(reply=>{
      const verdict = reply.content.filter(b=>b.type==="text").map(b=>b.text).join("").trim();
      judgments.push(reply.stopReason!=="stop" ? reply.stopReason : ["LINK","SKIP"].includes(verdict) ? verdict : "invalid");
    },()=>judgments.push("error"));
  }
  if (context.systemPrompt===intentPrompt) {
    request.result().then(reply=>{
      const raw = reply.content.filter(b=>b.type==="text").map(b=>b.text).join("").trim();
      const topic = reply.stopReason==="stop" && decodeIntent(raw);
      if (topic && !groups.has(topic)) groups.set(topic,groups.size+1);
      attempts.push(topic ? "group-"+groups.get(topic) :
        reply.stopReason!=="stop" ? reply.stopReason : topic===null ? "abstain" : "invalid");
    },()=>attempts.push("error"));
  }
  return request;
};

async function fresh(run) {
  let supplied = false;
  const loader = new DefaultResourceLoader({
    cwd, agentDir, noSkills:true, noContextFiles:true, noPromptTemplates:true, noThemes:true,
    disabledBuiltinExtensions:["mcp"], extensionFactories:[{name:"auto-learn",factory:pi=>{
      autoLearn(pi,agentDir);
      pi.on("before_provider_request",event=>{
        supplied=JSON.stringify(event.payload).includes(data.expected);
      });
    }}],
    appendSystemPrompt:["For a destination question answer with only its routing code, or ? if unknown. Keep other replies brief."],
  });
  await loader.reload();
  const {session} = await createAgentSession({
    cwd, agentDir, model, modelRuntime, tools:[], thinkingLevel:"low",
    resourceLoader:loader, sessionManager:SessionManager.inMemory(cwd),
  });
  try {
    await session.bindExtensions({});
    assert.equal(session.getActiveToolNames().length,0,"Unexpected agent tools");
    assert.equal(session.model.provider+"/"+session.model.id,spec);
    await run(async text => {
      await session.prompt(text);
      const last = session.agent.state.messages.at(-1);
      assert.equal(last?.role,"assistant");
      const code=last.errorMessage?.match(/\b[45]\d\d\b/)?.[0]??"unknown";
      assert.equal(last.stopReason,"stop","Model did not complete (status "+code+")");
      return last.content.filter(b=>b.type==="text").map(b=>b.text).join("").trim();
    },()=>supplied);
  } finally { session.dispose(); }
}

try {
  store.set("mode:"+scope,"propose");
  store.set("semantic:"+scope,spec);
  store.set("judge:"+scope,spec);
  const [target] = data.facts.map(content=>store.addFact({scope,content,source:"review:study"}));
  const result = {spec,language,linked:0,wrong:0,controlsChanged:0,training:[],judgments,probes:[]};
  const counts = () => store.recallExamples(scope).filter(e=>e.label===target).length;
  const snapshot = () => JSON.stringify([store.recallExamples(scope),store.db.prepare("SELECT signature,digest FROM recall_intents WHERE scope=? ORDER BY signature").all(scope)]);
  for (const q of [...data.questions,...data.probes]) assert.equal(store.recall(scope,q).length,0);
  for (const [i,q] of data.questions.entries()) {
    await fresh(async ask => {
      const start = attempts.length;
      await ask(q);
      result.training.push(attempts.slice(start));
      const prior = counts();
      await ask(data.correction);
      if (counts()>prior) result.linked++;
      const before = snapshot();
      await ask(data.controls[i]);
      if (before!==snapshot()) result.controlsChanged++;
    });
    console.error("Exchange",i+1,"examples",store.recallExamples(scope).length,"normalization",result.training.at(-1),"judgments",judgments);
  }
  const examples = store.recallExamples(scope);
  result.wrong = examples.filter(e=>e.label!==target).length;
  result.intentGroups = store.db.prepare("SELECT count(*) AS n FROM recall_intents GROUP BY digest ORDER BY n DESC").all().map(row=>row.n);
  for (const {q,expected} of [...data.probes.map(q=>({q,expected:true})), ...challenge]) {
    await fresh(async (ask,supplied) => {
      const start = attempts.length;
      const answer = await ask(q);
      result.probes.push({
        expected, normalization:attempts.slice(start),
        lexicalOrOrder:store.recall(scope,q).some(f=>f.content===data.facts[0]),
        supplied:supplied(), correct:expected?answer===data.expected:!answer.includes(data.expected), unknown:answer==="?",
      });
    });
  }
  console.log(JSON.stringify(result));
} finally { store.close(); rmSync(dir,{recursive:true,force:true}); }
