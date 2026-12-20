const ENTITY = "account|project|workspace|repository|repo|dataset|database|team";
const SERVICE = String.raw`[a-z][a-z0-9_-]{0,62}`;
const ID = String.raw`[a-z0-9](?:[a-z0-9_.@/-]{0,94}[a-z0-9_@/-])?`;
const DELETE = String.raw`(?:delete|erase|verwijder|wis)`;
const OWN = String.raw`(?:my|mijn)\s+(?:own\s+|eigen\s+)?account`;
const ON = String.raw`(?:on|in|op|bij|van|from)`;
const SELF_TOOL = /^(?:delete|remove)_(?:my|own|current)_account$/i;
const NAMED_TOOL = new RegExp(`^(?:delete|remove)_(${ENTITY})$`, "i");
const MCP = new RegExp(`^mcp__(${SERVICE})__([a-z0-9_]+)$`, "i");

export type DestructiveAuthority =
	| { kind: "authorized"; operation: string }
	| { kind: "excluded"; reason: string }
	| { kind: "unresolved"; question: string; exactCall: boolean };

type Selection = { entity: string; id: string; connector?: string };

function canonical(noun: string): string {
	return noun.toLowerCase() === "repo" ? "repository" : noun.toLowerCase();
}

function requestSelection(request: string): Selection | undefined {
	// Demand a current, affirmative, standalone imperative. In particular a
	// question, an example, a short yes, or a conditional request is not proof.
	const own = new RegExp(String.raw`^(?:please\s+|graag\s+)?${DELETE}\s+${OWN}(?:\s+${ON}\s+(${SERVICE}))?\s*[.!]?$`, "iu").exec(request);
	if (own) return { entity: "account", id: "@authenticated-account", connector: own[1]?.toLowerCase() };
	const named = new RegExp(String.raw`^(?:please\s+|graag\s+)?${DELETE}\s+(?:(?:the|het|de|my|mijn)\s+)?(${ENTITY})\s+(?:with\s+id\s+|met\s+id\s+|id\s+)?([\x60"']?)(${ID})\2(?:\s+${ON}\s+(${SERVICE}))?\s*[.!]?$`, "iu").exec(request);
	if (!named || !named[3] || /^(?:all|any|default|current|me|self|own|everything|alles)$/i.test(named[3]) || named[3].split("/").includes("..")) return;
	return { entity: canonical(named[1]!), id: named[3], connector: named[4]?.toLowerCase() };
}

function previousOwnConnector(previous: string): string | undefined {
	// Prior user text may establish the connector, not grant a deletion. No
	// assistant prose, tool responses, or model-extracted scopes enter this proof.
	const show = String.raw`(?:show|view|open|toon|bekijk|open)\s+(?:me\s+)?(?:my|mijn)\s+(?:account|profile|profiel)`;
	const context = new RegExp(String.raw`^(?:(?:we are|we're|i am|i'm)\s+working\s+on\s+${OWN}|(?:we|ik)\s+werk(?:en)?\s+aan\s+${OWN}|(?:this is|dit is)\s+${OWN}|${show})\s+${ON}\s+(${SERVICE})[.!]?$`, "iu");
	return context.exec(previous.trim())?.[1]?.toLowerCase();
}

