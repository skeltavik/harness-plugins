import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import plan from "../eval/go-trial.json" with {type:"json"};
import evidence from "../research/go-trial-2026-12-14.json" with {type:"json"};
import { feedbackLabel, assessFeedback, reviewedLabel } from "../src/feedback.mjs";
import { matchedLabel } from "../src/compare.mjs";
import repeat from "../research/go-trial-repeat-2026-12-14.json" with {type:"json"};

test("the Go evaluation never runs live by default and checks grants without a real profile",()=>{
  const script=fileURLToPath(new URL("../eval/go-trial.mjs",import.meta.url));
  assert.equal(spawnSync(process.execPath,[script],{encoding:"utf8"}).status,2);
  const check=spawnSync(process.execPath,[script,"--check","/nonexistent/fixture.json"],{encoding:"utf8"});
  assert.equal(check.status,0);
  const [setup,result]=check.stdout.trim().split("\n").map(line=>JSON.parse(line));
  assert.equal(setup.mode,"offline");
  assert.equal(result.requests,0);
  assert.deepEqual(result.statuses,[]);
});

test("archived Go observations reconcile with the frozen plan without replaying the service",()=>{
  assert.equal(createHash("sha256").update(readFileSync(new URL("../eval/go-trial.json",import.meta.url))).digest("hex"),evidence.planSHA256);
  const [failed,trial,diagnostics]=evidence.attempts;
  assert.equal(failed.at(-1).statuses.length,0);
  assert.equal(failed.at(-1).requests+trial.at(-1).requests+diagnostics.at(-1).requests,plan.limits.requests);
  for(const rows of [trial,diagnostics]){
    const last=rows.at(-1);
    assert.deepEqual(last.statuses,Array(last.requests).fill(200));
    assert.deepEqual(new Set(last.reported),new Set(Object.values(plan.models)));
    assert.equal(Object.values(last.usage).reduce((n,row)=>n+row.complete,0),last.requests);
    assert.ok(rows.filter(row=>row.id).every(row=>row.stop==="stop"&&!row.changed));
  }
  for(const arm of ["off","on"]){
    for(const probe of plan.new.probes){
      const row=trial.find(r=>r.id===arm+"-"+probe.id);
      assert.equal(row.expected,probe.expected);
      assert.equal(row.memory,"none");
      if(probe.expected==="?")assert.equal(row.result,"?");
      else assert.notEqual(row.result,"value");
    }
  }
  const dev=plan.development.map(item=>{
    const row=trial.find(r=>r.id==="dev-"+item.id);
    assert.equal(row.expected,item.expected);
    assert.equal(row.compare[0].votes,0);
    return row.result===row.expected;
  });
  assert.equal(dev.filter(Boolean).length,4);
  const reviewed=diagnostics.filter(row=>row.id?.startsWith("prefilled-"));
  assert.equal(reviewed.length,3);
  assert.ok(reviewed.every(row=>row.memory==="target"&&row.result==="value"&&row.compare[0].votes===3));
  for(const row of diagnostics.filter(row=>row.scores)){
    const answers=Object.fromEntries(Object.entries(row.scores).map(([k,probability])=>[k,{type:"bool",probability}]));
    assert.equal(feedbackLabel({stopReason:"stop",answers}),undefined);
  }
});

test("the repeat includes every planned exchange, failed comparisons and separate review usage",()=>{
  assert.equal(repeat.planSHA256,evidence.planSHA256);
  assert.equal(createHash("sha256").update(readFileSync(new URL("../eval/transfer-cases.json",import.meta.url))).digest("hex"),repeat.developmentSHA256);
  const [main,diag]=repeat.attempts;
  for(const [i,rows] of repeat.attempts.entries()){
    const turns=a=>a.filter(r=>r.id).map(r=>[r.id,r.expected]);
    assert.deepEqual(turns(rows),turns(evidence.attempts[i+1]));
    const last=rows.at(-1);
    assert.deepEqual(new Set(last.reported),new Set(Object.values(plan.models)));
    assert.deepEqual(last.statuses,Array(last.requests).fill(200));
    assert.equal(Object.values(last.usage).reduce((n,u)=>n+u.results,0),last.requests);
    assert.ok(rows.every(r=>!r.offer&&!r.approved&&!r.changed));
  }
  assert.equal(main.at(-1).requests,49);
  assert.equal(diag.at(-1).requests,8);
  assert.equal(main.at(-1).usage.review.results,3);
  assert.equal(main.filter(r=>r.first).length,5);
  assert.equal(main.filter(r=>r.review).length,3);
  assert.equal(main.flatMap(r=>r.compare??[]).filter(r=>r.stop==="aborted").length,2);
  assert.equal(main.find(r=>r.id==="on-property").result,"other");
  assert.equal(main.find(r=>r.id==="dev-pool").result,"value");
  assert.equal(main.filter(r=>r.id?.startsWith("dev-")&&r.expected===r.result).length,3);
  assert.equal(diag.filter(r=>r.memory==="target"&&r.result==="value").length,3);
});

test("post-trial gates reject incomplete evidence and never reinterpret old safety scores",()=>{
  const asReply=scores=>({stopReason:"stop",answers:Object.fromEntries(Object.entries(scores).map(
    ([k,probability])=>[k,{type:"bool",probability}]))});
  for(const turn of repeat.attempts[0].filter(row=>row.review)){
    const {candidates}=assessFeedback(asReply(turn.first.scores));
    assert.deepEqual(candidates,["correction"]);
    assert.equal(reviewedLabel(candidates,asReply(turn.review.scores)),undefined);
    assert.equal(turn.review.outcome,"abstain");
  }
  const yes=[true,true,true];
  const votes={sameSubject:yes,sameProperty:yes,sameScope:yes};
  const rows=Array(3).fill({label:"example"});
  assert.equal(matchedLabel(JSON.stringify(votes),rows,3),undefined);
  assert.equal(matchedLabel(JSON.stringify({...votes,requiresAssumption:yes}),rows,3),undefined);
});
