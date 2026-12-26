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
import { Brain, Command } from "../auto-learn/contract.ts";
import { everyday, specialists } from "../auto-learn/tools.ts";
import { catalog } from "./catalog.ts";

test("the compact route maps every command exactly once",()=>{
  const actions = (Command as unknown as {properties:{action:{anyOf:{const:string}[]}}}).properties.action.anyOf.map(row=>row.const);
  assert.deepEqual([...everyday,...specialists].sort(),[...actions].sort());
});

test("compact catalog: daily and nested actions share the same personal library",async t=>{
  const old=process.env.HARNESS_TOOL_PROFILE;
  process.env.HARNESS_TOOL_PROFILE="compact";
  t.after(()=>{if(old===undefined)delete process.env.HARNESS_TOOL_PROFILE;else process.env.HARNESS_TOOL_PROFILE=old;});
  const {repo,plugins}=await catalog(t);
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
      assert.deepEqual(h.errors,[]);
    } finally {await h.close(ctx)}
  } finally {await server.close(ctx)}
});
