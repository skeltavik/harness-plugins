// models.json is Roam's own provider file. A built-in provider may keep its
// API key there. Accept only the official OpenCode Go entry with its key alone:
// a custom address, headers, models or overrides makes the key the gateway's,
// and a $variable or !command is not the key's text.
function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stripComments(text: string): string {
  let out = "";
  let i = 0;
  let quoted = false;
  let escaped = false;
  while (i < text.length) {
    const c = text[i]!;
    const n = text[i + 1];
    if (quoted) {
      out += c;
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') quoted = false;
      i++;
      continue;
    }
    if (c === '"') {
      quoted = true;
      out += c;
      i++;
      continue;
    }
    if (c === "/" && n === "/") {
      i += 2;
      while (i < text.length && text[i] !== "\n" && text[i] !== "\r") i++;
      continue;
    }
    if (c === "/" && n === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
      out += " ";
      continue;
    }
    out += c;
    i++;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

export function openCodeGoKeyFromModelsFile(text: string): string | undefined {
  let root: unknown;
  try {
    root = JSON.parse(stripComments(text));
  } catch {
    return;
  }
  const entry = record(record(root)?.providers)?.["opencode-go"];
  const value = record(entry);
  if (!value) return;
  if (Object.keys(value).some((key) => key !== "apiKey")) return;
  const key = value.apiKey;
  if (typeof key !== "string" || key === "" || key.startsWith("$") || key.startsWith("!")) return;
  if (/[\u0000-\u0020\u007f]/.test(key)) return;
  return key;
}
