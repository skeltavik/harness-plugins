import type { Lesson } from "./contract.ts";

// Export the same document that the model reads, without private review metadata.
export function markdown(row: Lesson): string {
  const heading =
    row.kind === "skill"
      ? `---\nname: ${row.name}\ndescription: ${JSON.stringify(row.description)}\n---`
      : `# ${row.description}`;
  return `${heading}\n\n${row.content}\n`;
}
