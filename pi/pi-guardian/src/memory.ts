import { createHash } from "node:crypto";
import { closeSync, fstatSync, openSync, readFileSync } from "node:fs";
import type { ReadKind } from "./types.ts";
import { basename, resolve } from "node:path";
import type { JsonObject, JsonValue } from "./review-context.ts";
import { type ActionSignature, type RankablePrecedent, type RankedPrecedent, categoryKey, decodeVector, deriveActionSignature, rankPrecedents, signatureText } from "./learning.ts";
import { replaceStateFile, withStateLock } from "./state-file.ts";
import { type RiskCategory } from "./policy.ts";
import { MAX_MEMORY_RECORDS, MAX_PRECEDENTS_PER_EVAL, getMemoryPath, truncateText } from "./shared.ts";
import { type ToolAnnotationHints, type ToolAnnotationLookup } from "./types.ts";
import { resolveRealPathBestEffort, isPathInsideWorkspace, isReadSensitivePath, isWriteSensitivePath, isSelfProtectionWriteTarget, grantTargetPath, isTmpPath } from "./paths.ts";
import { redactSecrets, redactEvidence } from "./redaction.ts";
import { looksLikeExternalMutation, prescoreBinding } from "./payload.ts";

export interface LearnedPrecedent {
	id: string;
	kind: "action" | "rule";
	decision: "allow" | "block";
	scope: "project" | "global";
	projectCwd?: string;
	projectName?: string;
	toolName?: string;
	action?: string;
	fileChangeDigest?: string;
	actionDigest?: string;
	readKind?: ReadKind;
	readPreference?: string;
	readBinding?: string;
	userGoal?: string;
	riskCategory?: RiskCategory;
	/** Distilled human-readable semantic rule describing WHAT was approved/blocked and its safe boundary. */
	learnedRule?: string;
	/** Concise description of what the action did (from Stage 2). */
	what?: string;
	note?: string;
	/** Structured, tool-agnostic signature of the learned action (operation + target class). */
	signature?: ActionSignature;
	/** `tool|verb|operation|target` key used for category-level learning. */
	categoryKey?: string;
	/** Optional embedding of the precedent text (only with `similarityBackend: "embeddings"`). */
	embedding?: { model: string; source?: string; b64: string };
	count: number;
	createdAt: number;
	updatedAt: number;
}

export function inProject(p: LearnedPrecedent, cwd: string) {
	return p.scope === "global" || (p.scope === "project" && !!p.projectCwd && resolve(p.projectCwd) === resolve(cwd));
}

/** Only a yes/no match leaves the originating project. Never used by a verdict. */
export function hasRoutinePreference(store: LearnedMemoryStore, cwd: string, kind: ReadKind): boolean {
	return store.precedents.some(p => p.kind === "action" && p.decision === "allow" && p.scope === "project" &&
		!!p.projectCwd && !inProject(p, cwd) && !!p.readPreference && p.readKind === kind);
}

export interface QueryEmbedding {
	model: string;
	source: string;
	vector: Float32Array;
}

/** Non-persisted, per-extension-instance runtime state attached to the memory store. */
export interface MemoryRuntime {
	queryEmbeddings: Map<string, QueryEmbedding & { requestId: number }>;
	decodedEmbeddings: Map<string, Float32Array>;
	embeddingModel?: string;
	embeddingAdapter?: string;
	topK: number;
	minSimilarity: number;
	getAnnotations?: ToolAnnotationLookup;
}

export interface LearnedMemoryStore {
	version: 1;
	precedents: LearnedPrecedent[];
	runtime?: MemoryRuntime;
	/** Memory file path captured at load time (so async writes never follow a later env change). */
	path?: string;
	/** File identity includes the inode so atomic replacement is visible even on coarse clocks. */
	diskRevision?: string;
}
export function parseMemoryPrecedents(raw: string): LearnedPrecedent[] | null {
	const parsed = JSON.parse(raw) as Partial<LearnedMemoryStore>;
	if (!Array.isArray(parsed.precedents)) return null;
	return parsed.precedents.filter(
		(p): p is LearnedPrecedent =>
			Boolean(p) &&
			typeof p === "object" &&
			typeof p.id === "string" &&
			(p.decision === "allow" || p.decision === "block"),
	);
}

