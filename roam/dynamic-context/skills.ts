import { skillIndex } from "../../pi/dynamic-context/src/core.ts";

// Roam v1 exposes the rendered skills section, not the prompt plugin's private skill list.
// Recognise only its complete format. A format change must leave the original prompt intact.
const header = [
  "The following skills provide specialized instructions for specific tasks.",
  "Use the read tool to load a skill's file when the task matches its description.",
  "Resolve relative paths against the skill's directory (parent of SKILL.md). Use absolute paths in tool calls.",
  "", "<available_skills>", "",
].join("\n");
const footer = "</available_skills>";
const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", apos: "'", quot: '"' };
function decode(value: string) {
  return value.replace(/&(amp|lt|gt|apos|quot);/g, (_, key: string) => entities[key]);
}

export function skills(text: string | undefined) {
  if (!text?.startsWith(header) || !text.endsWith(footer)) return;
  const row = /  <skill>\n    <name>([^<>]+)<\/name>\n    <description>([^<>]+)<\/description>\n    <location>([^<>]+)<\/location>\n  <\/skill>\n/y;
  const entries = new Map<string, { name: string; filePath: string; baseDir: string; description: string }>();
  row.lastIndex = header.length;
  while (row.lastIndex < text.length - footer.length) {
    const match = row.exec(text);
    if (!match || /&(?!(?:amp|lt|gt|apos|quot);)/.test(match[0])) return;
    const name = decode(match[1]);
    const path = decode(match[3]);
    if (!/^[\w.-]+$/.test(name) || entries.has(name) || !path.startsWith("/") || /[\x00-\x1f]/.test(path)) return;
    // Keep XML entities escaped in model-facing descriptions, and preserve routing restrictions.
    const description = match[2].replace(/\s+/g, " ").trim();
    if (!description) return;
    const baseDir = path.slice(0, path.lastIndexOf("/")) || "/";
    entries.set(name, { name, filePath: path, baseDir, description });
  }
  if (entries.size && row.lastIndex === text.length - footer.length) return entries;
}

export function compact(text: string | undefined) {
  const entries = skills(text);
  return entries ? skillIndex(entries.values()) : text;
}
