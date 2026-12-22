// Host-independent skill loading and prompt text shared with the Roam adapter. No file or session state.
type SkillHint = { name: string; description: string };

function indexEntry(skill: SkillHint) {
  const description = skill.description.replace(/\s+/g, " ").trim();
  // Keep routing restrictions, especially on design, delegation and CLI choice.
  const preserve = /\b(never|only|unless|skip|instead|explicitly|without|avoid|do not)\b/i.test(description);
  const hint = preserve ? description : description.split(/(?<=[.!?])\s/)[0];
  return `${skill.name}: ${hint}`;
}

export function skillIndex(skills: Iterable<SkillHint>) {
  return [
    "Before working on a matching task, use load_skill with its exact name and follow the instructions. Use absolute paths in tools.",
    ...Array.from(skills, indexEntry),
  ].join("\n");
}

type Location = { filePath: string; baseDir: string };

// The host supplies its own nested read, so its permissions and cancellation stay in effect.
export async function loadSkill<T>(
  catalog: ReadonlyMap<string, Location> | undefined,
  name: string,
  read: (path: string) => Promise<readonly T[]>,
) {
  const skill = catalog?.get(name);
  if (!skill) throw new Error("Unknown skill. Use an exact name from the current skill index.");
  const text = `Skill: ${skill.filePath}\nResolve relative paths from ${skill.baseDir}.`;
  return {
    content: [{ type: "text" as const, text }, ...await read(skill.filePath)],
    details: { name, path: skill.filePath },
  };
}
