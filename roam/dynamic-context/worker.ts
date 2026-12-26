import { defineFacet, forbidden, obj, str, withTicks } from "@earendil-works/pi-roam/v1";
import { type Agent, defineExtension, wrapSection } from "@earendil-works/pi-roam/v1/worker";
import {
  againWhen, defineTool, HarnessPlugins, managedPart, switchesTools, thingHarness,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { loadSkill } from "../../pi/dynamic-context/src/core.ts";
import { switches, Tools } from "./contract.ts";
import { dynamic } from "./plugin.ts";
import { indexRenderer, skills } from "./skills.ts";

const loader = switches[0];

// Only wrap a single, uncontested skills source. Never undo another plugin's filtering.
function source(agent: Agent) {
  if (!agent.tools.some(t => t.name === loader) || !agent.callable.some(t => t.name === "read")) return;
  let owner = false, ours = false;
  const index = dynamic.id("index");
  let section;
  for (const ext of agent.extensions) {
    if (ext.name === Tools.name) owner = !!ext.tools?.some(t => t.name === loader);
    for (const s of ext.sections ?? []) {
      if (s.key !== "skills") continue;
      if (section || ext.name !== "pi.prompt.skills") return;
      section = s;
    }
    for (const w of ext.wraps ?? []) {
      if (w.kind !== "section" || w.section !== "skills") continue;
      if (ext.name !== index || ours) return;
      ours = true;
    }
  }
  if (owner && ours) return section;
}

function loaderTool(enabled: () => boolean) {
  return defineTool({
    name: loader, direct: true, callers: ["model"],
    description: "Load instructions by exact indexed skill name.",
    parameters: obj({ name: str() }),
    async execute({ name }, api, context) {
      if (!enabled()) throw forbidden("Dynamic Context is no longer enabled here.");
      const agent = await api.agent(context);
      // Re-render for this conversation and call. No shared path cache, even after restart.
      const text = await source(agent)?.render({
        conversationId: api.conversationId, agent, env: api.env, read: api, shown: {},
      }, context);
      const { content, details } = await loadSkill(skills(text), name, async path => {
        if (!enabled()) throw forbidden("Dynamic Context is no longer enabled here.");
        const result = await api.executeTool("read", { path }, context);
        if (result.isError || typeof result.structuredOutput !== "string") {
          throw new Error("Could not read the skill as text.");
        }
        return [{ type: "text" as const, text: `\n\n${result.structuredOutput}` }];
      });
      return { output: content, details };
    },
  });
}

export default defineFacet((_host, self) => {
  let enabled = () => false;
  const renderIndex = indexRenderer();
  self.contribute(HarnessPlugins, [defineExtension({
    name: dynamic.id("index"),
    wraps: [wrapSection("skills", base => ({
      ...base,
      async render(input, context) {
        const original = await base.render(input, context);
        return enabled() && source(input.agent) === base ? renderIndex(input.conversationId, original) : original;
      },
    }))],
  })]);
  switchesTools(self, Tools, { names: switches, seed: "Dynamic Context", description: "Manage the compact skill index." });
  // switchedTools is for code-mode tools; the loader must be directly callable by the model only.
  thingHarness(self, Tools, things => {
    enabled = () => false;
    const held = things.at(-1);
    if (!held) return {};
    const use = withTicks(held.ref, "use");
    if (!use) return {};
    const active = () => enabled === active && held.ref.state.value.kind === "live" &&
      !!withTicks(held.ref, "use") && !use.disabled.value.includes(loader);
    enabled = active;
    return {
      ...managedPart(use.disabled.value),
      tools: use.disabled.value.includes(loader) ? [] : [loaderTool(active)],
      again: againWhen([use.disabled], off => off.join(",")),
    };
  });
});
