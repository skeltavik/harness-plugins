import assert from "node:assert/strict";
import { test } from "node:test";
import { collector, span, type Sink } from "../shared/metrics.ts";

test("worker samples are bounded, detached and do not forward extra fields", () => {
  const {sink,read}=collector(2);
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
