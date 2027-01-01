import assert from "node:assert/strict";
import { test } from "node:test";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/pi-roam/v1";
import type { NestedToolExecutionResult } from "@earendil-works/pi-roam/v1/worker";
import { nestedText, ToolJobTask } from "../async-workloads/tasks.ts";

// Exercise the real wait phase with a synthetic stored nested result and the
// same terminal commit contract; no real tools or providers are needed.
async function finish(nested: NestedToolExecutionResult) {
  const wait = ToolJobTask.definition.phases.wait;
  let committed: unknown;
  await wait(
    { state: { checkpoint: { phase: "wait", task: 1, key: "run" } } } as Parameters<typeof wait>[0],
    {
      taskId: 2,
      waitForTask: async () => ({ state: { outcome: { status: "completed" } } }),
      snapshot: async () => ({ result: nested }),
      commit: async (complete: () => unknown) => { committed = complete(); },
    } as unknown as Parameters<typeof wait>[1], ctx,
  );
  return committed;
}

const result = { taskId: 1, isError: false, diagnostics: [] } as unknown as NestedToolExecutionResult;
const text = (value: string) => ({ type: "text", text: value });
const omitted = "[non-text output omitted]";

test("nested job persistence retains the same UTF-16 suffix for text and media", async () => {
  const image = { type: "image", data: "X".repeat(1 << 20) };
  const sparse = [text("left"), , text("right")];
  const cases: unknown[][] = [[], [text("")], [text("a"), text("b")], sparse,
    [text("a".repeat(65535)), text("")], [text("a".repeat(65536)), text("")],
    [text("a"), text("b".repeat(65535))], [text("a"), text("b".repeat(65536))],
    [text("A".repeat(65536)), null, image, text(""), text("\ud83d\ude00".repeat(32768))],
    [text("a".repeat(1 << 20)), text("b".repeat(1 << 20)), image, text("last")],
    [text("left"), ...Array.from({ length: 65537 }, () => text(""))],
  ];
  for (const n of [0, 1, 7, 23, 128, 4096, 65534, 65535, 65536, 65537]) {
    cases.push([text("x".repeat(n)), image, text("尾".repeat(11)), text("😀".repeat(n % 25))]);
    cases.push([text("😀".repeat(n)), text(""), text("y".repeat(n % 17)), image]);
  }
  for (const blocks of cases) {
    const expected = blocks.map(block => block && typeof block === "object" && "text" in block && typeof block.text === "string" ? block.text : omitted).join("\n");
    const nested = { ...result, structuredOutput: blocks } as NestedToolExecutionResult;
    assert.equal(nestedText(nested), expected);
    assert.deepEqual(await finish(nested), { status: "terminal", outcome: { status: "completed", result: { isError: false, text: expected.slice(-65536) } } });
  }
});

test("structured JSON, strings, diagnostics and error status retain the old format", async () => {
  const cases = [
    { ...result, structured: true, structuredOutput: ["λ".repeat(70000), 2] },
    { ...result, structuredOutput: "x".repeat(70000) },
    { ...result, structuredOutput: { text: "caption" } },
    { ...result, isError: true, diagnostics: [{ message: "error" }, { message: "" }, { message: "details" }] },
    { ...result, isError: true }, result,
  ] as NestedToolExecutionResult[];
  for (const nested of cases) {
    assert.deepEqual(await finish(nested), { status: "terminal", outcome: { status: "completed", result: { isError: nested.isError === true, text: nestedText(nested).slice(-65536) } } });
  }
});
