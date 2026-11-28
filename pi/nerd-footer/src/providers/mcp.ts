import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "../settings.ts";

export interface McpConfigFile {
	mcpServers?: Record<string, { enabled?: boolean; command?: string; url?: string }>;
}

export function getConnectedMcpCount(tools: ReadonlyArray<{ name: string }>): number {
	const servers = new Set<string>();
	for (const tool of tools) {
		if (tool.name.startsWith("mcp__")) {
			const rest = tool.name.slice(5);
			const sepIdx = rest.indexOf("__");
			if (sepIdx > 0) servers.add(rest.slice(0, sepIdx));
		}
	}
	return servers.size;
}

export function countEnabledMcpServers(configs: ReadonlyArray<McpConfigFile | null>): number {
	const enabledServers = new Map<string, boolean>();
	for (const parsed of configs) {
		if (!parsed?.mcpServers) continue;
		for (const [name, cfg] of Object.entries(parsed.mcpServers)) {
			if (!cfg || typeof cfg !== "object") continue;
			if (cfg.enabled === false) {
				enabledServers.set(name, false);
			} else if (cfg.enabled === true || cfg.command || cfg.url) {
				enabledServers.set(name, true);
			}
		}
	}

	let count = 0;
	for (const isEnabled of enabledServers.values()) {
		if (isEnabled) count++;
	}
	return count;
}

async function readMcpJson(filePath: string): Promise<McpConfigFile | null> {
	try {
		const raw = await readFile(filePath, "utf8");
		return JSON.parse(raw) as McpConfigFile;
	} catch {
		return null;
	}
}

export class McpStatusProvider {
	private configuredCount = 0;
	private timer: ReturnType<typeof setInterval> | null = null;
	private readonly onChange: () => void;
	private readonly getTools: () => ReadonlyArray<{ name: string }>;
	private readonly agentDirProvider: () => string;

	constructor(
		onChange: () => void,
		getTools: () => ReadonlyArray<{ name: string }>,
		agentDirProvider = getAgentDir,
	) {
		this.onChange = onChange;
		this.getTools = getTools;
		this.agentDirProvider = agentDirProvider;
	}

	getConnectedCount(): number {
		try {
			return getConnectedMcpCount(this.getTools());
		} catch {
			return 0;
		}
	}

	getConfiguredCount(): number {
		return this.configuredCount;
	}

	getCounts(): { connected: number; total: number } {
		const connected = this.getConnectedCount();
		return {
			connected,
			total: Math.max(this.configuredCount, connected),
		};
	}

	async refreshConfigured(cwd: string): Promise<void> {
		const [globalCfg, projectCfg] = await Promise.all([
			readMcpJson(join(this.agentDirProvider(), "mcp.json")),
			readMcpJson(join(cwd, ".pi", "mcp.json")),
		]);
		const count = countEnabledMcpServers([globalCfg, projectCfg]);
		if (count !== this.configuredCount) {
			this.configuredCount = count;
			this.onChange();
		}
	}

	start(cwd: string): void {
		this.stop();
		void this.refreshConfigured(cwd);
		// Re-render briefly after startup while background MCP servers finish connecting
		let ticks = 0;
		this.timer = setInterval(() => {
			ticks++;
			this.onChange();
			if (ticks >= 10) {
				this.stop();
			}
		}, 1500);
	}

	stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
	}
}
