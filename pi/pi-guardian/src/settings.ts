import { readFileSync } from "node:fs";
import { embeddingSelector } from "./pi-config.ts";
import { isValidTrustedToolPattern } from "./learning.ts";
import type { ProfileName } from "./policy.ts";
import { replaceStateFile, withStateLock } from "./state-file.ts";

export type Stage2ModelSpec = string | readonly string[];

export function isStage2RouteEntry(value: unknown): value is string {
	return typeof value === "string" && (value === "session" || /^[^/\s]+\/\S+$/u.test(value));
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
	/** Stage 3: ask the selected language model why it wants to run an ambiguous `ask` call and verify via the decision model. */
	stage3Enabled: boolean;
	/** Precedent similarity backend: local BM25 only, or BM25 plus embeddings. */
	similarityBackend: "lexical" | "embeddings";
	/** Model selected in auto-mode.json. Unqualified IDs keep their legacy provider. */
	embeddingModel?: string;
	embeddingAdapter?: string;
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
		stage3Enabled: true,
		similarityBackend: "lexical",
		topK: 5,
		minSimilarity: 0.3,
		trustedTools: [],
	};
	if (typeof parsed.enabled === "boolean") defaults.enabled = parsed.enabled;
	if (typeof parsed.hardBlockDeny === "boolean") defaults.hardBlockDeny = parsed.hardBlockDeny;
	if (Object.hasOwn(parsed, "classifier")) defaults.classifier = "unavailable/";
	if (typeof parsed.classifier === "string" && parsed.classifier.trim()) {
		defaults.classifier = parsed.classifier.trim();
	}
	if (Object.hasOwn(parsed, "stage2Model")) defaults.stage2Model = [];
	if (Array.isArray(parsed.stage2Model)) {
		defaults.stage2Model = parsed.stage2Model.filter(isStage2RouteEntry);
	} else if (typeof parsed.stage2Model === "string" && parsed.stage2Model.trim()) {
		defaults.stage2Model = parsed.stage2Model.trim();
	}
	if (typeof parsed.stage3Enabled === "boolean") defaults.stage3Enabled = parsed.stage3Enabled;
	if (parsed.similarityBackend === "lexical" || parsed.similarityBackend === "embeddings") {
		defaults.similarityBackend = parsed.similarityBackend;
	}
	if (Object.hasOwn(parsed, "embeddingAdapter")) {
		// Invalid explicit selection must never route to the default transport.
		defaults.embeddingAdapter = typeof parsed.embeddingAdapter === "string" && /^[-.\w]+$/.test(parsed.embeddingAdapter)
			? parsed.embeddingAdapter : "";
	}
	const model = embeddingSelector(parsed.embeddingModel, parsed.embeddingProvider);
	if (model) defaults.embeddingModel = model;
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
