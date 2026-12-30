import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { Evaluation } from "../lore/evaluation.ts";
import { history } from "../goal/worker.ts";
import { controls } from "../codex-compact/settings.ts";
import { catalog } from "../test/catalog.ts";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import { testHarness, TEST_MODEL_PROVIDER, testServer, builtInPlugin } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";

const full = process.argv.includes("--full");
const report = { commit: execFileSync("git", ["rev-parse","HEAD"], {encoding:"utf8"}).trim(),
  platform: process.platform, arch: process.arch, node: process.version,
  bun: execFileSync("bun", ["--version"], {encoding:"utf8"}).trim(),
  sdk: (await import("../node_modules/@earendil-works/pi-roam/package.json", {with:{type:"json"}})).default.version,
  samples: full ? 30 : 1, histories: [], catalogs: [] };

for (const project of [history,controls]) for (const size of [0,32,33,1000,10000,...(full?[100000]:[])]) {
  const cases = new Map();
  for (let pass = full ? -5 : 0; pass < report.samples; pass++) {
    let calls=0, items=0, total=size;
    const api={entries:async ({minEntryId=1,maxEntryId=total},n,i=Math.min(total,maxEntryId))=>{
      calls++;
      const rows=Array.from({length:Math.min(n,i-minEntryId+1)},(_,k)=>({id:i-k,kind:"pi.tool",conversationId:1}));
      items+=rows.length;
      return {items:rows,next:i-n>=minEntryId?i-n:undefined};
    }};
    let saved, writes=0;
    const points={load:async()=>saved,save:async(_,next)=>{saved=next;writes++;}};
    const fresh=()=>project===controls ? controls(undefined,points) : history(undefined,undefined,points);
    let read = fresh();
    for (const mode of ["cold","warm","delta","restart"]) {
      if (mode==="delta") total+=33;
      if (mode==="restart") read=fresh();
      calls=items=writes=0;
      const start=performance.now();
      const value=await read(1,api,ctx);
      const ms=performance.now()-start;
      assert.deepEqual(value, project===controls?{enabled:true}:{});
      if (pass<0) continue;
      if (!cases.has(mode)) cases.set(mode,{name:project.name,size,mode,calls,items,writes,times:[]});
      const c=cases.get(mode);
      assert.equal(c.calls,calls);
      assert.equal(c.writes,writes);
      if (mode==="restart") assert(calls<=3);
      assert.equal(c.items,items);
      c.times.push(ms);
    }
  }
  for(const {times,...c} of cases.values()){
    times.sort((a,b)=>a-b);
    report.histories.push({...c,...(full?{medianMs:times[14],p95Ms:times[28]}:{})});
  }
}

let finish;
const {repo,plugins:paths}=await catalog({after:f=>{finish=f}});
const t=await testServer({plugins:[repo,TEST_MODEL_PROVIDER]},ctx);
try {
  for (const profile of ["minimal","no-memory","catalog"]) {
    const selected=paths.filter(p=>profile==="minimal"?p.endsWith("/goal"):profile==="catalog"||!p.endsWith("/lore"));
    const plugins=[...selected,...["environments","prompt","tools","mentions"].map(builtInPlugin)];
    const h=await testHarness(t,{plugins,settings:"agent thing"},ctx);
    try {
      for (const rounds of [0,1,3]) {
        h.respond([...Array.from({length:rounds},()=>fauxAssistantMessage([fauxToolCall("todo",{})],{stopReason:"toolUse"})),fauxAssistantMessage("Ready."),fauxAssistantMessage("one_off")]);
        assert.equal((await h.ask("Hello",ctx)).status,"done");
        const {durable}=await h.harness(ctx);
        await durable.waitForIdle(ctx);
        const review=(await durable.snapshot(Evaluation,ctx))?.pending;
        if(review) await durable.waitForTask(review.task,ctx);
        assert(!h.results().some(r=>r.isError));
        const root=await (await h.harness(ctx)).durable.root(ctx);
        const ag=await root.agent(ctx);
        const tools=Object.fromEntries(ag.tools.map(({name,description,parameters})=>[name,Buffer.byteLength(JSON.stringify({name,description,parameters}))]));
        const direct=Object.entries(tools).reduce((sum,[name,n])=>sum+(["codemode","read","write","edit","bash"].includes(name)?0:n),0);
        const sections=Object.fromEntries([...h.sections()].map(([key,text])=>[key,Buffer.byteLength(text)]));
        report.catalogs.push({profile,rounds,direct,tools,sections});
        if (profile==="catalog" && rounds===0 && process.argv.includes("--token-sample")) {
          // Only the synthetic host's plugin tools and Code Mode index. Never dump a live prompt.
          report.sample = Object.fromEntries(ag.tools
            .filter(t=>!["codemode","read","write","edit","bash"].includes(t.name))
            .map(({name,description,parameters})=>[name,JSON.stringify({name,description,parameters})]));
          report.sample.index = h.sections().get("codemode");
        }
      }
    } finally {await h.close(ctx)}
  }
} finally {await t.close(ctx);await finish()}
if (full) report.peakRssKiB = process.resourceUsage().maxRSS;
console.log(JSON.stringify(report,null,2));
