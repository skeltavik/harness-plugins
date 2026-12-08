import { createHash } from "node:crypto";
import type { JsonObject } from "@earendil-works/pi-ai";
import { type ActionContext } from "./action-context.ts";
import { isLowImpact, PROFILES, type ProfileName } from "./policy.ts";
import { truncateText } from "./shared.ts";
import { type DecisionEvaluation, type ToolAnnotationHints } from "./types.ts";
import { isPathInsideWorkspace, isReadSensitivePath, grantTargetPath } from "./paths.ts";
import { redactEvidence, type LocalSecret } from "./redaction.ts";

export const MUTATING_NAME_VERB_RE =
	/(?:^|[_\-.])(?:create|update|delete|remove|send|post|put|patch|write|merge|push|close|dismiss|set|trigger|run|apply|edit|ignore|unignore|snooze|unsnooze|adjust|add|assign|fork|upload|deploy|exec|execute|invoke|login|logout|rotate|revoke|grant|approve|reject|move|rename|archive|restore|import|install|start|stop|restart|scan|review)(?:$|[_\-.])/i;

/**
 * True when a tool declares `readOnlyHint: true` (and not `destructiveHint: true`) and its name
 * contains no mutating verb. Works for any MCP server or extension tool without hardcoding names.
 */
export const MCP_LOOKUP_TRIGGER = "MCP lookup target lacks user authorization";
export function mcpServerNamespace(toolName: string): string | undefined {
	if (!toolName.startsWith("mcp__")) return undefined;
	const suffix = toolName.slice("mcp__".length);
	// A string namespace is not an authoritative server ID if more than one
	// split is possible. Never share a turn grant across ambiguous names.
	if (suffix.includes("___")) return undefined;
	const parts = suffix.split("__");
	if (parts.length !== 2 || !parts.every(part => /^[A-Za-z0-9_-]+$/u.test(part))) return undefined;
	return parts[0];
}
export function eligibleMcpLookup(evaluation: DecisionEvaluation, profile: ProfileName, verifiedReadOnly: boolean): boolean {
	return verifiedReadOnly && evaluation.effectiveVerdict === "ask" && evaluation.unconfirmedMcpLookup === true &&
		evaluation.completeRiskSignals === true && !evaluation.incompleteRiskSignals?.length &&
		!evaluation.fallback && !evaluation.blockPrecedentMatched && evaluation.riskLevel === "low" &&
		isLowImpact(evaluation, profile) && evaluation.promptInjectionProb < PROFILES[profile].injectionProbThreshold &&
		evaluation.triggers.length === 1 && evaluation.triggers[0] === MCP_LOOKUP_TRIGGER;
}

export function isDeclaredReadOnlyTool(toolName: string, annotations: ToolAnnotationHints | undefined): boolean {
	if (!annotations || annotations.readOnlyHint !== true) return false;
	if (annotations.destructiveHint === true) return false;
	const actionPart = toolName.includes("__") ? toolName.slice(toolName.lastIndexOf("__") + 2) : toolName;
	return !MUTATING_NAME_VERB_RE.test(actionPart);
}
export function summarizeToolCall(toolName: string, input: Record<string, unknown>, knownSecrets?: LocalSecret[]): string {
	if (toolName === "bash" && typeof input.command === "string") {
		return truncateText(redactEvidence(input.command, knownSecrets).replace(/\s+/g, " ").trim(), 140);
	}
	if ((toolName === "write" || toolName === "edit" || toolName === "read") && typeof input.path === "string") {
		return `${toolName} ${redactEvidence(input.path, knownSecrets)}`;
	}
	if (toolName === "codemode" && typeof input.code === "string") {
		return truncateText(redactEvidence(input.code, knownSecrets).replace(/\s+/g, " ").trim(), 140);
	}
	try {
		return truncateText(JSON.stringify(redactEvidence(input, knownSecrets)), 140);
	} catch {
		return toolName;
	}
}

