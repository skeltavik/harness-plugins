import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { AutoModeStatusState } from "../types.ts";

/**
 * Optional model label formatting for virtual `copilot-auto` / `github-copilot-fusion` providers.
 * When those companion extensions are not installed, returns the modelId unchanged.
 */
export function resolveModelDisplay(
	modelId: string,
	provider: string | undefined,
	copilotRouteEnabled: boolean,
): { label: string; hideThinkingLevel: boolean } {
	if (!copilotRouteEnabled) {
		return { label: modelId, hideThinkingLevel: false };
	}

	// Virtual Copilot Auto/Fusion providers use bare ids ("high", "auto"); prefix them so
	// the footer does not read "high · high". Fusion High/Max use server-planned per-step
	// effort, so Pi's thinking level is irrelevant there and hidden.
	const isFusion = provider === "github-copilot-fusion";
	const hideThinkingLevel = isFusion && (modelId === "high" || modelId === "max");
	const label = isFusion
		? `fusion:${modelId}`
		: provider === "github-copilot-auto" && !modelId.startsWith("auto")
			? `auto:${modelId}`
			: modelId;

	return { label, hideThinkingLevel };
}

/**
 * Optional companion listener for `pi-guardian` (`auto-mode:state` / `auto-mode:query` event bus).
 * Remains `null` (and renders nothing) when `pi-guardian` is not installed.
 */
export class AutoModeTracker {
	private state: AutoModeStatusState | null = null;
	private readonly pi: ExtensionAPI;
	private readonly onChange: () => void;

	constructor(pi: ExtensionAPI, onChange: () => void) {
		this.pi = pi;
		this.onChange = onChange;

		this.pi.events.on("auto-mode:state", (data: unknown) => {
			if (!data || typeof data !== "object") return;
			this.state = data as AutoModeStatusState;
			this.onChange();
		});
	}

	query(): void {
		this.pi.events.emit("auto-mode:query", {});
	}

	getState(): AutoModeStatusState | null {
		return this.state;
	}
}
