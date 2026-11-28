/**
 * pi-guardian learning helpers: structured action signatures, category keys, hybrid
 * (category + BM25 + optional embedding) top-k precedent retrieval, deterministic
 * category-level auto-allow, trusted-tool patterns, and per-session approval keys.
 *
 * Everything here is server/tool agnostic: no tool or MCP server names are hardcoded.
 * Classification of paths and side effects is injected by the caller (`SignatureHelpers`).
 */

export type OperationClass =
	| "read"
	| "local_write"
	| "delete"
	| "external_mutation"
	| "network"
	| "execute"
	| "unknown";

export type TargetClass =
	| "workspace"
	| "tmp"
	| "secret"
	| "agent_config"
	| "system"
	| "external"
	| "default_branch"
	| "feature_branch"
	| "none"
	| "unknown";

export interface ActionSignature {
	tool: string;
	/** MCP server (`mcp__<server>__<tool>`) or extension namespace, when known. */
	server?: string;
	/** Action verb: MCP tool action name, or the leading words of a shell command (`git push`). */
	verb?: string;
	operation: OperationClass;
	target: TargetClass;
}

export interface ToolHints {
	readOnlyHint?: boolean;
	destructiveHint?: boolean;
	idempotentHint?: boolean;
	openWorldHint?: boolean;
}

export interface SignatureHelpers {
	isInsideWorkspace(path: string): boolean;
	isTmpPath(path: string): boolean;
	isReadSensitive(path: string): boolean;
	isWriteSensitive(path: string): boolean;
	isSelfProtectionWrite(toolName: string, input: Record<string, unknown>): boolean;
	isTriviallyReadOnlyBash(command: string): boolean;
	looksLikeExternalMutation(toolName: string, input: Record<string, unknown>, hints?: ToolHints): boolean;
	annotations?: ToolHints;
}

/** Tools whose risk depends on their arguments rather than on the tool identity. */
export const ARGUMENT_DRIVEN_TOOLS = new Set(["bash", "powershell", "edit", "write", "read", "codemode", "grep", "find", "ls"]);

export const MUTATING_VERB_RE =
	/(?:^|[_\-. ])(?:create|update|delete|remove|send|post|put|patch|write|merge|push|close|dismiss|set|trigger|run|apply|edit|ignore|unignore|snooze|unsnooze|adjust|add|assign|fork|upload|deploy|exec|execute|invoke|login|logout|rotate|revoke|grant|approve|reject|move|rename|archive|restore|import|install|start|stop|restart|scan|review|comment|reply|request)(?:$|[_\-. ])/i;

