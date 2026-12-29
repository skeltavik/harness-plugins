import assert from "node:assert/strict";
import { test } from "node:test";
import { profile } from "../shared/profile.ts";
test("tool profiles require explicit opt-in and active Code Mode",()=>{
  assert.equal(profile(false,"compact"),"compatible");
  assert.equal(profile(true,"compact"),"compact");
  assert.equal(profile(true,"typo"),"compatible");
});

import { BACKGROUND_CONTEXT as ctx, withTicks } from "@earendil-works/pi-roam/v1";
import { testServer, testHarness, TEST_MODEL_PROVIDER, builtInPlugin, owner } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { HeldThings } from "@earendil-works/pi-roam/v1/worker/harness";
import { CodemodeKind } from "@earendil-works/pi-roam/v1/harness";
import { Brain, Command } from "../auto-learn/contract.ts";
import { everyday, specialists } from "../auto-learn/tools.ts";
import { catalog } from "./catalog.ts";

test("the compact route maps every command exactly once",()=>{
  for(const name of ["enable","english_on","english_off","sweep","deep_sweep","dream_on","thoughts_on","defense_set"])
    assert.ok(everyday.some(a=>a===name),name);
  const actions = (Command as unknown as {properties:{action:{anyOf:{const:string}[]}}}).properties.action.anyOf.map(row=>row.const);
  assert.deepEqual([...everyday,...specialists].sort(),[...actions].sort());
});

test("compact catalog: daily and nested actions share the same personal library",async t=>{
  const old=process.env.HARNESS_TOOL_PROFILE;
  process.env.HARNESS_TOOL_PROFILE="compact";
  t.after(()=>{if(old===undefined)delete process.env.HARNESS_TOOL_PROFILE;else process.env.HARNESS_TOOL_PROFILE=old;});
  const {repo,plugins}=await catalog(t, true);
  const server=await testServer({plugins:[repo,TEST_MODEL_PROVIDER]},ctx);
  try{
    const h=await testHarness(server,{plugins:[...plugins,builtInPlugin("mentions")],settings:"agent thing"},ctx);
    try {
      const principal=await owner(server,ctx);
      await server.host.root(async scope=>{
        const me=withTicks(await scope.get(Brain,{}),"review")!;
        assert(await me.change({action:"enable",revision:0},scope));
      },ctx,{principal});
      h.respond([
        reply([fauxToolCall("auto_learn",{action:"add",text:"Orion uses Bun."})],{stopReason:"toolUse"}),
        reply([fauxToolCall("codemode",{code:"return await tools.skeltavik__memory__list({})"})],{stopReason:"toolUse"}),
        reply("ok")]);
      await h.ask("Review Orion.",ctx);
      assert.match(h.sections().get("codemode")??"",/skeltavik__memory/);
      assert.match(h.results().at(-1)?.text??"",/Orion uses Bun/);
      for(const tool of ["auto_learn","skeltavik__memory__list"]){
        h.respond([reply([fauxToolCall("async_workload",{action:"tool",tool,args:{}})],{stopReason:"toolUse"}),reply("Denied.")]);
        await h.ask("Check availability",ctx);
        assert.equal(h.results().at(-1)?.isError,true);
        assert.match(h.results().at(-1)!.text,/direct tool/);
      }
      const root=await (await h.harness(ctx)).durable.root(ctx);
      const guide = async () => (await root.agent(ctx)).tools.find(t=>t.name==="render_ui")!.description;
      assert.doesNotMatch(await guide(), /bram__intelligent_ui__panel__read/);
      const held=(await h.host.registry(HeldThings,ctx)).value!;
      const item=held.things.get(CodemodeKind.name)!.at(-1)!;
      await server.host.root(async scope=>{
        const edit=withTicks(await scope.get(CodemodeKind.contract,{thing:item.thing,workspace:item.workspace}),"edit")!;
        assert.equal(await edit.switchCodemode({on:false},scope),false);
      },ctx,{principal});
      for(let i=0;i<100;i++){
        if(!(await root.agent(ctx)).tools.some(t=>t.name==="codemode") && (await guide()).includes("bram__intelligent_ui__panel__read"))break;
        await new Promise(resolve=>setTimeout(resolve,10));
      }
      h.respond([reply([fauxToolCall("auto_learn",{action:"list"})],{stopReason:"toolUse"}),reply("ok")]);
      await h.ask("Review again.",ctx);
      assert.doesNotMatch(h.sections().get("codemode")??"",/skeltavik__memory/);
      assert.match(h.results().at(-1)?.text??"",/Orion uses Bun/);
      assert.equal((await root.agent(ctx)).tools.filter(t=>t.name==="auto_learn").length,1);
      assert.match(await guide(), /bram__intelligent_ui__panel__read/);
      assert.deepEqual(h.errors,[]);
    } finally {await h.close(ctx)}
  } finally {await server.close(ctx)}
});
