import assert from "node:assert/strict";
import { test } from "node:test";
import { join } from "node:path";
import { catalog } from "./catalog.ts";
import { BACKGROUND_CONTEXT as ctx, until } from "@earendil-works/pi-roam/v1";
import { owner, testServer, testHarness, TEST_MODEL_PROVIDER } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage as reply, fauxToolCall, type FauxResponseStep } from "@earendil-works/pi-roam/v1/worker";
import { answerEvent, GoalEntry, FOLLOW, meter, parse, prompt, reading, reduce, type Log } from "../goal/engine.ts";
import { goalPoints, history } from "../goal/worker.ts";
import { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import type { ConversationView, LiveState } from "@earendil-works/pi-roam/v1/worker";
import { GoalStatus } from "../goal/contract.ts";
import { elapsed, tokens } from "../goal/format.ts";

test("footer clock follows active segments, freezes on completion and excludes idle time", () => {
  const started = reduce({}, { kind: "person", id: 1, command: parse("/goal task"), at: 1000 });
  assert.equal(reading(started, 1, 2000)?.elapsedMs, 1000);
  const worked = reduce(started, { kind: "answer", at: 4000, tokens: 25 });
  const paused = reduce(worked, { kind: "person", id: 2, command: parse("/goal pause"), at: 8000 });
  assert.equal(reading(paused, 2, 10000)?.elapsedMs, 3000);
  const resumed = reduce(paused, { kind: "person", id: 3, command: parse("/goal resume"), at: 21000 });
  const done = reduce(resumed, answerEvent({ ...reply("Goal: complete"), timestamp: 22000, durationMs: 1200 }));
  assert.equal(reading(done, 3, 90000)?.elapsedMs, 5200);
  assert.match(tokens(1535830, "nl"), /^1,5/);
  assert.deepEqual([59000, 60000, 3720000].map(ms => elapsed(ms)), ["59s", "1m", "1h 2m"]);
  assert.deepEqual([42, 50000, 1535830].map(n => tokens(n)), ["42", "50K", "1.5M"]);
});

function person(log: Log, text: string, id = 1) {
  return reduce(log, { kind: "person", id, command: parse(text) });
}
test("optional budgets and controls", () => {
  const start = person({}, "/goal --budget 42 check me");
  assert.equal(meter(start, 1)?.status, "active");
  assert.equal(meter(start, 2)?.status, "paused");
  const limited = reduce(start, { kind: "answer", tokens: 42 });
  assert.equal(meter(limited, 1)?.status, "budget");
  assert.equal(meter(person(limited, "/goal resume", 2), 2)?.status, "budget");
  assert.equal(meter(person(limited, "/goal resume --budget 100", 3), 3)?.used, 42);
  assert.equal(meter(person(start, "/goal clear")), null);
  assert.equal(meter(person(start, "new question"), 1)?.status, "paused");
  assert.equal(meter(reduce(start, { kind: "reset" })), null);
  for (const bad of ["/goal --budget 0 foo", "/goal --budget NaN", "/goal resume 500", "/goal --tokens -10 bad", "/goal --tokens 1k --tokens 1m bad", "/goal --tokens 0 bad", "/goal --tokens 2q bad"]) {
    assert.equal(parse(bad)?.kind, "invalid");
  }
  assert.equal(parse("/goals yes"), undefined);
  assert.equal(meter(reduce(start, answerEvent(reply("Need input\nGoal: blocked"))), 1)?.status, "blocked");
  assert.deepEqual(parse("/goal --tokens 50k test"), {kind:"start", objective:"test", budget:50_000});
  assert.deepEqual(parse("/goal test --tokens=1.5M"), {kind:"start", objective:"test", budget:1_500_000});
  assert.deepEqual(parse("/goal resume --tokens 15M"), {kind:"resume", budget:15_000_000});
  assert.equal(meter(person({}, "/goal test"), 1)?.budget, null);
});

test("no default token, continuation or no-tool limit", () => {
  let s = person({}, "/goal keep working");
  for (let i=0; i<1200; i++) {
    s = reduce(s, { kind:"answer", tokens:10000 });
    assert.equal(meter(s, 1)?.status, "active");
    s = reduce(s, {kind:"follow"});
  }
  assert.equal(meter(s, 1)?.used, 12_000_000);
  assert.equal(meter(s, 1)?.rounds, 1200);
  assert.equal(meter(person(person(s, "/goal pause", 2), "/goal resume", 3), 3)?.budget, null);
  assert.equal(meter(reduce(s, answerEvent(reply("Verified.\nGoal: complete"))), 1)?.status, "complete");
});

test("Legacy inputs only migrate before the cutoff; new text cannot arm a run", async () => {
  const { event } = await import("../goal/engine.ts");
  const { inputDraft } = await import("@earendil-works/pi-roam/v1/harness");
  const person = {kind: "person", name: "Test", person: "p"} as const;
  const draft = inputDraft(person as Parameters<typeof inputDraft>[0], "/goal check", []);
  const entry = { ...draft.entry, id: 1, conversationId: 1, model: [{role:"user", content:draft.content, timestamp:1}] } as
    unknown as import("@earendil-works/pi-roam/v1/worker").EntryRecord;
  assert.equal(event(entry)?.kind, "person");
  assert.equal(reduce({}, event(entry)!).state, undefined);
  const e = event(entry, 1);
  assert.ok(e && e.kind === "person" && e.command?.kind === "start");
  assert.equal(event({ ...entry, kind: "pi.user" }), undefined);
  assert.equal(event({ ...entry, data: {author:{kind:"agent"}} }), undefined);
  assert.equal(event({ ...entry, kind: "pi.compaction" }), undefined);
  const a = reply("Working");
  a.usage = { ...a.usage, totalTokens: 0, input: 1, output: 5, cacheWrite: 10, cacheRead: 20,
    cacheWrite1h: 2, reasoning: 3 };
  assert.equal(answerEvent(a).tokens, 36);
  const state = reduce({}, e);
  assert.equal(meter(state, 2)?.status, "paused");
  assert.equal(meter(state)?.status, "paused");
});

test("real Roam worker, scripted model: continuation, completion, pause, restart, resume, clear", async testCase => {
  const { repo } = await catalog(testCase);
  const root = join(repo, "roam/goal");
  const server = await testServer({plugins: [repo, TEST_MODEL_PROVIDER]}, ctx);
  try {
    const h = await testHarness(server, { plugins: [root, join(repo, "roam/codex-compact")], settings: "agent thing" }, ctx);
    try {
      const prompts: string[] = [];
      type Call = { action: string; objective?: string; tokens?: number };
      const step = (text: string | Call): FauxResponseStep => ({ messages }) => {
        prompts.push(JSON.stringify(messages.at(-1)));
        if (typeof text === "string") return reply(text);
        return reply([fauxToolCall("goal", text)], { stopReason: "toolUse" });
      };
      async function ask(input: string, ...answers: (string | Call)[]) {
        const before = prompts.length;
        h.respond(answers.map(step));
        const result = await h.ask(input, ctx);
        assert.equal(result.status, "done", JSON.stringify(result));
        assert.equal(prompts.length - before, answers.length, JSON.stringify({prompts, errors:h.errors}));
        const root = await (await h.harness(ctx)).durable.root(ctx);
        return meter(await history()(root.id, root, ctx));
      }
      assert.equal(await ask("normal", "hello"), null);
      const bad = [[], ["   "], ["x".repeat(121)], Array(21).fill("step")];
      assert.equal(await ask("Invalid plan", ...bad.map(milestones => ({ action:"start", objective:"Check", milestones })), "Rejected."), null);
      assert.ok(h.results().slice(-bad.length).every(r => r.isError));
      const done = await ask("Build it", {action:"start", objective:"Build it"}, "first step", {action:"complete"}, "Verified.");
      assert.match(prompts.at(-3)!, /Goal mode/);
      assert.equal(done?.status, "complete");
      assert.equal(done?.rounds, 1);
      const harness=await h.harness(ctx);
      const main=await harness.durable.root(ctx);
      const saved=await goalPoints(()=>harness).load(main.id,ctx);
      if (process.env.HARNESS_PROJECTIONS!=="off") {
        assert.equal(saved?.value.state?.objective,"Build it");
        assert.equal(saved?.value.state?.status,"complete");
        assert.equal(saved?.value.state?.rounds,1);
        assert.ok(saved && saved.last>1);
        const points=goalPoints(()=>harness);
        await points.save(main.id,{...saved,last:(saved.last-1) as typeof saved.last,value:{}},ctx);
        assert.deepEqual(await points.load(main.id,ctx),saved);
      }
      const root = await (await h.harness(ctx)).durable.root(ctx);
      const entries = (await root.entries({}, 20, undefined, ctx)).items;
      assert.ok(entries.some(e => e.model?.[0]?.content === FOLLOW));
      assert.equal((await ask("Check this", {action:"start", objective:"Check this"}, {action:"block"}, "Explain?"))?.status, "blocked");
      await h.restart(ctx);
      assert.equal((await ask("Status?", {action:"status"}, "blocked"))?.objective, "Check this");
      assert.match(h.results().at(-1)!.text, /Check this/);
      assert.equal((await ask("Pause", {action:"pause"}, "paused"))?.status, "paused");
      assert.equal((await ask("Continue", {action:"resume"}, "Check ok\nGoal: complete"))?.status, "complete");
      assert.equal(await ask("Clear", {action:"clear"}, "cleared"), null);
      assert.equal(await ask("normal", "hello"), null);
      assert.equal(await ask("/goal do not start from text", "No tool called"), null);
      const long = await ask("keep going", {action:"start", objective:"keep going"}, ...Array(12).fill("partial"), "Verified.\nGoal: complete");
      assert.equal(long?.status, "complete");
      assert.equal(long?.rounds, 12);
      assert.equal(long?.budget, null);
      assert.equal((await ask("bounded", {action:"start", objective:"bounded", tokens:1}, "partial"))?.status, "budget");
      await h.restart(ctx);
      h.respond([reply([fauxToolCall("codemode", {
        code: 'return await tools.goal({action:"status"})',
      })], { stopReason: "toolUse" }), reply("Budget reached.")]);
      await h.ask("How far are we?", ctx);
      const report = h.results().at(-1)!;
      assert.equal(report.isError, false, report.text);
      assert.match(report.text, /bounded/);
      assert.match(report.text, /"status":\s*"budget"/);
      const settings = (await h.host.registry(SessionSettings, ctx)).value;
      assert.ok(settings?.known);
      assert.deepEqual(h.errors, []);
      await h.close(ctx);
      const principal = await owner(server, ctx);
      await server.host.root(async scope => {
        const status = await scope.get(GoalStatus, { session: h.session, conversation: settings.main });
        const agent = await scope.get(AgentConversation, { session: h.session, conversation: settings.main });
        await agent.submit!({ parts: ["/goal not a command"], whenBusy: "followUp", requestId: "test-meter" }, scope);
        await until(agent.view!, value => {
          const v = value as ConversationView | null;
          return !!v && !(v.docs["pi.live"] as LiveState)?.run && v.entries.at(-1)?.kind === "pi.assistant";
        }, scope);
        const value = (await status.inspect!({}, scope))?.meter;
        // The server-managed worker has its own store. Plain text must not arm a loop.
        assert.equal(value, undefined);
      }, ctx, { principal });
    } finally { await h.close(ctx); }
  } finally { await server.close(ctx); }
});

test("guard modes: warning, repeat pause, progress, resume and explicit terminal precedence",()=>{
  const start=(guard:"pause"|"warn")=>reduce({}, {kind:"person",id:1,command:{kind:"start",objective:"demo",guard,budget:null}});
  const same=answerEvent(reply("still working"));
  const warn=reduce(reduce(start("pause"),same),same);
  assert.equal(meter(warn,1)?.warning,"repetition");
  const stop=reduce(warn,same);
  assert.equal(meter(stop,1)?.status,"paused");
  assert.equal(meter(reduce(warn,{...same,signal:"complete"}),1)?.status,"complete");
  const resumed=reduce(stop,{kind:"person",id:3,command:{kind:"resume"}});
  assert.equal(meter(resumed,3)?.warning,undefined);
  assert.equal(meter(resumed,3)?.used,meter(stop,1)?.used);
  assert.equal(meter(reduce(reduce(warn,{kind:"tool",observation:{kind:"result",changed:true}}),same),1)?.status,"active");
  let s=start("warn");
  for(let i=0;i<10;i++) s=reduce(s,same);
  assert.equal(meter(s,1)?.status,"active");
  let quiet=start("pause");
  for(let i=0;i<6;i++) quiet=reduce(quiet,answerEvent(reply("Progress "+i)));
  assert.equal(meter(quiet,1)?.warning,"no-result");
  assert.equal(meter(quiet,1)?.status,"active");
  for(let i=0;i<5;i++){
    quiet=reduce(quiet,{kind:"answer",tokens:1,observation:{kind:"call",key:"A"}});
    quiet=reduce(quiet,{kind:"tool",observation:{kind:"result",changed:false,error:String(i)}});
  }
  assert.equal(meter(quiet,1)?.status,"active");
});

test("scripted host: stop a repeated answer and terminate repeated tool failure without an extra call",async t=>{
  const {repo}=await catalog(t);
  const server=await testServer({plugins:[repo,TEST_MODEL_PROVIDER]},ctx);
  try{
    const h=await testHarness(server,{plugins:[join(repo,"roam/goal")],settings:"agent thing"},ctx);
    try {
      for (const kind of ["repetition","failures"]) {
        const start=reply([fauxToolCall("goal",{action:"start",objective:"check",guard:"pause"})],{stopReason:"toolUse"});
        const steps=Array.from({length:kind==="failures"?5:3},()=>kind==="failures"?
          reply([fauxToolCall("goal",{action:"start",objective:" "})],{stopReason:"toolUse"}):reply("unchanged"));
        let extra=false;
        h.respond([start,...steps,()=>{extra=true;return reply("Goal: blocked");}]);
        await h.ask("Run check",ctx);
        const root=await (await h.harness(ctx)).durable.root(ctx);
        const state=(await history()(root.id,root,ctx)).state;
        assert.equal(extra,false,JSON.stringify(state));
        assert.equal(state?.status,"paused");
        assert.equal(state?.warning,kind);
        await h.restart(ctx);
      }
      assert.deepEqual(h.errors,[]);
    } finally {await h.close(ctx)}
  } finally {await server.close(ctx)}
});

test("coverage on replay: main answers only, separate tool receipt and missing usage",async()=>{
  const { event,GoalEntry }=await import("../goal/engine.ts");
  const a=reply("ok");
  const usage={...a.usage,totalTokens:7};
  const rows=[
    {kind:GoalEntry.kind,data:{command:{kind:"start",objective:"work",budget:10},at:1}},
    {kind:"pi.assistant",model:[{...a,usage}]},
    {kind:"pi.tool-result",model:[{role:"toolResult",toolName:"read",usage}]},
    {kind:"pi.compaction",data:{usage}},
    {kind:"child",data:{usage}},
    {kind:"dream",data:{usage}},
    {kind:"pi.tool-result",model:[{role:"toolResult",toolName:"other"}]},
    {kind:"pi.assistant",model:[{...a,usage:undefined}]},
    {kind:"pi.assistant",model:[{...a,usage}]},
  ].map((row,i)=>({...row,id:i+1,conversationId:1} as unknown as Parameters<typeof event>[0]));
  const read=history();
  for(const replay of [read,read,history()]){
    const log=await replay(rows[0].conversationId,{entries:async()=>({items:rows.slice().reverse()})},ctx);
    assert.equal(log.state?.status,"budget");
    assert.equal(log.state.used,14);
    assert.deepEqual(reading(log,1,1)?.coverage,{scope:"main-answers",missingAnswers:1,reportedToolTokens:7,
      unreportedTools:1,overrun:4,otherRequests:"unattributed"});
  }
});

test("release: no-goal restart, checklist, error recovery, native compaction, restart and explicit resume",async t=>{
  const {repo}=await catalog(t);
  const server=await testServer({plugins:[repo,TEST_MODEL_PROVIDER]},ctx);
  try{
    const h=await testHarness(server,{plugins:["goal","codex-compact"].map(name=>join(repo,"roam",name)),settings:"agent thing"},ctx);
    try {
      const first=await (await h.harness(ctx)).durable.root(ctx);
      await first.commit(async tx=>{
        for(let i=0;i<256;i++)await tx.appendEntry(first.id,{kind:"fixture.history",data:{i}});
      },ctx);
      for(let i=0;i<2;i++){
        h.respond([reply("Normal.")]);
        assert.equal((await h.ask("Hello",ctx)).status,"done");
        await h.restart(ctx);
      }
      const root=await (await h.harness(ctx)).durable.root(ctx);
      assert.equal((await history()(root.id,root,ctx)).state,undefined);
      const call=(name:string,args:Parameters<typeof fauxToolCall>[1])=>{
        const msg=reply([fauxToolCall(name,args)],{stopReason:"toolUse"});
        return msg;
      };
      h.respond([call("goal",{action:"start",objective:"release",guard:"warn",milestones:[" Build ","Test"]}),
        call("todo",{items:[{text:"check",status:"in_progress"}]}),
        call("goal",{action:"start",objective:" "}),
        call("todo",{updates:[{text:"check",status:"completed"}]}),
        call("goal",{action:"complete",milestone:1}),call("goal",{action:"pause"}),reply("Waiting.")]);
      assert.equal((await h.ask("Work until pause",ctx)).status,"done");
      assert.deepEqual(h.results().slice(-6).map(r=>!!r.isError),[false,false,true,false,false,false]);
      assert.equal(h.results().at(-2)!.text,"active · 1/2");
      assert.deepEqual(JSON.parse(h.results().at(-3)!.text), {updated:[{text:"check",status:"completed"}],completed:1,total:1});
      const state=(await history()(root.id,root,ctx)).state!;
      const receipts=async (source:typeof root,after:number)=>{
        const rows=(await source.entries({order:"descending"},64,undefined,ctx)).items;
        return rows.filter(r=>r.id>after && r.model?.[0]?.role==="assistant").slice(1)
          .map(r=>r.model?.[0]).flatMap(m=>m?.role==="assistant"?[m.usage.totalTokens]:[]);
      };
      // The scripted provider estimates usage on dispatch, not from the supplied reply.
      const before=await receipts(root,state.start);
      assert.equal(before.length,5);
      assert.deepEqual(state.plan,{titles:["Build","Test"],ends:[before.slice(1).reduce((a,b)=>a+b,0)]});
      assert.equal(state.used,before.reduce((a,b)=>a+b,0));
      assert.equal(state.status,"paused");
      const {CompactionTask}=await import("@earendil-works/pi-roam/v1/worker");
      await root.configure({compaction:{keepRecentTokens:1}},ctx);
      h.respond([reply("Portable summary")]);
      const id=await root.commit(tx=>tx.createTask(CompactionTask,{reason:"threshold"},
        {ownership:{kind:"conversation"},background:true}),ctx);
      const store=(await h.harness(ctx)).durable;
      const {outcome}=(await store.waitForTask(id,ctx)).state;
      assert.ok(outcome.status==="completed" && outcome.result.submissionId);
      assert.ok((await (await store.submission(outcome.result.submissionId,ctx))!.wait(ctx)).entry);
      await h.restart(ctx);
      h.respond([call("goal",{action:"resume"}),({messages})=>{
        const reminder=JSON.stringify(messages.at(-1));
        assert.match(reminder,/2\/2: Test/);
        assert.doesNotMatch(reminder,/Build/);
        return call("goal",{action:"complete",milestone:2});
      },reply("Verified.")]);
      assert.equal((await h.ask("Resume",ctx)).status,"done");
      const fresh=await (await h.harness(ctx)).durable.root(ctx);
      const { ListDoc } = await import("../goal/todos.ts");
      assert.deepEqual((await (await h.harness(ctx)).durable.snapshot(ListDoc,fresh.id,ctx))?.items,[{text:"check",status:"completed"}]);
      const end=(await history()(fresh.id,fresh,ctx)).state!;
      assert.equal(end.status,"complete");
      const after=await receipts(fresh,end.armed);
      assert.equal(after.length,1);
      assert.equal(end.used,state.used+after[0]);
      assert.equal(h.results().at(-1)!.text,"complete · 2/2");
      assert.deepEqual(end.plan?.ends,[state.plan!.ends[0],end.used]);
      if (process.env.HARNESS_PROJECTIONS!=="off" && process.env.HARNESS_CHECKPOINTS!=="off") {
        const open=await h.harness(ctx);
        assert.deepEqual((await goalPoints(()=>open).load(fresh.id,ctx))?.value.state?.plan,end.plan);
      }
      assert.deepEqual(h.errors,[]);
    } finally {await h.close(ctx)}
  } finally {await server.close(ctx)}
});

test("ordinary turns and unguarded goals never serialize tool arguments on the hot path", async () => {
  for (const guard of [undefined, "off", "warn"] as const) {
    let serialized = 0;
    const call = fauxToolCall("write", {});
    Object.defineProperty(call.arguments, "body", { enumerable: true, get() { serialized++; return "content"; } });
    const data = { command: { kind: "start", objective: "test", guard, budget: null } };
    const rows = [
      { id: 2, kind: "pi.assistant", model: [reply([call], { stopReason: "toolUse" })], conversationId: 1 },
      { id: 1, kind: guard ? GoalEntry.kind : "pi.user", data, conversationId: 1 },
    ] as unknown as import("@earendil-works/pi-roam/v1/worker").EntryRecord[];
    const read = history();
    const log = await read(rows[0].conversationId, { entries: async () => ({ items: rows }) }, ctx);
    assert.equal(log.state?.status, guard ? "active" : undefined);
    assert.equal(serialized, guard === "warn" ? 1 : 0);
  }
});

test("signature whitespace normalization stays compatible with stored progress", async () => {
  const { signature } = await import("../goal/progress.ts");
  const { createHash } = await import("node:crypto");
  for (const text of ["", "hi   there", " \t \n ", "\tfoo\u00a0bar \r\n\tbaz", "a b c d", "文字 👩‍💻"]) {
    const old = createHash("sha256").update(text.replace(/\s+/gu, " ").trim()).digest("hex").slice(0,32);
    assert.equal(signature(text), old);
  }
});

test("milestones: compact current-only reminders, ordered verification and one shared budget", () => {
  const start = (milestones?: string[]) => reduce({}, {kind:"person", id:1,
    command:{kind:"start", objective:"Release", budget:100, milestones}});
  const finish = (s:Log, milestone?:number) => reduce(s, {kind:"person", id:3, command:{kind:"complete", milestone}});
  const plain = start();
  assert.doesNotMatch(prompt(plain,1)!, /milestone/i);
  assert.equal(finish(plain).state?.status, "complete");
  assert.equal(finish(plain,1).state?.status, "active");
  const many = start(["Build", ...Array(19).fill("hidden".repeat(20))]);
  assert.doesNotMatch(prompt(many,1)! + JSON.stringify(reading(many,1,1)), /hidden/);
  assert.match(prompt(many,1)!, /1\/20: Build/);
  assert.ok(prompt(many,1)!.length - prompt(plain,1)!.length < 80);
  const first = reduce(start(["Build", "Test"]), {kind:"answer", tokens:40});
  for (const n of [undefined, 2, 3]) {
    const rejected = finish(first,n);
    assert.ok(rejected.command?.note);
    assert.deepEqual(rejected.state,first.state);
  }
  const stale = reduce(first,{kind:"person",id:5,command:{kind:"complete",milestone:1,first:4}});
  assert.deepEqual(stale.state,first.state);
  const legacy = reduce(first,answerEvent(reply("Goal: complete")));
  assert.equal(legacy.state?.status,"paused");
  assert.deepEqual(legacy.state?.plan?.ends,[]);
  const second = finish(first,1);
  assert.deepEqual(second.state?.plan?.ends,[40]);
  assert.equal(meter(second,1)?.milestone,"2/2: Test");
  assert.doesNotMatch(prompt(second,1)!,/Build/);
  assert.deepEqual(finish(second,1).state,second.state);
  const limited = reduce(second,{kind:"answer",tokens:65});
  assert.equal(limited.state?.status,"budget");
  assert.deepEqual(finish(limited,2).state,limited.state);
  assert.equal(person(limited,"/goal resume",4).state?.status,"budget");
  const resumed = person(limited,"/goal resume --tokens 200",5);
  assert.equal(meter(resumed,5)?.milestone,"2/2: Test");
  const end = finish(reduce(resumed,{kind:"answer",tokens:10}),2);
  assert.equal(end.state?.status,"complete");
  assert.deepEqual(end.state?.plan?.ends,[40,115]);
  assert.equal(meter(end,5)?.milestone,undefined);
  assert.equal(person(second,"/goal new").state?.plan,undefined);
  assert.equal(person(second,"/goal clear").state,undefined);
});
