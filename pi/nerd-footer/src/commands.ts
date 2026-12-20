import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import {
	createDefaultSettings,
	MODULE_DESCRIPTIONS,
	MODULE_KEYS,
	resolveModuleKey,
} from "./settings.ts";
import type { FooterSettings, FooterStyle } from "./types.ts";

export interface FooterCommandController {
	getSettings(): FooterSettings;
	updateSettings(next: FooterSettings, ctx: ExtensionCommandContext): void;
}

const TOP_LEVEL_COMPLETIONS: AutocompleteItem[] = [
	{ value: "clean", label: "clean", description: "Clean 2-line editor + Nerd Font status line with context track" },
	{ value: "compact", label: "compact", description: "Clean 2-line editor + compact status line (badge instead of track)" },
	{ value: "default", label: "default", description: "Restore Pi's built-in editor and footer" },
	{ value: "context", label: "context", description: "Toggle embedded context progress bar vs right-side badge" },
	{ value: "spacing", label: "spacing", description: "Toggle wide (2-space) vs compact (1-space) icon gap" },
	{ value: "modules", label: "modules", description: "Show enabled/disabled status of all footer modules" },
	{ value: "toggle ", label: "toggle <module>", description: "Toggle a footer module on or off" },
	{ value: "enable ", label: "enable <module>", description: "Enable a footer module" },
	{ value: "disable ", label: "disable <module>", description: "Disable a footer module" },
	{ value: "reset", label: "reset", description: "Reset all footer settings and modules to defaults" },
	{ value: "help", label: "help", description: "Show /footer usage" },
];

export function getFooterArgumentCompletions(argumentPrefix: string): AutocompleteItem[] | null {
	const trimmedLeft = argumentPrefix.trimStart();
	const parts = trimmedLeft.split(/\s+/);

	if (parts.length <= 1 && !trimmedLeft.endsWith(" ")) {
		const prefix = (parts[0] ?? "").toLowerCase();
		const matches = TOP_LEVEL_COMPLETIONS.filter((item) =>
			item.value.trim().toLowerCase().startsWith(prefix),
		);
		return matches.length > 0 ? matches : null;
	}

	const sub = (parts[0] ?? "").toLowerCase();
	if (sub === "toggle" || sub === "enable" || sub === "disable") {
		const modPrefix = (parts[1] ?? "").toLowerCase();
		const matches: AutocompleteItem[] = MODULE_KEYS.filter((key) =>
			key.toLowerCase().startsWith(modPrefix),
		).map((key) => ({
			value: `${sub} ${key}`,
			label: `${sub} ${key}`,
			description: MODULE_DESCRIPTIONS[key],
		}));
		return matches.length > 0 ? matches : null;
	}

	return null;
}

export function registerFooterCommand(
	pi: ExtensionAPI,
	controller: FooterCommandController,
): void {
	pi.registerCommand("footer", {
		description:
			"Theme-aware 2-line editor & Nerd Font status line: /footer [clean|compact|default|context|spacing|modules|toggle|enable|disable|reset]",
		getArgumentCompletions: getFooterArgumentCompletions,
		handler: async (args, ctx) => {
			const raw = args.trim();
			const parts = raw ? raw.split(/\s+/) : [];
			const sub = (parts[0] ?? "").toLowerCase();
			const current = controller.getSettings();

			if (!sub) {
				const order: FooterStyle[] = ["clean", "compact", "default"];
				const nextStyle = order[(order.indexOf(current.style) + 1) % order.length];
				controller.updateSettings({ ...current, style: nextStyle }, ctx);
				ctx.ui.notify(`Footer style: ${nextStyle}`, "info");
				return;
			}

			if (sub === "clean" || sub === "compact" || sub === "default") {
				controller.updateSettings({ ...current, style: sub }, ctx);
				ctx.ui.notify(`Footer style: ${sub}`, "info");
				return;
			}

			if (sub === "context") {
				const embeddedContextLine = !current.embeddedContextLine;
				controller.updateSettings({ ...current, embeddedContextLine }, ctx);
				ctx.ui.notify(`Context progress bar: ${embeddedContextLine ? "on" : "off"}`, "info");
				return;
			}

			if (sub === "spacing") {
				const iconGap = current.iconGap === "  " ? " " : "  ";
				controller.updateSettings({ ...current, iconGap }, ctx);
				ctx.ui.notify(
					`Icon spacing: ${iconGap === "  " ? "wide (2 spaces)" : "compact (1 space)"}`,
					"info",
				);
				return;
			}

			if (sub === "modules" || sub === "status") {
				const enabled = MODULE_KEYS.filter((k) => current.modules[k]);
				const disabled = MODULE_KEYS.filter((k) => !current.modules[k]);
				const lines = [
					`Style: ${current.style} · Context bar: ${current.embeddedContextLine ? "on" : "off"} · Spacing: ${current.iconGap === "  " ? "wide" : "compact"}`,
					`Enabled (${enabled.length}): ${enabled.join(", ") || "none"}`,
					`Disabled (${disabled.length}): ${disabled.join(", ") || "none"}`,
				];
				ctx.ui.notify(lines.join("\n"), "info");
				return;
			}

			if (sub === "toggle" || sub === "enable" || sub === "disable") {
				const targetRaw = parts[1];
				if (!targetRaw) {
					ctx.ui.notify(
						`Usage: /footer ${sub} <module>\nModules: ${MODULE_KEYS.join(", ")}`,
						"warning",
					);
					return;
				}
				const modKey = resolveModuleKey(targetRaw);
				if (!modKey) {
					ctx.ui.notify(
						`Unknown footer module "${targetRaw}". Valid modules: ${MODULE_KEYS.join(", ")}`,
						"warning",
					);
					return;
				}
				const nextValue =
					sub === "toggle" ? !current.modules[modKey] : sub === "enable";
				const nextSettings: FooterSettings = {
					...current,
					modules: {
						...current.modules,
						[modKey]: nextValue,
					},
				};
				controller.updateSettings(nextSettings, ctx);
				ctx.ui.notify(`Footer module "${modKey}": ${nextValue ? "on" : "off"}`, "info");
				return;
			}

			if (sub === "reset") {
				const defaults = createDefaultSettings();
				controller.updateSettings(defaults, ctx);
				ctx.ui.notify("Footer settings and modules reset to defaults", "info");
				return;
			}

			if (sub === "help") {
				ctx.ui.notify(
					[
						"/footer [clean | compact | default]  Set or cycle footer style",
						"/footer context                      Toggle embedded context progress bar",
						"/footer spacing                      Toggle icon gap (2 spaces vs 1 space)",
						"/footer modules                      List enabled/disabled modules",
						"/footer toggle|enable|disable <mod>  Configure individual modules",
						"/footer reset                        Reset all settings to defaults",
					].join("\n"),
					"info",
				);
				return;
			}

			ctx.ui.notify(
				`Unknown option "${raw}". Try /footer help or /footer modules.`,
				"warning",
			);
		},
	});
}
