import { expect, test } from "bun:test";
import dynamicContext from "../src/index.ts";

function setup(full = false) {
  const previous = process.env.PI_FULL_CONTEXT;
  const hooks = {};
  try {
    process.env.PI_FULL_CONTEXT = full ? "1" : "0";
    dynamicContext({
      registerTool(tool) { hooks.tool = tool; },
      on(event, handler) { hooks[event] = handler; },
    });
  } finally {
    if (previous === undefined) delete process.env.PI_FULL_CONTEXT;
    else process.env.PI_FULL_CONTEXT = previous;
  }
  return hooks;
}

function prompt(hooks, overrides = {}) {
  const options = {
    selectedTools: ["read", "load_skill"], hiddenTools: [], skills: [],
    sections: {}, promptGuidelines: [], toolGuidelines: {}, ...overrides,
  };
  hooks.before_agent_start({ systemPromptOptions: options });
  return options;
}

test("indexes visible skills, keeps restrictions and delegates exact names to read", async () => {
  const hooks = setup();
  const skill = { name: "docs", description: "Read docs. More details.", baseDir: "/docs", filePath: "/docs/SKILL.md" };
  const { sections } = prompt(hooks, { skills: [skill,
    { ...skill, name: "ui", description: "Build UI. Only for new pages." },
    { ...skill, name: "private", disableModelInvocation: true },
  ] });
  expect(sections.skills.split("\n").slice(1)).toEqual(["docs: Read docs.", "ui: Build UI. Only for new pages."]);
  const signal = new AbortController().signal;
  const calls = [];
  const ctx = { executeTool: async (...args) => {
    calls.push(args);
    return { result: { content: [{ type: "text", text: "Instructions" }] } };
  } };
  const load = name => hooks.tool.execute("id", { name }, signal, undefined, ctx);
  expect((await load("docs")).content[1].text).toBe("Instructions");
  await expect(load("private")).rejects.toThrow("Unknown skill");
  await expect(load("/docs/SKILL.md")).rejects.toThrow("Unknown skill");
  prompt(hooks, { selectedTools: ["load_skill"], skills: [skill] });
  await expect(load("docs")).rejects.toThrow("Unknown skill");
  expect(calls).toEqual([["read", { path: skill.filePath }, { signal }]]);
});

test("only defers direct optional tools when codemode is available and retains guidelines", () => {
  const hooks = setup();
  const loadout = {
    declared: [], callable: ["web_search", "manage_skill", "recall_facts"].map(name => ({ name })),
    getExposure: name => name === "manage_skill" ? "model-only" : "direct",
  };
  expect(hooks.tool.prepareLoadout(loadout)).toBeUndefined();
  loadout.declared.push({ name: "codemode" });
  expect(hooks.tool.prepareLoadout(loadout)).toEqual({ hiddenDeclarations: ["recall_facts"] });
  const options = prompt(hooks, {
    selectedTools: ["load_skill", "codemode"], hiddenTools: ["recall_facts"],
    toolGuidelines: { recall_facts: ["Check sources."] },
  });
  expect(options.sections.optional_tools).toContain("recall_facts");
  expect(options.promptGuidelines).toEqual(["Check sources."]);
});

test("PI_FULL_CONTEXT=1 skips registration", () => {
  expect(setup(true)).toEqual({});
});
