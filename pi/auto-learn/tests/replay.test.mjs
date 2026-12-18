import assert from "node:assert/strict";
import test from "node:test";
import { replay } from "../eval/replay.mjs";

test("paired offline replay measures retrieval outcomes and false proposals", async () => {
  const result = await replay();
  assert.deepEqual(result, {
    baseline: { attempts: 12, success: 6, corrections: 6, repeatedCorrections: 3 },
    retrieved: { attempts: 12, success: 12, corrections: 0, repeatedCorrections: 0 },
    proposals: { trials: 5, expected: 2, correct: 2, unexpected: 0, missed: 0 },
    writerRequests: 5,
  });
});

import { continual } from "../eval/continual.mjs";

test("scripted multilingual corrections, injected false offers, paired word cues and bounded skill replay", async()=>{
  assert.deepEqual(await continual(),{
    acquisition:{corrections:9,correctLinks:9,controls:9,falseOffers:3,falseLearning:0},
    retrieval:{baseline:0,probes:6,familiar:3,paraphrase:3,wrong:0,abstained:0,repeatedCorrections:0},
    skill:{search:[2,4],holdout:[2,4],verdict:"review",noise:0,cells:36,bytes:7256},
    cost:{classifierFixtures:18,stateBytes:3183,realModelCalls:0},
  });
});
