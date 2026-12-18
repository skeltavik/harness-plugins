import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir } from "./shared.ts";

function configuredServer(path: string, server: string) {
	try {
		const configs = JSON.parse(readFileSync(path, "utf8")).mcpServers;
		return Object.hasOwn(configs, server) ? configs[server] : undefined;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}

// Pi does not expose a stable account ID for dynamic logins. Persist only
// simple static bindings. Never serialize credentials into Guardian memory.
export function piLookupIdentity(pi: ExtensionAPI, cwd: string, server: string, tool: string) {
	try {
		const entries = pi.getAllTools().filter(t => t.name === tool);
		const entry = entries[0];
		if (entries.length !== 1 || entry.sourceInfo?.source !== "builtin" || entry.sourceInfo.path !== "builtin:mcp" ||
			entry.annotations?.readOnlyHint !== true || entry.annotations.destructiveHint || entry.annotations.openWorldHint) return;
		const registered = pi.getMcpServers?.().filter(s => s.name === server) ?? [];
		const global = configuredServer(join(getAgentDir(), "mcp.json"), server);
		const project = configuredServer(join(cwd, ".pi", "mcp.json"), server);
		// Avoid guessing precedence, project trust, environment or OAuth identity.
		if (project !== undefined || registered.length + Number(global !== undefined) !== 1) return;
		const config = global ?? registered[0]?.config;
		if (!config || typeof config.url !== "string" || Object.keys(config).some(k =>
			!["url", "description", "exposure", "toolExposure"].includes(k))) return;
		const url = new URL(config.url);
		if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || /[\x24{}]/u.test(config.url)) return;
		const root = realpathSync(cwd);
		const { dev, ino } = statSync(root, { bigint: true });
		return createHash("sha256").update(JSON.stringify([root, String(dev), String(ino), registered[0]?.extensionPath,
			url.href, entry.description, entry.parameters, entry.annotations])).digest("hex");
	} catch { return; }
}
