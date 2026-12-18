import { createHash } from "node:crypto";
import { withProviderDeadline } from "./provider-request.ts";

type ModelRef = { provider: string; id: string };

export function selectDecision<T extends { spec: string }>(available: readonly T[], selector: string) {
	const eligible = !selector || selector === "auto" ? available : available.filter(m => m.spec === selector);
	return eligible.length === 1 ? eligible[0] : undefined;
}

export function findChatModel<T extends ModelRef>(available: readonly T[], spec: string): T | undefined {
	if (spec.includes("/")) {
		return available.find((model) => `${model.provider}/${model.id}` === spec);
	}
	const matches = available.filter((model) => model.id === spec);
	return matches.length === 1 ? matches[0] : undefined;
}

export function languageRoute<T extends ModelRef>(models: readonly T[], active: T | undefined, configuredSpec: string | readonly string[], small?: string): T[] {
	if (typeof configuredSpec !== "string") {
		const available = new Map(models.map((model) => [`${model.provider}/${model.id}`, model]));
		const chain = new Map<string, T>();
		for (const spec of configuredSpec) {
			const model = spec === "session" ? active : available.get(spec);
			if (!model) continue;
			const id = `${model.provider}/${model.id}`;
			if (!chain.has(id)) chain.set(id, model);
		}
		return [...chain.values()];
	}

	const spec = configuredSpec.trim() || "auto";
	if (spec === "session") return active ? [active] : [];

	const selector = spec === "auto" ? small : spec;
	if (!selector) return active ? [active] : [];
	const primary = findChatModel(models, selector);
	return primary ? [primary] : [];
}

export type EmbeddingAdapter = (target: ModelRef, signal: AbortSignal) => Promise<{
	/** Stable effective endpoint or implementation revision, never credentials. */
	identity: string;
	embed(texts: readonly string[], signal: AbortSignal): Promise<number[][] | null>;
} | null>;
export type EmbeddingAdapters = ReadonlyMap<string, EmbeddingAdapter>;

export interface EmbeddingBackend {
	model: string;
	source: string;
	embed(redactedTexts: string[]): Promise<number[][] | null>;
}

export async function bindEmbeddings(model: string, resolve: EmbeddingAdapter | undefined,
	signal?: AbortSignal, adapterName?: string): Promise<EmbeddingBackend | null> {
	const slash = model.indexOf("/");
	const provider = slash < 0 ? "" : model.slice(0, slash);
	const id = model.slice(slash + 1);
	if (!resolve || !id || slash === 0 || adapterName === "") return null;
	try {
		const backend = await withProviderDeadline(2500, [signal], s => resolve({provider, id}, s));
		if (!backend || typeof backend.identity !== "string" || !backend.identity) return null;
		const key = adapterName ? [model, adapterName, backend.identity] : [model, backend.identity];
		const source = createHash("sha256").update(JSON.stringify(key)).digest("hex");
		return { model, source, async embed(texts) {
			if (!texts.length) return [];
			try {
				const rows = await withProviderDeadline(2500, [signal], s => backend.embed(Object.freeze([...texts]), s));
				if (!Array.isArray(rows) || rows.length !== texts.length) return null;
				for (const row of rows) {
					if (!Array.isArray(row) || !row.length || row.length > 65536 || row.length !== rows[0].length) return null;
					for (const value of row) if (typeof value !== "number" || !Number.isFinite(Math.fround(value))) return null;
				}
				return rows;
			} catch { return null; }
		} };
	} catch { return null; }
}
