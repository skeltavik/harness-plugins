import type { ExtensionAPI, Skill } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

// Defer only feedback and memory tools. Keep web_search direct to avoid a lookup round trip.
const optional = new Set(["learn_from_feedback", "manage_skill", "recall_facts"]);
const loader = "load_skill";

function indexEntry(skill: Skill) {
  const description = skill.description.replace(/\s+/g, " ").trim();
  // Keep routing restrictions, especially on design, delegation and CLI choice.
  const preserve = /\b(never|only|unless|skip|instead|explicitly|without|avoid|do not)\b/i.test(description);
  const hint = preserve ? description : description.split(/(?<=[.!?])\s/)[0];
  return `${skill.name}: ${hint}`;
}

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
      const skill = catalog.get(name);
      if (!skill) throw new Error("Unknown skill. Use an exact name from the current skill index.");
      const { result, isError } = await ctx.executeTool("read", { path: skill.filePath }, { signal });
      if (isError) throw new Error(result.content.map(c => c.type === "text" ? c.text : "").join("\n"));
      return {
        content: [{ type: "text" as const, text: `Skill: ${skill.filePath}\nResolve relative paths from ${skill.baseDir}.` }, ...result.content],
        details: { name, path: skill.filePath },
      };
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
    o.sections.skills = [
      "Before working on a matching task, use load_skill with its exact name and follow the instructions. Use absolute paths in tools.",
      ...Array.from(catalog.values(), indexEntry),
    ].join("\n");
  });
}