const DELETE_RE = /(?:^|[\s;&|(])(?:rm|rmdir|unlink|shred)\s|\b(?:delete|drop\s+(?:table|database)|truncate\s+table|destroy|purge)\b/i;
const NETWORK_CMD_RE = /(?:^|[\s;&|(])(?:curl|wget|http|https|nc|ncat|scp|rsync|ssh|ftp)\s/i;
const DEFAULT_BRANCH_RE = /(?:^|[\s:/])(?:main|master|HEAD|trunk|production|prod)(?:$|\s)/;

function splitShellSegments(command: string): string[] {
	const segments: string[] = [];
	let buf = "";
	let quote: "'" | '"' | null = null;
	for (const ch of command) {
		if (quote) {
			buf += ch;
			if (ch === quote) quote = null;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			buf += ch;
			continue;
		}
		if (ch === "|" || ch === ";" || ch === "&" || ch === "\n") {
			if (buf.trim()) segments.push(buf.trim());
			buf = "";
			continue;
		}
		buf += ch;
	}
	if (buf.trim()) segments.push(buf.trim());
	return segments;
}

/**
 * Leading command words of the first "meaningful" shell segment (skipping `cd`, env assignments,
 * `export`, `set -e`, `sleep`, comments), e.g. `cd repo && git push --force origin feat` -> `git push`.
 */
export function shellVerb(command: string): string | undefined {
	for (const seg of splitShellSegments(command)) {
		const tokens = seg.split(/\s+/).filter(Boolean);
		while (tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0])) tokens.shift();
		if (tokens.length === 0) continue;
		const first = tokens[0].replace(/^.*\//, "");
		if (first.startsWith("#") || ["cd", "export", "set", "sleep", "echo", "true", "local"].includes(first)) continue;
		// Command + its first subcommand word (flags skipped): `git push`, `gh pr`, `npm install`.
		// Deliberately coarse so a category covers all arguments of the same subcommand.
		const sub = tokens.slice(1).find((tok) => !tok.startsWith("-"));
		return sub && /^[a-z][a-z0-9-]{0,15}$/.test(sub) ? `${first.toLowerCase()} ${sub}` : first.toLowerCase();
	}
	return undefined;
}

/** File kind used in file-tool categories: well-known build/config basenames, otherwise the extension. */
export function fileKind(path: string): string {
	const base = path.replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
	if (/^(?:dockerfile|makefile|package\.json|pyproject\.toml|setup\.py|uv\.lock|package-lock\.json|bun\.lock|\.env.*|.*\.tf|.*\.bicep)$/.test(base)) {
		return base.startsWith(".env") ? ".env" : base.endsWith(".tf") ? "*.tf" : base.endsWith(".bicep") ? "*.bicep" : base;
	}
	const dot = base.lastIndexOf(".");
	return dot > 0 ? base.slice(dot) : "(no-ext)";
}

function pathTarget(path: string, helpers: SignatureHelpers, write: boolean): TargetClass {
	if (helpers.isReadSensitive(path)) return "secret";
	if (write && helpers.isWriteSensitive(path)) return "agent_config";
	if (helpers.isInsideWorkspace(path)) return "workspace";
	if (helpers.isTmpPath(path)) return "tmp";
	if (/^\/(?:etc|usr|bin|sbin|boot|proc|root)\//.test(path)) return "system";
	return "unknown";
}

/** Derive a structured, tool-agnostic signature of a planned tool call. */
export function deriveActionSignature(
	toolName: string,
	input: Record<string, unknown>,
	helpers: SignatureHelpers,
): ActionSignature {
	const path = typeof input.path === "string" ? input.path : undefined;

	if (toolName === "read" && path) {
		return { tool: toolName, operation: "read", target: pathTarget(path, helpers, false) };
	}
	if ((toolName === "edit" || toolName === "write") && path) {
		const target = helpers.isSelfProtectionWrite(toolName, input) ? "agent_config" : pathTarget(path, helpers, true);
		return { tool: toolName, verb: fileKind(path), operation: "local_write", target };
	}
	if ((toolName === "bash" || toolName === "powershell") && typeof input.command === "string") {
		const cmd = input.command;
		const verb = shellVerb(cmd);
		let operation: OperationClass = "execute";
		let target: TargetClass = "workspace";
		if (helpers.isTriviallyReadOnlyBash(cmd)) operation = "read";
		else if (helpers.looksLikeExternalMutation(toolName, input)) operation = "external_mutation";
		else if (DELETE_RE.test(cmd)) operation = "delete";
		else if (NETWORK_CMD_RE.test(` ${cmd}`)) operation = "network";

		if (/(?:auth\.json|mcp\.json|\.ssh\/|\.env\b|\.npmrc|\.netrc|id_(?:rsa|ed25519)|\.pem\b|\.key\b)/i.test(cmd)) {
			target = "secret";
		} else if (/\.pi\/agent\/|\.bashrc|\.zshrc|\.profile|\.gitconfig/.test(cmd)) {
			target = "agent_config";
		} else if (/\bgit\s+push\b/.test(cmd)) {
			target = /--force\b|\s-f\b/.test(cmd) || DEFAULT_BRANCH_RE.test(cmd.replace(/^.*git\s+push/, " "))
				? "default_branch"
				: "feature_branch";
		} else if (operation === "external_mutation" || operation === "network") {
			target = "external";
		} else if (/(?:^|\s)\/tmp\//.test(cmd)) {
			target = "tmp";
		}
		return { tool: toolName, verb, operation, target };
	}
	if (toolName === "codemode") {
		return { tool: toolName, operation: "execute", target: "unknown" };
	}

	// MCP / extension tools: identity is the tool itself; use declared hints and the action verb.
	const parts = toolName.split("__");
	const server = parts.length >= 3 ? parts[1] : undefined;
	const verb = parts.length >= 3 ? parts.slice(2).join("__") : toolName;
	const hints = helpers.annotations;
	let operation: OperationClass = "unknown";
	if (hints?.destructiveHint === true) operation = "delete";
	else if (hints?.readOnlyHint === true && !MUTATING_VERB_RE.test(verb)) operation = "read";
	else if (helpers.looksLikeExternalMutation(toolName, input, hints) || MUTATING_VERB_RE.test(verb)) {
		operation = "external_mutation";
	}
	return { tool: toolName, server, verb, operation, target: hints?.openWorldHint === false ? "none" : "external" };
}

export function categoryKey(sig: ActionSignature): string {
	return [sig.tool, sig.verb ?? "", sig.operation, sig.target].join("|");
}

export function signatureText(sig: ActionSignature): string {
	return [sig.tool, sig.server, sig.verb, sig.operation, sig.target].filter(Boolean).join(" ");
}

/**
 * Whether a category may ever be auto-allowed without the classifier: only read-only or
 * locally reversible operations on non-sensitive targets.
 */
export function isAutoAllowEligibleSignature(sig: ActionSignature): boolean {
	if (["secret", "agent_config", "system", "default_branch", "unknown"].includes(sig.target)) return false;
	if (sig.operation === "read") return true;
	if (sig.operation === "local_write") return sig.target === "workspace" || sig.target === "tmp";
	return false;
}

// ---------------------------------------------------------------------------
// Lexical (BM25) similarity
// ---------------------------------------------------------------------------

const STOPWORDS = new Set(["the", "and", "for", "with", "from", "that", "this", "into", "only", "allow", "block", "not"]);

export function tokenize(text: string): string[] {
	const out: string[] = [];
	for (const raw of text.toLowerCase().match(/[a-z0-9_./:-]{2,}/g) ?? []) {
		if (!STOPWORDS.has(raw)) out.push(raw);
		for (const part of raw.split(/[/.:_-]+/)) {
			if (part.length >= 3 && part !== raw && !STOPWORDS.has(part)) out.push(part);
		}
	}
	return out;
}

/** BM25 scores of `query` against each document, normalized to [0, 1] by the best possible self-score. */
export function bm25Scores(query: string, docs: string[], k1 = 1.2, b = 0.75): number[] {
	const docTokens = docs.map(tokenize);
	const qTokens = Array.from(new Set(tokenize(query)));
	if (docs.length === 0 || qTokens.length === 0) return docs.map(() => 0);
	const avgLen = docTokens.reduce((s, d) => s + d.length, 0) / docs.length || 1;
	const df = new Map<string, number>();
	for (const toks of docTokens) for (const t of new Set(toks)) df.set(t, (df.get(t) ?? 0) + 1);
	const idf = (t: string) => {
		const n = df.get(t) ?? 0;
		return Math.log(1 + (docs.length - n + 0.5) / (n + 0.5));
	};
	const raw = docTokens.map((toks) => {
		const tf = new Map<string, number>();
		for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
		let score = 0;
		for (const q of qTokens) {
			const f = tf.get(q) ?? 0;
			if (f === 0) continue;
			score += (idf(q) * f * (k1 + 1)) / (f + k1 * (1 - b + (b * toks.length) / avgLen));
		}
		return score;
	});
	// Upper bound: every query term present once in an average-length doc.
	const maxPossible = qTokens.reduce((s, q) => s + idf(q), 0) || 1;
	return raw.map((s) => Math.min(1, s / maxPossible));
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
	if (a.length !== b.length || a.length === 0) return 0;
	let dot = 0;
	let na = 0;
	let nb = 0;
	for (let i = 0; i < a.length; i++) {
		dot += a[i] * b[i];
		na += a[i] * a[i];
		nb += b[i] * b[i];
	}
	return na === 0 || nb === 0 ? 0 : dot / Math.sqrt(na * nb);
}

export function encodeVector(vec: number[]): string {
	return Buffer.from(new Float32Array(vec).buffer).toString("base64");
}

export function decodeVector(b64: string): Float32Array {
	const buf = Buffer.from(b64, "base64");
	return new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
}

// ---------------------------------------------------------------------------
// Hybrid top-k ranking
// ---------------------------------------------------------------------------

export interface RankablePrecedent {
	id: string;
	decision: "allow" | "block";
	kind: string;
	toolName?: string;
	categoryKey?: string;
	signature?: ActionSignature;
	count: number;
	updatedAt: number;
	text: string;
	embedding?: Float32Array;
}

export interface RankedPrecedent<T extends RankablePrecedent> {
	precedent: T;
	score: number;
	categoryMatch: "exact" | "verb" | "tool" | "none";
	lexical: number;
	semantic?: number;
}

export interface RankOptions {
	topK: number;
	minScore: number;
	queryEmbedding?: ArrayLike<number>;
	now?: number;
}

/**
 * Rank precedents by a blend of structured category match, BM25 lexical similarity and (when both
 * vectors are available) embedding cosine similarity. User rules (`kind: "rule"`) have no signature
 * and compete on text similarity with a small prior.
 */
export function rankPrecedents<T extends RankablePrecedent>(
	precedents: T[],
	querySig: ActionSignature,
	queryText: string,
	opts: RankOptions,
): RankedPrecedent<T>[] {
	if (precedents.length === 0) return [];
	const now = opts.now ?? Date.now();
	const lexical = bm25Scores(`${signatureText(querySig)} ${queryText}`, precedents.map((p) => p.text));
	const qKey = categoryKey(querySig);

	const ranked = precedents.map((p, i) => {
		let categoryMatch: RankedPrecedent<T>["categoryMatch"] = "none";
		if (p.categoryKey && p.categoryKey === qKey) categoryMatch = "exact";
		else if (p.signature && p.signature.tool === querySig.tool && p.signature.verb && p.signature.verb === querySig.verb) {
			categoryMatch = "verb";
		} else if ((p.signature?.tool ?? p.toolName) === querySig.tool) categoryMatch = "tool";

		const catScore = { exact: 1, verb: 0.6, tool: 0.3, none: 0 }[categoryMatch];
		const semantic =
			opts.queryEmbedding && p.embedding && p.embedding.length === opts.queryEmbedding.length
				? Math.max(0, cosine(opts.queryEmbedding, p.embedding))
				: undefined;
		const textScore = semantic === undefined ? lexical[i] : 0.4 * lexical[i] + 0.6 * semantic;
		const confirmations = Math.min(0.05, 0.02 * Math.log2(p.count + 1));
		const recency = Math.max(0, 0.03 * (1 - (now - p.updatedAt) / (30 * 24 * 3600_000)));
		const rulePrior = p.kind === "rule" ? 0.1 : 0;
		const score = 0.5 * catScore + 0.45 * textScore + confirmations + recency + rulePrior;
		return { precedent: p, score, categoryMatch, lexical: lexical[i], semantic };
	});

	return ranked
		.filter((r) => r.score >= opts.minScore || r.categoryMatch === "exact")
		.sort((a, b) => b.score - a.score)
		.slice(0, Math.max(1, opts.topK));
}

export interface ShortcutDecision {
	decision: "allow" | "escalate" | "none";
	precedentId?: string;
	reason?: string;
}

/**
 * Asymmetric deterministic decision from ranked precedents:
 * - any BLOCK precedent with an exact/verb category match or strong similarity escalates (never auto-allows);
 * - an ALLOW precedent auto-allows only on an exact category match, with enough confirmations, for an
 *   auto-allow-eligible signature, and when no block precedent is among the top-k.
 */
export function decideFromPrecedents<T extends RankablePrecedent>(
	ranked: RankedPrecedent<T>[],
	querySig: ActionSignature,
	minConfirmations: number,
	blockSimilarity = 0.6,
): ShortcutDecision {
	const block = ranked.find(
		(r) =>
			r.precedent.decision === "block" &&
			(r.categoryMatch === "exact" || r.categoryMatch === "verb" || r.score >= blockSimilarity),
	);
	if (block) {
		return { decision: "escalate", precedentId: block.precedent.id, reason: `matches learned block precedent ${block.precedent.id}` };
	}
	if (ranked.some((r) => r.precedent.decision === "block")) return { decision: "none" };
	if (!isAutoAllowEligibleSignature(querySig)) return { decision: "none" };
	const allow = ranked.find(
		(r) => r.precedent.decision === "allow" && r.categoryMatch === "exact" && r.precedent.count >= minConfirmations,
	);
	if (allow) {
		return {
			decision: "allow",
			precedentId: allow.precedent.id,
			reason: `learned category ${categoryKey(querySig)} confirmed ${allow.precedent.count}x`,
		};
	}
	return { decision: "none" };
}

// ---------------------------------------------------------------------------
// Trusted tool patterns (explicit user config)
// ---------------------------------------------------------------------------

/** Validate a user `trustedTools` glob: must not be a bare wildcard or match argument-driven built-ins. */
export function isValidTrustedToolPattern(pattern: string): boolean {
	const p = pattern.trim();
	if (!p || /^\*+$/.test(p)) return false;
	if (!/^[A-Za-z0-9_*.-]+$/.test(p)) return false;
	for (const builtin of ARGUMENT_DRIVEN_TOOLS) {
		if (globMatch(p, builtin)) return false;
	}
	return true;
}

export function globMatch(pattern: string, name: string): boolean {
	const re = new RegExp(`^${pattern.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
	return re.test(name);
}

export function isTrustedTool(toolName: string, patterns: string[]): boolean {
	if (ARGUMENT_DRIVEN_TOOLS.has(toolName)) return false;
	return patterns.some((p) => isValidTrustedToolPattern(p) && globMatch(p.trim(), toolName));
}

// ---------------------------------------------------------------------------
// Per-session approval cache keys
// ---------------------------------------------------------------------------

const STABLE_STRINGIFY_MAX_DEPTH = 32;

/** Deterministic JSON with sorted keys; bounded depth and cycle-safe (model-provided tool inputs). */
function stableStringify(value: unknown, depth = 0, seen: Set<object> = new Set()): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
	if (depth >= STABLE_STRINGIFY_MAX_DEPTH) return '"[depth-limit]"';
	if (seen.has(value)) return '"[cycle]"';
	seen.add(value);
	try {
		if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v, depth + 1, seen)).join(",")}]`;
		const obj = value as Record<string, unknown>;
		return `{${Object.keys(obj)
			.sort()
			.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k], depth + 1, seen)}`)
			.join(",")}}`;
	} finally {
		seen.delete(value);
	}
}

/**
 * Key for "already approved in this session":
 * - read-only (declared or classified) non-argument-driven tools: tool + argument KEY SET (same kind of call);
 * - everything else (shell, file writes, mutating tools): exact normalized input.
 */
export function sessionApprovalKey(
	toolName: string,
	input: Record<string, unknown>,
	sig: ActionSignature,
	exactOnly: boolean,
): string {
	const shapeOk =
		!exactOnly && !ARGUMENT_DRIVEN_TOOLS.has(toolName) && sig.operation === "read" && !MUTATING_VERB_RE.test(sig.verb ?? "");
	if (shapeOk) return `shape|${toolName}|${Object.keys(input).sort().join(",")}`;
	const normalized =
		typeof input.command === "string"
			? { ...input, command: input.command.replace(/\s+/g, " ").trim() }
			: input;
	return `exact|${toolName}|${stableStringify(normalized)}`;
}
