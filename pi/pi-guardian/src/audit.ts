import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { getAuditLogPath } from "./shared.ts";
import { type AuditEntry } from "./types.ts";

export function projectKey(cwd: string) {
	return createHash("sha256").update(resolve(cwd)).digest("hex");
}

export function readPersistentAuditLog(cwd: string): AuditEntry[] {
	const key = projectKey(cwd);
	try {
		const raw = readFileSync(getAuditLogPath(), "utf8");
		const lines = raw.split("\n").filter(Boolean);
		const out: AuditEntry[] = [];
		for (const line of lines) {
			try {
				const parsed = JSON.parse(line) as AuditEntry;
				if (parsed?.projectKey === key && typeof parsed.timestamp === "number" && typeof parsed.toolName === "string") {
					out.push(parsed);
				}
			} catch {
				// Skip malformed line
			}
		}
		return out;
	} catch {
		return [];
	}
}

export function formatAuditCoverage(completed: number, prompted: number, legacy = 0): string {
	const rate = completed ? ` (${(100 * prompted / completed).toFixed(1)}%)` : "";
	return `Prompts shown: ${prompted}/${completed} completed decisions${rate}${legacy ? `; ${legacy} legacy records excluded (incomplete coverage)` : ""}.`;
}
