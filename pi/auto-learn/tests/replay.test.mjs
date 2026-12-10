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