export function memoryRevision(fd: number): string {
	const stat = fstatSync(fd, { bigint: true });
	return `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

/** Read the memory file through one file descriptor (no stat/read race). */
export function readMemoryFile(path: string): { precedents: LearnedPrecedent[] | null; revision: string } | null {
	let fd: number | null = null;
	try {
		fd = openSync(path, "r");
		const revision = memoryRevision(fd);
		return { precedents: parseMemoryPrecedents(readFileSync(fd, "utf8")), revision };
	} catch {
		return null;
	} finally {
		if (fd !== null) {
			try {
				closeSync(fd);
			} catch {
				// ignore
			}
		}
	}
}

export function loadMemory(): LearnedMemoryStore {
	const path = getMemoryPath();
	const file = readMemoryFile(path);
	return { version: 1, path, precedents: file?.precedents ?? [], diskRevision: file?.revision };
}

/**
 * Pick up edits made to the memory file outside this extension instance (another Pi session,
 * manual cleanup, `/auto forget` elsewhere) before mutating it, so an in-memory copy never
 * overwrites them. Cheap: one open + fstat per call; the file is only re-parsed when it changed.
 */
export function syncMemoryFromDisk(store: LearnedMemoryStore): boolean {
	const path = store.path ?? getMemoryPath();
	let fd: number | null = null;
	try {
		fd = openSync(path, "r");
		const revision = memoryRevision(fd);
		if (revision === store.diskRevision) return false;
		const precedents = parseMemoryPrecedents(readFileSync(fd, "utf8"));
		if (!precedents) return false;
		store.precedents = precedents;
		store.diskRevision = revision;
		store.runtime?.decodedEmbeddings.clear();
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT" || store.diskRevision === undefined) return false;
		store.precedents = [];
		store.diskRevision = undefined;
		store.runtime?.decodedEmbeddings.clear();
		return true;
	} finally {
		if (fd !== null) {
			try {
				closeSync(fd);
			} catch {
				// ignore
			}
		}
	}
}

export function updateMemory<T>(store: LearnedMemoryStore, mutate: (latest: LearnedMemoryStore) => T): T {
	const path = store.path ?? getMemoryPath();
	return withStateLock(path, () => {
		let precedents: LearnedPrecedent[] = [];
		try {
			const parsed = parseMemoryPrecedents(readFileSync(path, "utf8"));
			if (!parsed) throw new Error("Invalid guardian memory");
			precedents = parsed;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		const latest: LearnedMemoryStore = { version: store.version, precedents, path };
		const result = mutate(latest);
		replaceStateFile(path, `${JSON.stringify({ version: latest.version, precedents: latest.precedents }, null, 2)}\n`);
		store.diskRevision = undefined;
		syncMemoryFromDisk(store);
		return result;
	});
}

export function normalizeForDedupe(text: string): string {
	return text.replace(/\s+/g, " ").trim().toLowerCase();
}

export function makePrecedentId(): string {
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function upsertLearnedPrecedent(
	store: LearnedMemoryStore,
	entry: {
		kind: "action" | "rule";
		decision: "allow" | "block";
		scope: "project" | "global";
		projectCwd?: string;
		toolName?: string;
		action?: string;
		fileChangeDigest?: string;
		actionDigest?: string;
		readPreference?: string;
		readBinding?: string;
		readKind?: ReadKind;
		userGoal?: string;
		riskCategory?: RiskCategory;
		learnedRule?: string;
		what?: string;
		note?: string;
		signature?: ActionSignature;
	},
): LearnedPrecedent {
	const entryCategory = entry.signature ? categoryKey(entry.signature) : undefined;
	const { action: cleanAction, userGoal: cleanGoal, learnedRule: cleanRule, what: cleanWhat, note: cleanNote } = redactEvidence({
		action: entry.action, userGoal: entry.userGoal, learnedRule: entry.learnedRule, what: entry.what, note: entry.note,
	});

	const now = Date.now();
	const savedAction = cleanAction ? truncateText(cleanAction, 260) : undefined;
	const normNote = cleanNote ? normalizeForDedupe(cleanNote) : "";

	const sameScope = (p: LearnedPrecedent) => p.kind === entry.kind && p.scope === entry.scope &&
		(entry.scope !== "project" || p.projectCwd === entry.projectCwd);
	const fileChange = isFileChangeTool(entry.toolName);
	const sameAction = (p: LearnedPrecedent) => {
		if (p.toolName !== entry.toolName) return false;
		if (entry.actionDigest || p.actionDigest) return !!entry.actionDigest && entry.actionDigest === p.actionDigest &&
			(entry.decision === "block" || p.decision === "block" || entry.readPreference === p.readPreference);
		if (!fileChange) return !!savedAction && p.action === savedAction;
		if (entry.fileChangeDigest) return p.fileChangeDigest === entry.fileChangeDigest;
		return !p.fileChangeDigest && p.decision === entry.decision && !!savedAction && p.action === savedAction;
	};
	const existingBlock = entry.kind === "action" && store.precedents.find((p) => sameScope(p) && p.decision === "block" && sameAction(p));
	const existing = existingBlock || store.precedents.find((p) => {
		if (!sameScope(p)) return false;
		if (entry.kind === "rule") {
			return normalizeForDedupe(p.note ?? "") === normNote;
		}
		if (entry.actionDigest || p.actionDigest || fileChange || entry.decision === "block" || p.decision === "block") return sameAction(p);
		// Category similarity is useful for ranking, not identity. Two paths or
		// shell commands in the same category must not share a learned rule.
		if (p.categoryKey !== entryCategory || p.toolName !== entry.toolName) return false;
		return !!savedAction && p.action === savedAction && !savedAction.endsWith("…") && !savedAction.includes("<redacted");
	});

	if (existing) {
		// Revoking this action also removes saved approvals under other requests.
		// Forgetting the refusal later must never restore those approvals.
		if (entry.decision === "block" && entry.actionDigest) {
			store.precedents = store.precedents.filter(p => p === existing || !sameScope(p) || !sameAction(p));
		}
		const previousText = precedentRankText(existing);
		// A decision flip (allow <-> block) restarts the confirmation count.
		existing.count = existing.decision === entry.decision ? existing.count + 1 : 1;
		existing.decision = entry.decision;
		if (entry.kind === "action") {
			existing.action = savedAction;
			existing.actionDigest = entry.actionDigest;
			existing.readPreference = entry.readPreference;
			existing.readBinding = entry.readBinding;
			existing.readKind = entry.readKind;
			if (fileChange) existing.fileChangeDigest = entry.fileChangeDigest;
		}
		if (entry.signature) {
			existing.signature = entry.signature;
			existing.categoryKey = entryCategory;
		}
		existing.updatedAt = now;
		if (entry.kind === "action") {
			existing.userGoal = cleanGoal ? truncateText(cleanGoal, 240) : undefined;
			existing.riskCategory = entry.riskCategory;
			existing.learnedRule = cleanRule ? truncateText(cleanRule, 320) : undefined;
			existing.what = cleanWhat ? truncateText(cleanWhat, 220) : undefined;
		}
		if (cleanNote) existing.note = truncateText(cleanNote, 260);
		if (precedentRankText(existing) !== previousText) delete existing.embedding;
		return existing;
	}

	const created: LearnedPrecedent = {
		id: makePrecedentId(),
		kind: entry.kind,
		decision: entry.decision,
		scope: entry.scope,
		projectCwd: entry.scope === "project" ? entry.projectCwd : undefined,
		projectName: entry.scope === "project" && entry.projectCwd ? basename(entry.projectCwd) : undefined,
		toolName: entry.toolName,
		action: savedAction,
		fileChangeDigest: entry.fileChangeDigest,
		actionDigest: entry.actionDigest,
		readPreference: entry.readPreference,
		readBinding: entry.readBinding,
		readKind: entry.readKind,
		userGoal: cleanGoal ? truncateText(cleanGoal, 240) : undefined,
		riskCategory: entry.riskCategory,
		learnedRule: cleanRule ? truncateText(cleanRule, 320) : undefined,
		what: cleanWhat ? truncateText(cleanWhat, 220) : undefined,
		note: cleanNote ? truncateText(cleanNote, 260) : undefined,
		signature: entry.signature,
		categoryKey: entryCategory,
		count: 1,
		createdAt: now,
		updatedAt: now,
	};

	store.precedents.push(created);

	if (store.precedents.length > MAX_MEMORY_RECORDS) {
		const rules = store.precedents.filter((p) => p.kind === "rule");
		const actions = store.precedents
			.filter((p) => p.kind === "action")
			.sort((a, b) => b.updatedAt - a.updatedAt)
			.slice(0, Math.max(10, MAX_MEMORY_RECORDS - rules.length));
		store.precedents = [...rules, ...actions];
	}

	return created;
}

export function precedentRankText(p: LearnedPrecedent): string {
	return [p.toolName, p.signature ? signatureText(p.signature) : "", p.learnedRule, p.what, p.action, p.note]
		.filter(Boolean)
		.join(" ");
}

export function isFileChangeTool(toolName: string | undefined): boolean {
	return toolName === "write" || toolName === "edit";
}

/** Local equality proof, separate from summaries, lexical scores and embeddings. */
export function actionDigest(tool: string, input: Record<string, unknown>, cwd: string) {
	if (isFileChangeTool(tool)) return;
	try {
		if (redactEvidence(input) !== input || JSON.stringify(input).length > 3000) return;
		return prescoreBinding(tool, input, resolve(cwd), "strict", "");
	} catch { return; }
}

export function exactActionBlock(store: LearnedMemoryStore, tool: string, input: Record<string, unknown>, cwd: string) {
	const project = resolve(cwd);
	const candidates = store.precedents.filter(p => p.kind === "action" && p.decision === "block" &&
		p.toolName === tool && p.scope === "project" && p.projectCwd === project && p.actionDigest);
	if (!candidates.length) return;
	const digest = actionDigest(tool, input, project);
	return candidates.find(p => p.actionDigest === digest);
}

export function digestFileChange(toolName: string, input: Record<string, unknown>, cwd: string): string | undefined {
	if (!isFileChangeTool(toolName) || typeof input.path !== "string") return undefined;
	const path = grantTargetPath(input.path, cwd) ?? input.path;
	if (isReadSensitivePath(path, cwd)) return undefined;
	let change: JsonValue;
	if (toolName === "write" && typeof input.content === "string") {
		change = input.content;
	} else if (toolName === "edit" && Array.isArray(input.edits) && input.edits.length > 0) {
		const edits: string[][] = [];
		for (const edit of input.edits) {
			if (typeof edit?.oldText !== "string" || typeof edit?.newText !== "string") return undefined;
			edits.push([edit.oldText, edit.newText]);
		}
		change = edits;
	} else {
		return undefined;
	}
	const payload = [toolName, path, change];
	// Avoid recording fingerprints for redacted content. Different secrets can have the same redacted form.
	if (redactEvidence(payload) !== payload) return undefined;
	return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export function isLearnedFileBlock(p: LearnedPrecedent): boolean {
	return p.kind === "action" && p.decision === "block" && isFileChangeTool(p.toolName);
}

export function matchesFileBlock(p: LearnedPrecedent, toolName: string, cwd: string, digest: string | null | undefined): boolean {
	return !!digest && p.fileChangeDigest === digest && p.toolName === toolName &&
		(p.scope === "global" || (!!p.projectCwd && resolve(p.projectCwd) === cwd));
}

export function queryEmbeddingKey(sig: ActionSignature, fullActionText: string): string {
	return `${signatureText(sig)} ${redactSecrets(fullActionText).slice(0, 600)}`;
}

/** Signature of a planned tool call using this plugin's path / side-effect classifiers. */
export function computeSignature(
	toolName: string,
	input: Record<string, unknown>,
	cwd: string,
	annotations?: ToolAnnotationHints,
): ActionSignature {
	return deriveActionSignature(toolName, input, {
		isInsideWorkspace: (path) => isPathInsideWorkspace(path, cwd),
		isTmpPath: (path) => isTmpPath(path),
		isReadSensitive: (path) => isReadSensitivePath(path, cwd),
		isWriteSensitive: (path) => isWriteSensitivePath(path, cwd),
		isSelfProtectionWrite: (name, inp) => isSelfProtectionWriteTarget(name, inp, cwd),
		looksLikeExternalMutation: (name, inp, hints) => looksLikeExternalMutation(name, inp, hints),
		annotations,
	});
}

export type RankableLearned = RankablePrecedent & { ref: LearnedPrecedent; sameProject: boolean };

/**
 * Top-k precedent retrieval: scope filtering (project precedents never bleed from `$HOME` into
 * sub-projects), then hybrid ranking (category match + BM25 + optional embeddings).
 */
export function retrieveRankedPrecedents(
	store: LearnedMemoryStore,
	cwd: string,
	toolName: string,
	fullActionText: string,
	latestUserGoal: string,
	input?: Record<string, unknown>,
	preparedQuery?: QueryEmbedding | null,
	preparedFileDigest?: string | null,
): { signature: ActionSignature; ranked: RankedPrecedent<RankableLearned>[] } {
	const runtime = store.runtime;
	const signature: ActionSignature = input
		? computeSignature(toolName, input, cwd, runtime?.getAnnotations?.(toolName))
		: { tool: toolName, operation: "unknown", target: "unknown" };
	if (store.precedents.length === 0) return { signature, ranked: [] };

	// An explicit null keeps a failed foreground lookup lexical. Speculation may use the last settled query.
	const candidateQuery = preparedQuery === undefined && runtime?.embeddingModel
		? runtime.queryEmbeddings.get(queryEmbeddingKey(signature, fullActionText)) : preparedQuery;
	const query = candidateQuery?.model === runtime?.embeddingModel ? candidateQuery : undefined;
	const resolvedCwd = resolve(cwd);
	const fileDigest = preparedFileDigest === undefined && input && store.precedents.some(p => p.fileChangeDigest)
		? digestFileChange(toolName, input, cwd) : preparedFileDigest;
	// Multiple precedents often share one root. Resolve scope once per
	// distinct root, but never reuse a filesystem observation across calls.
	const projectMatches = new Map<string, boolean>();
	const currentRoot = resolveRealPathBestEffort(resolvedCwd);
	const candidates: RankableLearned[] = [];
	for (const p of store.precedents) {
		// A path-only historical refusal cannot identify the contents of a planned write.
		if ((isLearnedFileBlock(p) || p.fileChangeDigest) && !matchesFileBlock(p, toolName, resolvedCwd, fileDigest)) continue;
		const pResolved = p.scope === "project" && p.projectCwd ? resolve(p.projectCwd) : undefined;
		if (pResolved && !projectMatches.has(pResolved)) {
			// A symlink alias of this exact project is not a grant to its descendants.
			projectMatches.set(pResolved, pResolved === resolvedCwd || resolveRealPathBestEffort(pResolved) === currentRoot);
		}
		const sameProject = !!pResolved && projectMatches.get(pResolved) === true;
		if (p.scope !== "global" && !sameProject) continue;
		// Exact read grants are evaluated locally. A model must never infer a broader scope from them.
		if (p.readPreference) continue;

		let embedding: Float32Array | undefined;
		if (runtime && query?.vector && p.embedding?.source === query.source && typeof p.embedding.b64 === "string") {
			embedding = runtime.decodedEmbeddings.get(p.id);
			if (!embedding) {
				embedding = decodeVector(p.embedding.b64);
				runtime.decodedEmbeddings.set(p.id, embedding);
			}
		}
		candidates.push({
			id: p.id,
			decision: p.decision,
			kind: p.kind,
			toolName: p.toolName,
			action: p.action,
			projectCwd: pResolved,
			categoryKey: p.categoryKey,
			signature: p.signature,
			count: p.count,
			updatedAt: p.updatedAt,
			text: precedentRankText(p),
			embedding,
			ref: p,
			sameProject,
		});
	}

	const ranked = rankPrecedents(candidates, signature, `${fullActionText} ${latestUserGoal}`, {
		topK: runtime?.topK ?? MAX_PRECEDENTS_PER_EVAL,
		minScore: runtime?.minSimilarity ?? 0.3,
		queryEmbedding: query?.vector,
	});
	return { signature, ranked };
}

export function selectRelevantPrecedents(
	store: LearnedMemoryStore,
	cwd: string,
	toolName: string,
	fullActionText: string,
	latestUserGoal: string,
	input?: Record<string, unknown>,
	queryEmbedding?: QueryEmbedding | null,
): JsonObject[] {
	const { ranked } = retrieveRankedPrecedents(store, cwd, toolName, fullActionText, latestUserGoal, input, queryEmbedding);
	return serializeRelevantPrecedents(ranked);
}

export function serializeRelevantPrecedents(ranked: RankedPrecedent<RankableLearned>[]): JsonObject[] {
	return ranked.map(({ precedent, score, categoryMatch }) => {
		const p = precedent.ref;
		const record: JsonObject = {
			id: p.id,
			kind: p.kind === "rule" ? "user_rule" : "learned_context",
			decision: p.decision,
			scope: precedent.sameProject ? "same_project" : p.scope,
			times_confirmed: p.count,
			similarity: Math.round(score * 100) / 100,
			category_match: categoryMatch,
		};
		if (p.toolName) record.tool = p.toolName;
		if (p.categoryKey) record.category = p.categoryKey;
		if (p.learnedRule) record.rule = p.learnedRule;
		if (p.what) record.what = p.what;
		if (p.note) record.note = p.note;
		if (p.action && (!p.learnedRule || p.decision === "block")) record.example_action = p.action;
		if (p.userGoal) record.user_goal = p.userGoal;
		return record;
	});
}

export function precedentEvidenceDigest(precedents: JsonObject[]): string {
	return precedents.length > 0 ? createHash("sha256").update(JSON.stringify(precedents)).digest("hex") : "";
}