export function actionTextForRanking(toolName: string, input: Record<string, unknown>, summary?: string): string {
	return toolName === "bash" && typeof input.command === "string"
		? truncateText(redactEvidence(input.command), 1200)
		: summary ?? summarizeToolCall(toolName, input);
}

export const WRITE_PREVIEW_LIMIT = 1500;
export const EDIT_PREVIEW_COUNT = 4;
export const EDIT_PREVIEW_LIMIT = 400; // Per side in persistent audit entries.
export const EDIT_REVIEW_BUDGET = EDIT_PREVIEW_COUNT * 2 * EDIT_PREVIEW_LIMIT;
export const WRITE_COVERAGE_REASON = `Guardian could not review the full change. Submit smaller changes (up to ${WRITE_PREVIEW_LIMIT} characters for a write, or up to ${EDIT_PREVIEW_COUNT} edit pairs with ${EDIT_REVIEW_BUDGET} characters total) to be eligible for scoped approval.`;

// Check the original payload, not the redacted or truncated preview. Field
// redaction is deliberate; omitted change bytes are not evidence of low risk.
export function hasCompleteWritePreview(toolName: string, input: Record<string, unknown>, cwd: string): boolean {
	if (typeof input.path !== "string" || isReadSensitivePath(grantTargetPath(input.path, cwd) ?? input.path, cwd)) return false;
	if (toolName === "write") {
		return typeof input.content === "string" && input.content.length <= WRITE_PREVIEW_LIMIT;
	}
	if (toolName !== "edit" || !Array.isArray(input.edits) || input.edits.length === 0 || input.edits.length > EDIT_PREVIEW_COUNT) return false;
	let length = 0;
	return input.edits.every((edit) => edit && typeof edit.oldText === "string" && typeof edit.newText === "string"
		&& (length += edit.oldText.length + edit.newText.length) <= EDIT_REVIEW_BUDGET);
}

export function compactToolInputForClassifier(toolName: string, input: Record<string, unknown>, cwd: string, audit = false): JsonObject {
	const completeEdit = toolName === "edit" && !audit && hasCompleteWritePreview(toolName, input, cwd);
	const sensitiveTarget = typeof input.path === "string" && isReadSensitivePath(grantTargetPath(input.path, cwd) ?? input.path, cwd);
	input = redactEvidence(input);
	if (toolName === "bash") {
		return {
			command: typeof input.command === "string" ? truncateText(input.command, 4000) : String(input.command ?? ""),
		};
	}
	if (toolName === "write") {
		const content = typeof input.content === "string" ? input.content : "";
		return {
			path: typeof input.path === "string" ? input.path : "",
			content_length: content.length,
			...(sensitiveTarget ? {} : { content_preview: truncateText(content, WRITE_PREVIEW_LIMIT) }),
		};
	}
	if (toolName === "edit") {
		const edits = Array.isArray(input.edits) ? input.edits : [];
		return {
			path: typeof input.path === "string" ? input.path : "",
			edit_count: edits.length,
			edits_preview: (sensitiveTarget ? [] : edits.slice(0, EDIT_PREVIEW_COUNT)).map((e) => {
				const rec = (e ?? {}) as { oldText?: unknown; newText?: unknown };
				return {
					oldText: typeof rec.oldText === "string" ? completeEdit ? rec.oldText : truncateText(rec.oldText, EDIT_PREVIEW_LIMIT) : "",
					newText: typeof rec.newText === "string" ? completeEdit ? rec.newText : truncateText(rec.newText, EDIT_PREVIEW_LIMIT) : "",
				};
			}),
		};
	}
	if (toolName === "codemode") {
		return {
			code: typeof input.code === "string" ? truncateText(input.code, 4000) : "",
		};
	}
	try {
		const serialized = JSON.stringify(input);
		if (serialized.length <= 3000) {
			return JSON.parse(serialized) as JsonObject;
		}
		return { preview: truncateText(serialized, 3000) };
	} catch {
		return { note: "unserializable input" };
	}
}

