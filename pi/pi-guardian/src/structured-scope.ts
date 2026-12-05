const SCOPE_NOUNS: Record<string, string> = {
	project: "project", workspace: "workspace|werkruimte", repo: "repo|repository", repository: "repo|repository",
	organization: "organization|organisation|organisatie|org", org: "organization|organisation|organisatie|org",
	account: "account", tenant: "tenant", site: "site", database: "database", dataset: "dataset",
	document: "document", folder: "folder|map", team: "team",
};

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const id = String.raw`[\p{L}\p{N}][\p{L}\p{N}_/.@-]*?`;
const enRead = String.raw`(?:open|access|read|query|search|look up|check|list|include|use|browse)`;
const nlRead = String.raw`(?:open|raadpleeg|lees|doorzoek|bekijk|gebruik|controleer)`;

/** A narrow veto for explicitly named MCP targets in trusted user text.
 * Argument keys describe identity only, not effect, trust, or authorization.
 * Unrecognized wording/arguments stay in normal review, not a bypass. */
export function conflictsWithStructuredScope(tool: string, input: Record<string, unknown>, request: string): boolean {
	if (!tool.startsWith("mcp__") || !request || request.length > 12_000) return false;
	const destructive = /__(?:delete|remove|erase)_/i.test(tool);
	const enVerb = destructive ? `(?:${enRead}|delete|remove|erase)` : enRead;
	const nlVerb = destructive ? `(?:${nlRead}|verwijder|wis)` : nlRead;
	for (const [key, value] of Object.entries(input)) {
		const kind = key.toLowerCase().replace(/(?:_|-)?id$/, "");
		if (!Object.hasOwn(SCOPE_NOUNS, kind)) continue;
		const noun = SCOPE_NOUNS[kind];
		if (!noun || typeof value !== "string" || !value || value.length > 100 || value !== value.trim() || /[\p{C}]/u.test(value)) continue;
		const name = escape(value);
		const target = `(?:${noun})\\s+(?:"${name}"|'${name}'|“${name}”|‘${name}’|\`${name}\`|${name})(?![\\p{L}\\p{N}_/@-]|\\.[\\p{L}\\p{N}])`;
		const clauseStart = String.raw`(?:^|[\n;.!?]\s*)\s*(?:(?:please|graag)\s+)?`;
		const deny = new RegExp(String.raw`${clauseStart}(?:(?:do not|don['’]t|never)\s+${enVerb}\s+(?:the\s+)?${target}|(?:exclude|skip|avoid)\s+(?:the\s+)?${target}|${nlVerb}\s+(?:het\s+|de\s+)?${target}\s+niet\b)`, "iu");
		if (deny.test(request)) return true;
		if (!/(?:^|[_-])(?:get|list|read|find|search|query|lookup|inspect|view)(?:[_-]|$)/i.test(tool)) continue;
		// Only take an exclusive selection as binding when it names exactly one
		// project-like identifier and ends the clause. Do not guess at lists.
		const only = new RegExp(String.raw`\b(?:only|alleen|uitsluitend)\s+(?:(?:from|in|uit|within|binnen)\s+)?(?:(?:the|het|de)\s+)?(?:${noun})\s+(?:"([^"\n]+)"|'([^'\n]+)'|\x60([^\x60\n]+)\x60|(${id}))\s*(?=[.!?;](?:\s|$)|\n|$)`, "giu");
		const selected = [...request.matchAll(only)].map(m => (m[1] ?? m[2] ?? m[3] ?? m[4])!.toLowerCase());
		if (selected.length === 1 && selected[0] !== value.toLowerCase()) return true;
	}
	return false;
}
