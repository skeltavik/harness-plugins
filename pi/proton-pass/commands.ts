// Only the owner can define a command. Tool inputs select a name, never argv.
export type Command = { name: string; user: string; argv: string[]; preview?: boolean };
export type Plan = { line: string; preview: boolean; revision: string };

export const validName = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(s);

// OpenSSH joins argv with spaces for the remote login shell. Use only literal,
// nonempty words and an absolute executable, never quoting or shell syntax.
function validLine(line: string) {
  return line.length <= 240 && /^\/[a-zA-Z0-9_./+-]+(?: [a-zA-Z0-9_./,:=+@%-]+){0,23}$/.test(line);
}

export function validCommands(commands: unknown): commands is Command[] {
  if (!Array.isArray(commands)) return false;
  const seen = new Set<string>();
  for (const c of commands) {
    if (!c || !validName(c.name) || typeof c.user !== 'string' || !/^[A-Za-z_][A-Za-z0-9_.-]{0,62}$/.test(c.user) ||
        Object.keys(c).some(k => !['name','user','argv','preview'].includes(k)) ||
        ('preview' in c && typeof c.preview !== 'boolean') ||
        !Array.isArray(c.argv) || !c.argv.every((a: unknown) => typeof a === 'string' && !a.includes(' ')) ||
        !validLine(c.argv.join(' '))) return false;
    const id = c.user + ':' + c.name;
    if (seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

export function validPlan(plan?: Plan): plan is Plan {
  return !!plan && typeof plan.line === 'string' && validLine(plan.line) &&
    typeof plan.preview === 'boolean' && typeof plan.revision === 'string' && /^[a-f0-9]{64}$/.test(plan.revision);
}

// Reject rather than truncate: the reviewer must see exactly what would be shared.
export function previewText(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw.length > 1024) return;
  const text = raw.replace(/\n+$/, '');
  const lines = text.split('\n');
  if (text.trim() && lines.length <= 8 && lines.every(line => /^[ -~]{0,160}$/.test(line))) return text;
}
