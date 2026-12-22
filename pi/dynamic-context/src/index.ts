import type { ExtensionAPI, Skill } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadSkill, skillIndex } from "./core.ts";

// Defer only feedback and memory tools. Keep web_search direct to avoid a lookup round trip.
const optional = new Set(["learn_from_feedback", "manage_skill", "recall_facts"]);
const loader = "load_skill";

export default function dynamicContext(pi: ExtensionAPI) {
  if (process.env.PI_FULL_CONTEXT === "1") return;
  const catalog = new Map<string, Skill>();

  pi.registerTool({
    name: loader,
    label: "Load skill",
    description: "Read the instructions for an indexed skill by exact name.",
    parameters: Type.Object({ name: Type.String() }),
    exposure: "model-only",
    reachesTools: () => ["read"],
    prepareLoadout({ declared, callable, getExposure }) {
      if (!declared.some(t => t.name === "codemode")) return;
      // Hide schemas only. Pi retains the active tools, validation and permission hooks.
      return { hiddenDeclarations: callable
        .filter(t => optional.has(t.name) && getExposure(t.name) === "direct")
        .map(t => t.name) };
    },
    async execute(_id, { name }, signal, _update, ctx) {
      return loadSkill(catalog, name, async path => {
        const { result, isError } = await ctx.executeTool("read", { path }, { signal });
        if (isError) throw new Error(result.content.map(c => c.type === "text" ? c.text : "").join("\n"));
        return result.content;
      });
    },
  });

  pi.on("before_agent_start", ({ systemPromptOptions: o }) => {
    catalog.clear();
    if (!o.selectedTools.includes(loader)) return;
    const deferred = o.hiddenTools.filter(name => optional.has(name));
    if (deferred.length && o.selectedTools.includes("codemode")) {
      o.sections.optional_tools = `Via codemode only: ${deferred.join(", ")}. Look up schemas and rules with api("tool_name") before calling tools.tool_name(args).`;
      for (const name of deferred) o.promptGuidelines.push(...(o.toolGuidelines[name] ?? []));
    }
    if (o.sections.skills || !o.selectedTools.includes("read")) return;
    for (const skill of o.skills) {
      if (!skill.disableModelInvocation) catalog.set(skill.name, skill);
    }
    if (!catalog.size) return;
    // Replace only the model-facing index. Pi keeps its original skills and /skill: commands.
    o.sections.skills = skillIndex(catalog.values());
  });
}
