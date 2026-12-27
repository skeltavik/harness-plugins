import { agentTool, arr, defineFacet, forbidden, int, obj, oneOf, opt, str, withTicks } from "@earendil-works/pi-roam/v1";
import { GenerationTask, hook } from "@earendil-works/pi-roam/v1/worker";
import { againWhen, answered, defineTool, managedPart, switchesTools, thingHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { switches, Tools } from "./contract.ts";
import { fold } from "./fold.ts";
import { scan } from "./scan.ts";

function scanner(enabled: () => boolean) {
  return defineTool({
    name: agentTool(Tools.name, "scan"),
    description: "Inspect 1–8 independent text ranges together, three at a time. One numbered excerpt per input, in order. " +
      "Use absolute paths. Optional find: literal, case-sensitive, single line, within read's window (≤2000 lines). " +
      "Counts cover that window, not the entire file. Check status and notes; use read for omitted or clipped lines, " +
      "images, instructions and complete files. Identical ranges share a read.",
    parameters: obj({
      files: arr(obj({
        path: str({ min: 1, max: 4096 }),
        offset: opt(int({ min: 1, max: 2147483647 })),
        limit: opt(int({ min: 1, max: 2000 })),
      }), { min: 1, max: 8 }),
      find: opt(str({ min: 1, max: 120, pattern: "^[^\\r\\n]+$" })),
    }),
    structuredOutputSchema: arr(obj({
      status: oneOf("ok", "error", "not-text"), lines: str(), scanned: int(), matches: opt(int()),
      omitted: int(), clipped: int(), notes: arr(str()),
    })),
    // No replay of a partially completed file inspection after a crash.
    replay: "unsafe",
    async execute({ files, find }, api, ctx) {
      function check() {
        ctx.abortSignal?.throwIfAborted();
        if (!enabled()) throw forbidden("Efficiency scan is no longer available.");
      }
      check();
      const agent = await api.agent(ctx);
      const read = agent.callable.find(t => t.name === "read");
      if (!read || read.executionMode === "sequential") throw forbidden("Parallel read is unavailable.");
      const rows = await scan(files, find, (range, key) =>
        api.executeTool("read", { ...range, limit: range.limit ?? 2000 }, ctx, { key, progress: false }), check);
      check();
      return answered(rows);
    },
  });
}

export default defineFacet((_host, self) => {
  switchesTools(self, Tools, {
    names: switches, seed: "Efficiency",
    description: "scan({files:[{path}],find?}): parallel read excerpts or literal hits, not full files.",
  });
  let active: object | undefined;
  thingHarness(self, Tools, things => {
    const held = things.at(-1);
    active = held;
    const use = held && withTicks(held.ref, "use");
    if (!held || !use) return {};
    const enabled = (name: typeof switches[number]) => active === held && held.ref.state.value.kind === "live" &&
      !!withTicks(held.ref, "use") && !use.disabled.value.includes(name);
    const off = use.disabled.value;
    return {
      ...managedPart(off),
      again: againWhen([use.disabled], disabled => disabled.join(",")),
      tools: off.includes("scan") ? [] : [scanner(() => enabled("scan"))],
      hooks: off.includes("fold") ? [] : [hook(GenerationTask, {
        beforeRequest({ messages }) {
          if (!enabled("fold")) return;
          const projected = fold(messages);
          if (projected !== messages) return { messages: projected };
        },
      })],
    };
  });
});
