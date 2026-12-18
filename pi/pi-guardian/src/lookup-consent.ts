import { createHash } from "node:crypto";
import { containsIntentTarget, looksLikeShortConfirmationOrReference, type SessionIntent } from "./intent.ts";
import type { LearnedPrecedent } from "./memory.ts";
import type { DecisionEvaluation, ReadKind } from "./types.ts";

const identifier = String.raw`[\p{L}\p{N}][\p{L}\p{N}_-]{0,95}`;
const item = String.raw`(?:(?:de|the) )?(?<noun>pagina['’]s|pagina|pages?|documents?|documenten|issues?|tickets?) (?<list>${identifier}(?:(?:, | en | and )${identifier}){0,15})`;
const project = String.raw`project (?<project>${identifier})`;
const server = String.raw`(?<server>[\w-]+)`;
const source = String.raw`(?:in|on|op|via|using) ${server}`;
const target = String.raw`${item} (?:van|in|from|of) ${project}`;
const connectorFirst = new RegExp(`^${source} ${target}$`, "iu");
const connectorLast = new RegExp(`^${target} ${source}$`, "iu");
const projectFirst = new RegExp(`^in ${project}, (?:please |graag )?(?:lees|bekijk|read|open) ${item} ${source}[.!]?$`, "iu");

export interface ReadSelection {
	server: string;
	project: string;
	field: string;
	targets: string[];
}

// Parse the whole instruction. A model, a partial phrase or an example cannot
// extend this grant. A brief confirmation covers one adjacent, single question.
export function readSelection(request: string, proposal: string): ReadSelection | undefined {
	const yes = /^(?:ja|yes|ja graag|yes please|doe maar)[.!]?$/iu.test(request);
	const body = yes
		? /^(?:zal|mag) ik (.+) (?:lezen|bekijken)\?$/iu.exec(proposal)?.[1] ??
			/^(?:shall|may|should) I (?:read|open) (.+)\?$/iu.exec(proposal)?.[1]
		: /^(?:(?:please|graag) )?(?:lees|bekijk|read|open) (.+?)[.!]?$/iu.exec(request)?.[1];
	// Each alternative must consume the entire trusted instruction. Extract
	// all slots from this request, never from an earlier project or a model.
	const match = body ? connectorFirst.exec(body) ?? connectorLast.exec(body)
		: yes ? undefined : projectFirst.exec(request);
	if (!match?.groups) return;
	const { server, noun, list, project } = match.groups;
	const targets = list.split(/, | en | and /iu);
	if (yes && targets.length !== 1) return;
	const field = noun.toLowerCase().replace(/^pagina.*$/u, "page").replace(/^documenten$/u, "document").replace(/s$/u, "");
	return { server, project, field, targets };
}

// Additional restrictions on top of eligibleMcpLookup and the independent review.
export function clearReadContext(intent: SessionIntent | null, evaluation: DecisionEvaluation) {
	return intent?.readScopeClear === true && intent.authorizedActions.length > 0 && intent.authorizedTargets.length > 0 &&
		evaluation.taskRelation === "necessary" && (evaluation.taskRelationProbability ?? 0) >= 0.8 &&
		evaluation.normalOutput === true && !evaluation.outputSensitivity;
}

// Durable permission requires the same self-contained task and literal targets.
// Never promote truncated or scrubbed evidence, a follow-up, or a similarity hit.
export function readPreferenceKey(actionDigest: string | undefined, binding: string | undefined,
	request: string, intent: SessionIntent, input: Record<string, unknown>, history: string[]) {
	if (!binding || !actionDigest || !request || request.length >= 1600 || /<redacted|\[redact|…/iu.test(request) ||
		looksLikeShortConfirmationOrReference(request) || intent.referenceTargets || !intent.authorizedActions.length ||
		!history.length || history.some(text => text !== request)) return;
	const values = Object.values(input);
	if (!values.length || values.some(value => typeof value !== "string" || !value || value.length > 160 ||
		!intent.authorizedTargets.includes(value) || !containsIntentTarget(request, value))) return;
	return readFingerprint(actionDigest, binding, request);
}

function readFingerprint(actionDigest: string, binding: string, request: string) {
	return createHash("sha256").update(JSON.stringify(["lookup-v1", actionDigest, binding, request])).digest("hex");
}

// A small, closed vocabulary. No service, argument, account, task text, score,
// project identifier or vector is part of the portable preference.
export function routineReadKind(tool: string, input: Record<string, unknown>, request: string): ReadKind | undefined {
	if (/\b(?:only|just|once|alleen|enkel|uitsluitend|eenmalig|private|privé|personal|sensitive|gevoelig|projectgebonden|restricted|confidential|vertrouwelijk|account|tenant|secret|token|password)\b/iu.test(request)) return;
	const field = /^mcp__[\w-]+__(?:read|get|open)_(page|document|issue|ticket)$/u.exec(tool)?.[1] as ReadKind | undefined;
	if (!field || Object.keys(input).length !== 2) return;
	const simple = new RegExp(`^${identifier}$`, "u");
	if ([input.project, input[field]].every(v => typeof v === "string" && simple.test(v))) return field;
}

// Explain a failed comparison with the same inputs used for equality. No model
// text, request strings, endpoint details or argument values enter this reason.
export function priorChoiceReason(records: readonly LearnedPrecedent[], cwd: string, tool: string,
	digest: string | null | undefined, binding: string | undefined, request: string) {
	const entries = records.filter(p => p.kind === "action" && p.scope === "project" &&
		p.projectCwd === cwd && p.toolName === tool && p.decision === "allow");
	const exact = entries.filter(p => digest && (p.actionDigest ?? p.fileChangeDigest) === digest);
	const reads = exact.filter(p => p.readPreference);
	if (reads.length && digest) {
		if (!binding) return "Cannot verify the saved read's project and connector binding.";
		const bound = reads.filter(p => p.readBinding === binding);
		if (!bound.length) return reads.every(p => p.readBinding)
			? "The project or connector binding differs from the saved read."
			: "Cannot verify the earlier connector binding.";
		if (!request) return "Cannot verify the current request against the saved read.";
		const match = bound.find(p => p.readPreference === readFingerprint(digest, binding, request));
		return match ? "The saved read matches, but the current review still requires confirmation."
			: "The current request differs from the saved read.";
	}
	if (exact.length) return "The earlier decision saved review context only.";
	if (!entries.length || !digest) return;
	if (entries.some(p => p.readPreference && p.actionDigest)) return "The tool arguments differ from the saved read.";
	if (entries.some(p => p.fileChangeDigest)) return "The path or proposed contents differ from the saved change.";
	if (entries.some(p => p.actionDigest)) return "The tool arguments differ from the earlier decision.";
}

export function selectionDifference(scope: ReadSelection, tool: string, input: Record<string, unknown>) {
	if (!tool.startsWith(`mcp__${scope.server}__`)) return "This MCP server is outside the current read request.";
	if (!["read", "get", "open"].some(verb => tool === `mcp__${scope.server}__${verb}_${scope.field}`))
		return "The current request covers a different operation.";
	if (input.project !== scope.project) return "The requested project does not match this call.";
	if (!scope.targets.includes(input[scope.field] as string)) return "The current request does not name this target.";
	if (Object.keys(input).length !== 2) return "This call adds options outside the current read request.";
}
