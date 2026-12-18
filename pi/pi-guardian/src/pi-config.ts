import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export function getAgentDir(): string {
	return process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
}

export const legacySecretPaths = [/(^|\/)\.omlx\/settings\.json$/];
export const localModelSettings = () => join(homedir(), ".omlx", "settings.json");

export function credentialSources() {
	const agent = getAgentDir();
	const files = [
		{ path: join(agent, "auth.json"), label: "auth.json" },
		{ path: join(agent, "mcp.json"), label: "mcp.json" },
		{ path: localModelSettings(), label: "omlx/settings.json" },
	];
	const secret = process.env.OMLX_API_KEY;
	return { files, environment: secret ? [{ secret, label: "OMLX_API_KEY" }] : [] };
}

export function embeddingSelector(value: unknown, provider: unknown): string | undefined {
	if (typeof value !== "string" || !value.trim()) return;
	const model = value.trim();
	if (provider === undefined) return model;
	if (typeof provider !== "string" || !/^[-\w.]+$/.test(provider) || model === "auto") return;
	return model.startsWith(provider + "/") ? model : provider + "/" + model;
}

/** Read only the requested model selector, never credentials or unrelated settings. */
export function readHostModelSpec(key: "smallModel" | "embeddingModel"): string | undefined {
	try {
		const host = JSON.parse(readFileSync(join(getAgentDir(), "settings.json"), "utf8"));
		const value: unknown = host?.[key];
		if (typeof value === "string") return value.trim() && value.trim() !== "auto" ? value.trim() : undefined;
		if (value && typeof value === "object" && "provider" in value && typeof value.provider === "string") {
			const model = "id" in value ? value.id : "modelId" in value ? value.modelId : undefined;
			if (typeof model === "string" && model.trim() && value.provider.trim()) return `${value.provider}/${model}`;
		}
	} catch { /* Missing or malformed host settings: do not guess a provider. */ }
}

export function configuredEmbeddingModel(settings: { similarityBackend: string; embeddingModel?: string }): string | undefined {
	if (settings.similarityBackend !== "embeddings") return;
	return settings.embeddingModel === "auto"
		? readHostModelSpec("embeddingModel") : settings.embeddingModel;
}
