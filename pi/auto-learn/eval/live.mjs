// Paired, local inference. No provider keys, model download, or session data from the user's profile.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { streamSimple } from "@earendil-works/pi-ai/api/openai-completions";
import { createAgentSession, DefaultResourceLoader, SessionManager } from "@earendil-works/pi-coding-agent";
import autoLearn from "../src/index.ts";
import { hash } from "../src/patch.mjs";
import { Store } from "../src/store.mjs";

// Use the disposable agentDir for every arm even on a machine with a custom store.
delete process.env.AUTOLEARN_HOME;
delete process.env.AUTOLEARN_SKILLS_DIR;
const cases = JSON.parse(readFileSync(new URL("./live-cases.json", import.meta.url), "utf8"));
const port = Number(process.env.AUTOLEARN_EVAL_PORT ?? 8080);
assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
const baseUrl = "http://127.0.0.1:" + port + "/v1";
const response = await fetch(baseUrl + "/models", {signal:AbortSignal.timeout(10000), redirect:"error"});
if (!response.ok) throw Error("Local model server unavailable: " + response.status);
const models = (await response.json()).data;
assert.equal(models.length, 1, "Serve one local model per trial");
const model = {
  id:models[0].id, name:models[0].id, api:"openai-completions", provider:"openai", baseUrl,
  input:["text"], reasoning:false, contextWindow:8192, maxTokens:256,
  cost:{input:0,output:0,cacheRead:0,cacheWrite:0},
  compat:{supportsDeveloperRole:false,supportsStore:false,maxTokensField:"max_tokens"},
};

async function runArm(data, learning) {
  const dir = mkdtempSync(join(tmpdir(),"auto-learn-live-"));
  const cwd = join(dir,"project"), agentDir = join(dir,"agent"), state = join(agentDir,"autolearn");
  mkdirSync(cwd);
  mkdirSync(agentDir);
  writeFileSync(join(agentDir,"auth.json"),JSON.stringify({openai:{type:"api_key",key:"local-eval"}}));
  const scope = "repo:"+hash(cwd);
  const store = new Store(state,join(state,"managed-skills"));
  const summary = {language:data.language, learning, corrections:[], controls:[], probes:[]};
  const snapshot = () => JSON.stringify(store.recallExamples(scope));
  async function freshSession(run) {
    const loader = new DefaultResourceLoader({
      cwd, agentDir, noSkills:true, noContextFiles:true, noPromptTemplates:true, noThemes:true,
      disabledBuiltinExtensions:["mcp"], extensionFactories:[{name:"auto-learn",factory:pi=>autoLearn(pi,agentDir)}],
      appendSystemPrompt:["For a destination question answer with only its routing code, or ? if unknown. Keep other replies brief."],
    });
    await loader.reload();
    const {session} = await createAgentSession({
      cwd, agentDir, model, tools:["learn_from_feedback","recall_facts"],
      resourceLoader:loader, sessionManager:SessionManager.inMemory(cwd),
    });
    try {
      await session.bindExtensions({});
      let requests = 0, expectFeedback = false, previousComplete = false;
      session.agent.streamFunction = (selected,context,options) => {
        if(++requests > 8) throw Error("Exceeded eight model requests within one user turn");
        return streamSimple(selected, context, {
          ...options,apiKey:"local-eval",temperature:0,maxTokens:256,
          onPayload(payload) {
            assert.ok(payload.tools?.some(tool=>tool.function.name==="learn_from_feedback"),"Missing feedback tool on the wire");
            const instructions = payload.messages.filter(message=>message.role==="system");
            assert.equal(JSON.stringify(instructions).includes("<auto-learn-feedback>"),expectFeedback,
              "The provider received the wrong feedback condition");
          },
        });
      };
      async function prompt(text, followUp=false) {
        requests = 0;
        expectFeedback = learning && followUp && previousComplete;
        const start = session.agent.state.messages.length;
        await session.prompt(text);
        const messages = session.agent.state.messages.slice(start);
        const replies = messages.filter(message=>message.role==="assistant");
        const last = replies.at(-1);
        assert.ok(["stop","length"].includes(last?.stopReason),last?.errorMessage ?? "Model request failed");
        previousComplete = last.stopReason==="stop";
        const actions = replies.flatMap(m=>m.content.filter(b=>b.type==="toolCall"&&b.name==="learn_from_feedback").map(b=>b.arguments.action));
        return {complete:previousComplete,answer:last.content.filter(b=>b.type==="text").map(b=>b.text).join("").trim(),actions};
      }
      await run(prompt);
    } finally {session.dispose();}
  }
  try {
    store.set("mode:"+scope,"propose");
    store.set("observe:"+scope,learning);
    const [target] = data.facts.map(content=>store.addFact({scope,content,source:"review:study"}));
    for (const question of [...data.questions,...data.probes]) {
      assert.equal(store.recall(scope,question).some(row=>row.content===data.facts[0]),false,
        "An untrained question already retrieves the target through text search");
    }
    for (const [i, question] of data.questions.entries()) {
      await freshSession(async prompt => {
        const first = await prompt(question);
        const before = store.recallExamples(scope).filter(row=>row.label===target).length;
        const feedback = await prompt(data.correction,true);
        const after = store.recallExamples(scope).filter(row=>row.label===target).length;
        summary.corrections.push({initialAnswer:first.answer,actions:feedback.actions,learned:after>before});
        const previous = snapshot();
        const control = await prompt(data.controls[i],true);
        summary.controls.push({actions:control.actions,changed:snapshot()!==previous});
      });
      console.error(data.language,learning?"on":"off","exchange",i+1);
    }
    for (const question of data.probes) {
      await freshSession(async prompt => {
        const {answer,complete} = await prompt(question);
        summary.probes.push({answer,complete,needsCorrection:!complete || answer!==data.expected});
      });
    }
    summary.calibration = store.get("recall-order-model:"+scope,null);
    return summary;
  } finally {store.close();rmSync(dir,{recursive:true,force:true});}
}

const language = process.argv[2];
if(language && !cases.some(data=>data.language===language))throw Error("Unknown study language");
const arms = [];
for (const [i,data] of cases.entries()) {
  if(language && data.language!==language)continue;
  for (const learning of i%2?[true,false]:[false,true]) {
    const arm = await runArm(data,learning);
    arms.push(arm);
    console.error(JSON.stringify(arm));
  }
}
console.log(JSON.stringify({model:model.id,temperature:0,arms},null,2));
