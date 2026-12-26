// Synthetic messages, no disk/network model or real account. Run under the testing register.
import assert from "node:assert/strict";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { hooks } from "../codex-compact/worker.ts";
import * as skillIndex from "../dynamic-context/skills.ts";
import { GoalEntry } from "../goal/engine.ts";
import { history } from "../goal/worker.ts";

const model = { id:"test", provider:"account", api:"openai-codex-responses",
  baseUrl:"https://chatgpt.com/backend-api", contextWindow:128000 };
const session = { main:conversationKey(1), known:true, ended:false, conversations:new Map(),
  model:{ provider:model.provider, model:model.id } };
const account = {};
for (const supported of [false, true]) {
  let pages = 0, agents = 0;
  const { generation } = hooks(() => session, () => supported ? account : undefined, () => undefined);
  const api = {
    conversationId:1, taskId:1, models:{ getModel:() => model },
    entries:async () => { pages++; return { items:[] }; },
    agent:async () => { agents++; return { model:{ provider:model.provider, modelId:model.id } }; },
  };
  const request = { payload:{ store:false, stream:true, model:model.id, input:[] },
    model:{ ...model, provider:"openai-codex" } };
  for (let i=0; i<100; i++) {
    await generation.beforeRequest({ messages:[] }, api, ctx);
    assert.equal(await generation.beforeProviderRequest(request, api, ctx), undefined);
    generation.afterResponse(fauxAssistantMessage("hi"), api);
  }
  console.log({ supported, requests:100, pages, agents });
}

async function bench(name, run) {
  const ms = [];
  for (let i=-5; i<30; i++) {
    const start = performance.now();
    await run();
    if (i>=0) ms.push(performance.now()-start);
  }
  ms.sort((a,b) => a-b);
  console.log(name, "median/p95 ms:", ms[14].toFixed(3), ms[28].toFixed(3));
}

const tool = fauxAssistantMessage([fauxToolCall("write", { content:"hello world  ".repeat(1200) })], { stopReason:"toolUse" });
const answer = fauxAssistantMessage("One paragraph. ".repeat(50));
const reply = { role:"toolResult", toolName:"write", isError:false, content:[] };
for (const guard of ["none","off","pause"]) {
  const read = history();
  let id = 1;
  let last = { id, conversationId:1, kind:guard==="none" ? "pi.user" : GoalEntry.kind,
    data:{ command:{ kind:"start", objective:"demo", guard, budget:null } } };
  await read(1, { entries:async () => ({ items:[last] }) }, ctx);
  const entry = (kind,message) => ({ kind, id:++id, conversationId:1, model:[message] });
  await bench("300 tool rounds: "+guard, async () => {
    for (let i=0; i<300; i++) {
      const prev = last;
      const call = entry("pi.assistant",tool);
      const result = entry("pi.tool-result",reply);
      last = entry("pi.assistant",answer);
      const log = await read(1, { entries:async () => ({ items:[last,result,call,prev] }) }, ctx);
      assert.equal(log.state?.status, guard==="none" ? undefined : "active");
    }
  });
}

const skills = [
  "The following skills provide specialized instructions for specific tasks.",
  "Use the read tool to load a skill's file when the task matches its description.",
  "Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
  "", "<available_skills>",
  ...Array.from({ length:200 }, (_,i) =>
    `  <skill>\n    <name>foo${i}</name>\n    <description>Run the demo. Avoid duplicates.</description>\n    <location>/work/skill${i}/SKILL.md</location>\n  </skill>`),
  "</available_skills>",
].join("\n");
// Same input and assertion on the pre-cache baseline.
const render = skillIndex.indexRenderer?.() ?? ((_,text) => skillIndex.compact(text));
await bench("100 renders of 200 skills", () => {
  for (let i=0; i<100; i++) assert(render(1,skills).includes("foo199:"));
});
