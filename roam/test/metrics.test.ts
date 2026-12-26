import assert from "node:assert/strict";
import { test } from "node:test";
import { collector, span, type Sink } from "../shared/metrics.ts";

test("worker samples are bounded, detached and do not forward extra fields", () => {
  const {sink,read}=collector(2);
  assert.ok(sink);
  const data={operation:"goal.history",outcome:"ok",count:2,ms:4,message:"PRIVATE FIXTURE"} as const;
  sink(data); sink(data);
  let t=1;
  const stop=span(sink,"model.next",()=>t);
  t=11;
  stop("empty",0); stop("failed");
  assert.equal(read().dropped,1);
  assert(!JSON.stringify(read()).includes("PRIVATE"));
  const copy=read();
  copy.rows[0].count=55;
  assert.equal(read().rows[0].count,2);
  assert.deepEqual(read().rows[1],{operation:"model.next",outcome:"empty",count:0,ms:10});
  span(undefined,"memory.recall",()=>{throw Error("disabled")})("ok");
  const broken: Sink=()=>{throw Error("unavailable")};
  span(broken,"model.title")("cancelled");
});

import {diagnostics} from "../nerd-footer/diagnostics.ts";
import {sampleKey} from "../shared/metrics.ts";
test("diagnostics are local, bounded and aggregated without personal data",()=>{
  const agent={tools:[{name:"PRIVATE",description:"sensitive",parameters:{}}],sections:["private/path"]};
  const m=collector(3);
  assert.ok(m.sink);
  const ext={value:{[sampleKey]:m.read}};
  assert.equal(diagnostics([ext],agent,true).state,"disabled");
  assert.equal(diagnostics([],agent).state,"unavailable");
  assert.equal(diagnostics([ext],agent).state,"empty");
  for(const ms of [3,20,7,10])m.sink({operation:"model.title",ms,count:1,outcome:"timeout"});
  const personal=collector();
  assert.ok(personal.sink);
  personal.sink({operation:"memory.recall",ms:4,count:22,outcome:"ok"});
  const report=diagnostics([ext,ext,{value:{[sampleKey]:personal.read}}],agent);
  assert.equal(report.state,"partial");
  assert.equal(report.dropped,1);
  assert.equal(report.groups[0].median,10);
  assert.equal(report.groups[0].p95,20);
  assert.equal(report.groups[0].timeouts,3);
  assert.doesNotMatch(JSON.stringify(report),/memory|private|sensitive/i);
});

test("zero-capacity collectors bypass timing and storage", () => {
  const {sink, read} = collector(0);
  assert.equal(sink, undefined);
  span(sink, "goal.history", () => assert.fail("clock called"))("ok");
  assert.deepEqual(read(), {rows: [], dropped: 0});
});