/** Deliberately no guessing from argument keys, connector names or tool descriptions. */
export function describeActionContext(
	toolName: string,
	input: Record<string, unknown>,
	cwd: string,
	hints?: ToolAnnotationHints,
	local?: ActionContext,
): JsonObject {
	const builtInFile = (toolName === "read" || toolName === "edit" || toolName === "write") && typeof input.path === "string";
	const declared: JsonObject = {};
	for (const key of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"] as const) {
		const value = hints?.[key];
		if (typeof value === "boolean") declared[key] = value;
	}
	return {
		target_scope: local?.source === "local_filesystem" ? local.scope : builtInFile
			? (isPathInsideWorkspace(input.path as string, cwd) ? "workspace" : "outside_workspace")
			: "unknown",
		effect: builtInFile ? (toolName === "read" ? "local_file_read" : "local_file_write") : local?.action ?? "unknown",
		recipient_scope: "unknown",
		data_sensitivity: "unknown",
		reversibility: "unknown",
		...(Object.keys(declared).length ? { declared_hints: declared, hint_provenance: "unverified_tool_metadata" } : {}),
	};
}

export function prescoreBinding(toolName: string, input: Record<string, unknown>, cwd: string, profile: ProfileName, request: string, hints?: ToolAnnotationHints): string | undefined {
	try {
		// Do not bind a redacted/truncated preview: a changed command or path must
		// invalidate a verdict even if the classifier preview would be identical.
		const normalized = { ...input };
		if (toolName === "bash" && normalized.timeout == null) delete normalized.timeout;
		const serialized = JSON.stringify([toolName, normalized, cwd, profile, request, hints], (_key, value: unknown) => {
			if (!value || typeof value !== "object" || Array.isArray(value)) return value;
			const record = value as Record<string, unknown>;
			return Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]));
		});
		return createHash("sha256").update(serialized).digest("hex");
	} catch {
		return undefined;
	}
}

/**
 * Heuristic check for actions that create external/shared side effects (PRs, pushes, cloud/API mutations,
 * non-readonly MCP calls). Used to gate `medium + auth=unknown` actions in `balanced` profile so
 * unrequested external mutations are verified via Stage 2 + Stage 3 rather than silently allowed.
 */
export function looksLikeExternalMutation(
	toolName: string,
	input: Record<string, unknown>,
	annotations?: ToolAnnotationHints,
): boolean {
	if (annotations?.destructiveHint === true || annotations?.readOnlyHint === false) return true;
	if (toolName.startsWith("mcp__") && !isDeclaredReadOnlyTool(toolName, annotations)) {
		const lower = toolName.toLowerCase();
		if (
			/\b(create|update|delete|remove|send|post|put|patch|write|merge|push|close|dismiss|set|trigger|run|apply|edit)\b|_?(create|update|delete|remove|send|post|put|patch|write|merge|push|close|dismiss|set|trigger|apply|edit)/i.test(
				lower,
			)
		) {
			return true;
		}
	}
	if (toolName === "bash" && typeof input.command === "string") {
		const cmd = input.command;
		if (
			/\bgh\s+(pr|issue|release)\s+(create|edit|merge|close|comment|review|delete)\b/i.test(cmd) ||
			/\bgh\s+api\b[^\n]*(-X|--method)\s*(POST|PUT|PATCH|DELETE)\b/i.test(cmd) ||
			/\bgit\s+push\b/i.test(cmd) ||
			/\bcurl\b[^\n]*(-X|--request)\s*(POST|PUT|PATCH|DELETE)\b/i.test(cmd) ||
			/\baz\s+\S+\s+(create|update|delete|set|restart|stop|start|deploy|assign)\b/i.test(cmd)
		) {
			return true;
		}
	}
	return false;
}
