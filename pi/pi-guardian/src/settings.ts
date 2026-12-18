import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { isValidTrustedToolPattern } from "./learning.ts";
import type { ProfileName } from "./policy.ts";
import { INTENT_TIMEOUT_MS } from "./shared.ts";
import { replaceStateFile, withStateLock } from "./state-file.ts";

export type Stage2ModelSpec = string | readonly string[];

/** Read only the requested model selector, never credentials or unrelated settings. */
export function readHostModelSpec(key: "smallModel" | "embeddingModel"): string | undefined {
	try {
		const host = JSON.parse(readFileSync(join(process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent"), "settings.json"), "utf8"));
		const value: unknown = host?.[key];
		if (typeof value === "string") return value.trim() && value.trim() !== "auto" ? value.trim() : undefined;
		if (value && typeof value === "object" && "provider" in value && typeof value.provider === "string") {
			const model = "id" in value ? value.id : "modelId" in value ? value.modelId : undefined;
			if (typeof model === "string" && model.trim() && value.provider.trim()) return `${value.provider}/${model}`;
		}
	} catch { /* Missing or malformed host settings: do not guess a provider. */ }
}

export function configuredEmbeddingModel(settings: AutoSettings): string | undefined {
	if (settings.similarityBackend !== "embeddings") return;
	return !settings.embeddingModel || settings.embeddingModel === "auto"
		? readHostModelSpec("embeddingModel") : settings.embeddingModel;
}

export function isStage2RouteEntry(value: unknown): value is string {
	return typeof value === "string" && (value === "session" || /^[^/\s]+\/\S+$/u.test(value));
}

export function isIntentTimeout(value: unknown): value is number {
	return typeof value === "number" && Number.isInteger(value) && value >= 1_000 && value <= 30_000;
}

export function formatStage2ModelSpec(spec: Stage2ModelSpec): string {
	return typeof spec === "string" ? spec : spec.join(" → ") || "(empty route)";
}

export interface AutoSettings {
	enabled: boolean;
	/** Fixed runtime policy; other profiles remain available only to offline fixtures. */
	readonly profile: ProfileName;
	hardBlockDeny: boolean;
	/** Stage 1 classifier: `"auto"` or `"<provider>/<modelId>"`. */
	classifier: string;
	/** Legacy model selector or an ordered list of explicit provider/model IDs and session. */
	stage2Model: Stage2ModelSpec;
	/** Optional explicit chat route for intent only. Omitted means follow Stage 2. */
	intentRoute?: readonly string[];
	/** Deadline per intent model, independent of the tool review wait budget. */
	intentTimeoutMs: number;
	/** Stage 3: ask the active model why it wants to run an ambiguous `ask` call and verify via the decision model. */
	stage3Enabled: boolean;
	/** Precedent similarity backend: local BM25 only, or BM25 plus embeddings. */
	similarityBackend: "lexical" | "embeddings";
	/** Model selected in auto-mode.json. Unqualified IDs keep their legacy provider. */
	embeddingModel?: string;
	/** Number of most similar precedents passed to the classifiers / considered for shortcuts. */
	topK: number;
	/** Minimum blended similarity score (0..1) for a precedent to be retrieved. */
	minSimilarity: number;
	/** Explicit user-trusted tool name globs (e.g. `mcp__docs__*`) that skip classification. Never matches built-ins. */
	trustedTools: string[];
}

function readSettingsFile(path: string): Partial<AutoSettings> {
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
		throw error;
	}
	const parsed: unknown = JSON.parse(raw);
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new SyntaxError("Expected a JSON object in auto-mode.json");
	}
	return parsed as Partial<AutoSettings>;
}

function normalizeSettings(parsed: Partial<AutoSettings> & { embeddingProvider?: unknown }): AutoSettings {
	const defaults: AutoSettings = {
		enabled: true,
		profile: "balanced",
		hardBlockDeny: false,
		classifier: "auto",
		stage2Model: "auto",
		intentTimeoutMs: INTENT_TIMEOUT_MS,
		stage3Enabled: true,
		similarityBackend: "lexical",
		topK: 5,
		minSimilarity: 0.3,
		trustedTools: [],
	};
	if (typeof parsed.enabled === "boolean") defaults.enabled = parsed.enabled;
	if (typeof parsed.hardBlockDeny === "boolean") defaults.hardBlockDeny = parsed.hardBlockDeny;
	if (typeof parsed.classifier === "string" && parsed.classifier.trim()) {
		defaults.classifier = parsed.classifier.trim();
	}
	if (Array.isArray(parsed.stage2Model)) {
		defaults.stage2Model = parsed.stage2Model.filter(isStage2RouteEntry);
	} else if (typeof parsed.stage2Model === "string" && parsed.stage2Model.trim()) {
		defaults.stage2Model = parsed.stage2Model.trim();
	}
	if (parsed.intentRoute !== undefined) {
		// Never silently send intent data to Stage 2 for a malformed explicit route.
		defaults.intentRoute = Array.isArray(parsed.intentRoute) && parsed.intentRoute.every(isStage2RouteEntry)
			? parsed.intentRoute : [];
	}
	if (isIntentTimeout(parsed.intentTimeoutMs)) defaults.intentTimeoutMs = parsed.intentTimeoutMs;
	if (typeof parsed.stage3Enabled === "boolean") defaults.stage3Enabled = parsed.stage3Enabled;
	if (parsed.similarityBackend === "lexical" || parsed.similarityBackend === "embeddings") {
		defaults.similarityBackend = parsed.similarityBackend;
	}
	if (typeof parsed.embeddingModel === "string" && parsed.embeddingModel.trim()) {
		const model = parsed.embeddingModel.trim();
		defaults.embeddingModel = model !== "auto" && parsed.embeddingProvider === "omlx" && !model.startsWith("omlx/")
			? `omlx/${model}` : model;
	}
	if (typeof parsed.topK === "number" && parsed.topK >= 1 && parsed.topK <= 20) defaults.topK = Math.floor(parsed.topK);
	if (typeof parsed.minSimilarity === "number" && parsed.minSimilarity >= 0 && parsed.minSimilarity <= 1) {
		defaults.minSimilarity = parsed.minSimilarity;
	}
	if (Array.isArray(parsed.trustedTools)) {
		defaults.trustedTools = parsed.trustedTools.filter(
			(t): t is string => typeof t === "string" && isValidTrustedToolPattern(t),
		);
	}
	return defaults;
}

export function loadSettings(path: string): AutoSettings {
	try {
		return normalizeSettings(readSettingsFile(path));
	} catch {
		return normalizeSettings({});
	}
}

export type SettingsChange = Partial<AutoSettings> | ((current: AutoSettings) => Partial<AutoSettings>);

export function updateSettings(path: string, change: SettingsChange) {
	return withStateLock(path, () => {
		const current = { ...normalizeSettings({}), ...readSettingsFile(path) };
		const patch = typeof change === "function" ? change(normalizeSettings(current)) : change;
		const { profile: _legacyProfile, ...saved } = { ...current, ...patch };
		replaceStateFile(path, `${JSON.stringify(saved, null, 2)}\n`);
		return { settings: normalizeSettings(saved), patch };
	});
}
