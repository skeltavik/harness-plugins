import type { JsonObject } from "@earendil-works/pi-roam/v1";
import {
  type TaskId,
  defineTask,
  NestedCallDoc,
  ToolTask,
  type NestedToolExecutionResult,
} from "@earendil-works/pi-roam/v1/worker";
import { asyncWorkloads } from "./plugin.ts";

/** What a completed tool workload returns to the job runner. */
export type ToolJobResult = {
  readonly isError: boolean;
  readonly text: string;
};

/** A tool workload that runs exactly one active direct tool beside the conversation that scheduled it. */
export type ToolJobInput = {
  readonly tool: string;
  readonly args: Record<string, unknown>;
};

type ToolJobState =
  | { readonly phase: "start" }
  | { readonly phase: "wait"; readonly task: TaskId; readonly key: string };

const OUTPUT_TAIL = 65536;

function blockText(block: unknown): string {
  if (block && typeof block === "object" && "text" in block && typeof block.text === "string") return block.text;
  return "[non-text output omitted]";
}

export function nestedText(result: NestedToolExecutionResult) {
  if (!result.structured && typeof result.structuredOutput === "object" && result.structuredOutput !== null) {
    // Unstructured media can contain megabytes of base64. Only the text belongs in a job tail.
    const blocks = Array.isArray(result.structuredOutput) ? result.structuredOutput : [result.structuredOutput];
    return blocks.map(blockText).join("\n");
  }
  if (result.structuredOutput !== undefined) {
    return typeof result.structuredOutput === "string"
      ? result.structuredOutput
      : JSON.stringify(result.structuredOutput);
  }
  const diagnostics = result.diagnostics
    ?.map((diagnostic) => diagnostic.message)
    .filter(Boolean);
  if (diagnostics?.length) return diagnostics.join("\n");
  return result.isError ? "The tool job failed." : "";
}

function nestedTail(result: NestedToolExecutionResult) {
  const blocks = result.structuredOutput;
  if (result.structured || !Array.isArray(blocks) || blocks.length < 2)
    return nestedText(result).slice(-OUTPUT_TAIL);

  // Traverse from the end rather than concatenate potentially large blocks
  // before truncating. At most one part per retained code unit, plus an
  // empty boundary part for a leading separator, can survive the cut.
  const parts = new Array<string>(Math.min(blocks.length, OUTPUT_TAIL + 1));
  let start = parts.length;
  let remaining = OUTPUT_TAIL;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const part = i in blocks ? blockText(blocks[i]) : "";
    if (part.length >= remaining) {
      parts[--start] = part.slice(-remaining);
      break;
    }
    parts[--start] = part;
    remaining -= part.length;
    if (i > 0 && --remaining === 0) {
      parts[--start] = "";
      break;
    }
  }
  return (start === 0 ? parts : parts.slice(start)).join("\n");
}

export const ToolJobTask = defineTask<ToolJobInput, ToolJobState, ToolJobResult>({
  name: asyncWorkloads.id("tool-job"),
  version: 1,
  initial: () => ({ phase: "start" }),
  phases: {
    start: async (task, runtime, context) => {
      const key = "run";
      await runtime.commit(async (tx) => {
        // The nested ToolTask reads its call from NestedCallDoc(input.parent, input.key).
        const member = await tx.doc(NestedCallDoc, runtime.taskId, key, null);
        const child = await tx.createTask(
          ToolTask,
          {
            kind: "nested",
            parent: runtime.taskId,
            parentCallId: "async-job",
            key,
            call: {
              type: "toolCall",
              id: `${runtime.taskId}:${key}`,
              name: task.input.tool,
              arguments: task.input.args as JsonObject,
            },
          },
          { ownership: { kind: "task", taskId: runtime.taskId } },
        );
        member.kind = "nested";
        member.taskId = child;
        return {
          status: "waiting",
          on: [child],
          policy: "allSettled",
          checkpoint: { phase: "wait", task: child, key },
        };
      }, context);
    },
    wait: async (task, runtime, context) => {
      const state = task.state.checkpoint;
      if (state.phase !== "wait") return;
      const settled = await runtime.waitForTask(state.task, context);
      const stored = (await runtime.snapshot(NestedCallDoc, runtime.taskId, state.key, context))?.result;
      let result: ToolJobResult;
      if (stored !== undefined) {
        const nested = stored as unknown as NestedToolExecutionResult;
        result = {
          isError: nested.isError === true,
          text: nestedTail(nested),
        };
      } else {
        const outcome = settled.state.outcome;
        const reason =
          outcome.status === "completed"
            ? "The tool job ended without a result."
            : outcome.status === "failed"
              ? outcome.error.message
              : `The tool job was ${outcome.status}.`;
        result = { isError: true, text: reason };
      }
      await runtime.commit(
        () => ({ status: "terminal", outcome: { status: "completed", result } }),
        context,
      );
    },
  },
  abort: async (task, runtime, context) => {
    const state = task.state.checkpoint;
    if (state.phase === "wait") {
      try {
        await runtime.abortOwned(state.task, context);
      } catch {
        // The child may already be terminal, or another abort reached it first.
      }
    }
    await runtime.commit(
      () => ({ status: "terminal", outcome: { status: "aborted" } }),
      context,
    );
  },
});

/** Owns one agent workload's hidden conversation for as long as that conversation has work. */
export const AgentAnchorTask = defineTask<null, { phase: "done" }, null>({
  name: asyncWorkloads.id("agent-anchor"),
  version: 1,
  initial: () => ({ phase: "done" }),
  phases: {
    done: async (_task, runtime, context) => {
      await runtime.commit(
        () => ({ status: "terminal", outcome: { status: "completed", result: null } }),
        context,
      );
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(
      () => ({ status: "terminal", outcome: { status: "aborted" } }),
      context,
    );
  },
});