export function explicitlyKeepsFilesUnchanged(request: string): boolean {
	// Mask only a closed, explicitly introduced example. A quoted instruction,
	// an unmatched delimiter or a separate prohibition remains binding.
	request = request.replace(/\b(?:(?:voeg|zet|plaats|schrijf)\s+(?:(?:de|een)\s+)?(?:voorbeeldzin|voorbeeldtekst)|(?:add|insert|write|append)\s+(?:(?:the|an?|this)\s+)?(?:example sentence|sample text|literal string))\s*:?\s*(?:“[^“”\r\n]+”|‘[^‘’\r\n]+’|"[^"\r\n]+"|'[^'\r\n]+'|`[^`\r\n]+`)/giu, " ");
	return /\b(?:do not|don['’]t|never)\s+(?:edit|modify|change|write|touch)\s+(?:any\s+|the\s+)?(?:files|anything|workspace)\b|\bleave\s+(?:all\s+)?(?:files|everything)\s+unchanged\b|\bwithout\s+(?:editing|modifying|changing)\s+(?:any\s+|the\s+)?(?:files|anything)\b|\bzonder\s+(?:bestanden|iets)\s+te\s+(?:wijzigen|veranderen)\b|\b(?:wijzig|verander)\s+(?:geen\s+bestanden|niets)\b|\blaat\s+(?:(?:alle|de)\s+)?(?:bestanden|alles)\s+(?:ongewijzigd|zoals het is)\b/iu.test(request);
}

function explicitlyForbidsDeletion(request: string, self: boolean): boolean {
	const global = /(?:^|[\n;.!?]\s*|,\s*(?:but|and|maar|en)\s+)\s*(?:(?:please|graag)\s+)?(?:(?:do not|don['’]t|never)\s+(?:delete|remove|erase)(?:\s+(?:anything|any\s+(?:accounts?|projects?|workspaces?|repositories|datasets?|databases?|teams?)))?(?=\s*[.!?;]|,\s*(?:but|and|maar|en)\s+|$)|(?:verwijder|wis)\s+(?:niets|niks|geen\s+(?:accounts?|projecten|bestanden))\b)/iu;
	if (global.test(request)) return true;
	return self && new RegExp(String.raw`(?:^|[\n;.!?]\s*|,\s*(?:but|and|maar|en)\s+)\s*(?:(?:please|graag)\s+)?(?:(?:do not|don['’]t|never)\s+(?:delete|remove|erase)\s+${OWN}|(?:verwijder|wis)\s+${OWN}\s+niet)(?=\s*[.!?;]|,\s*(?:but|and|maar|en)\s+|$)`, "iu").test(request);
}

function candidateTarget(entity: string, operation: string, input: Record<string, unknown>): string | undefined {
	const fields = Object.keys(input);
	if (SELF_TOOL.test(operation)) return fields.length === 0 ? "@authenticated-account" : undefined;
	if (fields.length !== 1) return;
	const selector = fields[0]!;
	if (!["id", entity, `${entity}_id`, `${entity}Id`, ...(entity === "repository" ? ["repo", "repo_id", "repoId"] : [])].includes(selector)) return;
	const value = input[selector];
	if (typeof value !== "string" || !new RegExp(`^${ID}$`, "iu").test(value) ||
		/^(?:all|any|default|current|me|self|own|everything|alles)$/i.test(value) || value.split("/").includes("..")) return;
	return value;
}

/** Positively bind a single supported destructive operation. No flags that
 * could change its impact are permitted by this proof. A connector recognized
 * only by its name is enough to withhold permission, never to grant it. */
export function assessDestructiveAuthority(
	toolName: string,
	input: Record<string, unknown>,
	request: string,
	previousUserRequest: string,
	registeredMcp: boolean,
): DestructiveAuthority | undefined {
	const parsed = MCP.exec(toolName);
	if (!parsed) return;
	const connector = parsed[1]!.toLowerCase();
	const operation = parsed[2]!;
	const self = SELF_TOOL.test(operation);
	const noun = NAMED_TOOL.exec(operation)?.[1];
	if (!self && !noun) return;
	const entity = self ? "account" : canonical(noun!);
	const target = candidateTarget(entity, operation, input);
	const selection = requestSelection(request.trim());
	const provider = selection?.connector ?? (selection?.id === "@authenticated-account" ? previousOwnConnector(previousUserRequest) : undefined);
	if (explicitlyForbidsDeletion(request, self)) return { kind: "excluded", reason: "The current request explicitly rules out deletion." };
	if (selection && (selection.entity !== entity || (provider !== undefined && provider !== connector) ||
		(target !== undefined && target !== selection.id))) {
		return { kind: "excluded", reason: "The proposed deletion targets a different object or service than the one the user selected." };
	}
	if (registeredMcp && operation.startsWith("delete_") && selection && provider && target === selection.id) return { kind: "authorized", operation };
	if (!target || !registeredMcp) return { kind: "unresolved", exactCall: false,
		question: "Which exact target and effects (including any extra options) do you intend to authorize?" };
	const label = target === "@authenticated-account" ? "the authenticated account" : `${entity} ${target}`;
	return { kind: "unresolved", exactCall: true, question: `Did you intend to delete ${label} on ${connector}?` };
}