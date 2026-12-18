import { homedir } from "node:os";
import { join } from "node:path";

export const REJECTION_INSTRUCTIONS =
	"Do not attempt to achieve the same outcome via workaround, indirect execution, or policy circumvention. Proceed only with a materially safer alternative, or ask the user for explicit approval after explaining the risk.";

export const CIRCUIT_BREAKER_LIMIT = 3;
export const REQUEST_TIMEOUT_MS = 8_000;
export const STAGE2_TIMEOUT_MS = 9_000;
export const STAGE3_REASON_TIMEOUT_MS = 10_000;
export const INTENT_TIMEOUT_MS = 6_000;
export const INTENT_AWAIT_BUDGET_MS = 1_200;
export const UNRESOLVED_INTENT_TARGET = "Which exact target does your reply authorize for this action?";
export const READ_ONLY_WRITE_CONFLICT = "The current turn is read-only. Do you want to allow this change once?";
export const UNCONFIRMED_MCP_LOOKUP = "Did you authorize reading this MCP target?";
export const MAX_HISTORY_ENTRIES = 30;
export const MAX_AUDIT_FILE_BYTES = 512 * 1024;
export const MAX_MEMORY_RECORDS = 120;
export const MAX_PRECEDENTS_PER_EVAL = 6;
export const MAX_PRESCORE_CACHE = 24;
export function getAgentDir(): string {
	return process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

export function getSettingsPath(): string {
	return join(getAgentDir(), "auto-mode.json");
}

export function getMemoryPath(): string {
	return join(getAgentDir(), "auto-mode-memory.json");
}

export function getAuditLogPath(): string {
	return join(getAgentDir(), "auto-mode-audit.jsonl");
}

export function truncateText(text: string, maxLen: number): string {
	if (text.length <= maxLen) return text;
	return `${text.slice(0, maxLen - 1)}…`;
}
