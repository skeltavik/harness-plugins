import assert from "node:assert/strict";
import { test } from "node:test";
import { profile } from "../shared/profile.ts";
test("tool profiles require explicit opt-in and active Code Mode",()=>{
  assert.equal(profile(false,"compact"),"compatible");
  assert.equal(profile(true,"compact"),"compact");
  assert.equal(profile(true,"typo"),"compatible");
});
