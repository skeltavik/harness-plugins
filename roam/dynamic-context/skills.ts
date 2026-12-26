import { createHash } from "node:crypto";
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
  if (!value.includes("&")) return value;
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

// The base section is always rendered again, with current grants. Cache only
// one compact output, never a path, parsed catalog or unreadable fallback.
// Hash the exact UTF-16 code units (even malformed surrogate pairs).
export function indexRenderer() {
  let last: { id: number; digest: string; index: string } | undefined;
  return (id: number, text: string | undefined) => {
    if (!text?.startsWith(header) || text.length > 256 * 1024) return compact(text);
    const digest = createHash("sha256").update(text, "utf16le").digest("hex");
    if (last?.id === id && last.digest === digest) return last.index;
    const index = compact(text);
    last = index && index !== text ? { id, digest, index } : undefined;
    return index;
  };
}
