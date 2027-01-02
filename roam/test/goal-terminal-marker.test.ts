import assert from "node:assert/strict";
import { test } from "node:test";
import { fauxAssistantMessage as reply, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { answerEvent, meter, reduce } from "../goal/engine.ts";

test("unguarded multipart replies retain exactly the whole-reply terminal marker semantics", () => {
  const block = (text: string) => ({ type: "text" as const, text });
  const fixtures = [
    [["Goal: complete"], "complete"],
    [["Goal: blocked", " \u00a0\n"], "blocked"],
    [["earlier", "   Goal: complete"], undefined],
    [["   ", "   Goal: complete"], "complete"],
    [["earlier", "\nGoal: complete"], "complete"],
    [["xGoal: complete"], undefined],
    [["x\rGoal: blocked"], undefined],
    [["Goal: ", "complete"], undefined],
    [["Goal: complete", "extra"], undefined],
    [["\u2028Goal: COMPLETE"], "complete"],
    [["x\u2028Goal: complete"], undefined],
    [["earlier".repeat(150000), "Goal: complete"], "complete"],
    [["earlier".repeat(150000), "xGoal: complete"], undefined],
  ] as const;
  const goal = reduce({}, {kind:"person",id:1,command:{kind:"start",objective:"Verify",budget:null}});
  for (const [parts, expected] of fixtures) {
    const message = reply(parts.map(block));
    const actual = answerEvent(message, false);
    assert.equal(actual.signal, expected);
    assert.equal(actual.observation, undefined);
    assert.equal(actual.tokens, answerEvent(message, true).tokens);
    assert.equal(meter(reduce(goal,actual),1)?.status,expected??"active");
  }
  const interrupted = reply([block("Goal: complete"), fauxToolCall("other",{})], {stopReason:"toolUse"});
  assert.equal(answerEvent(interrupted,false).signal,undefined);

  // Deterministic generated multipart text: compare against the original
  // full join/trim/regex, including invisible Unicode and empty text blocks.
  const chunks = [""," ","\n","\r","\r\n","\t","\u00a0","\u2028","🎠",
    "Goal: complete","goal: BLOCKED","xGoal: complete","\nGoal: blocked","   Goal: complete","Goal: ","complete", "extra"];
  let seed = 0x45ef8fff;
  const rand = (n: number) => ((seed = (Math.imul(seed,1664525)+1013904223)>>>0) >>> 8) % n;
  for(let i=0;i<5000;i++) {
    const parts=Array.from({length: 1+rand(8)},()=>Array.from({length:1+rand(3)},()=>chunks[rand(chunks.length)]).join(""));
    const message=reply(parts.map(block));
    const expected=/(?:^|\n)Goal: (complete|blocked)$/i.exec(parts.join("\n").trim())?.[1]?.toLowerCase();
    const actual=answerEvent(message,false);
    assert.equal(actual.signal,expected,JSON.stringify(parts));
    assert.deepEqual(actual,{...answerEvent(message,true),observation:undefined});
  }
});
