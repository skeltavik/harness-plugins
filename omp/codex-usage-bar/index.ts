import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { SessionStatusLine } from "@oh-my-pi/pi-coding-agent/modes/interactive/status-line";
import { quotaFromReports } from "@oh-my-pi/pi-coding-agent/modes/interactive/status-quota";
import { statusLineHost } from "@oh-my-pi/pi-coding-agent/modes/status-line-host";
import { STATUS_LINE_PRESETS } from "@oh-my-pi/pi-coding-agent/modes/view-model/status-line/presets";
import type { StatusLineSegmentOptions, StatusLineSettings } from "@oh-my-pi/pi-coding-agent/modes/view-model/status-line/types";
import type { StatusQuota } from "@oh-my-pi/pi-coding-agent/ui/status/facts";
import { computed, signal } from "@oh-my-pi/pi-tui/reactive";

const CODEX = "openai-codex";

interface UsageOptions {
	windows?: string[];
	fullest?: boolean;
	icons?: boolean;
	reset?: boolean;
}

function remainingText(quota: StatusQuota, options: UsageOptions): string | undefined {
	const parts: string[] = [];
	let highestUsed = -Infinity;
	for (const [label, icon, used, reset, unit] of [
		["5h", "\u{F051B}", quota.fiveHour?.percent, quota.fiveHour?.resetMinutes, "m"],
		["1d", "\u{F0599}", quota.daily?.percent, quota.daily?.resetMinutes, "m"],
		["7d", "\u{F0A33}", quota.sevenDay?.percent, quota.sevenDay?.resetHours, "h"],
		["mo", "\u{F0E17}", quota.monthly?.percent, quota.monthly?.resetHours, "h"],
	] as const) {
		if (used === undefined || !Number.isFinite(used)) continue;
		if (options.windows?.length && !options.windows.includes(label)) continue;
		if (options.fullest) {
			if (used <= highestUsed) continue;
			highestUsed = used;
			parts.length = 0;
		}
		const remaining = Math.round(100 - Math.min(100, Math.max(0, used)));
		const countdown = options.reset === false || reset === undefined ? "" : ` (${formatReset(unit === "h" ? reset * 60 : reset)})`;
		parts.push(`${options.icons ? icon : label} ${remaining}%${countdown}`);
	}
	if (parts.length === 0) return;
	if (quota.tier) parts.unshift(quota.tier);
	return `${parts.join(" · ")} remaining`;
}

function formatReset(minutes: number): string {
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours >= 24) {
		return `${Math.floor(hours / 24)}d${hours % 24 ? ` ${hours % 24}h` : ""}`;
	}
	return `${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ""}`;
}

function remainingLayout(settings: StatusLineSettings): StatusLineSettings {
	const preset = STATUS_LINE_PRESETS[settings.preset ?? "default"];
	const custom = settings.preset === "custom";
	const left = [...(custom ? settings.leftSegments ?? preset.leftSegments : preset.leftSegments)];
	const right = [...(custom ? settings.rightSegments ?? preset.rightSegments : preset.rightSegments)];
	if (!left.includes("status") && !right.includes("status")) {
		const side = left.includes("usage") ? left : right;
		const usage = side.indexOf("usage");
		const title = side.indexOf("session_name");
		side.splice(usage >= 0 ? usage : title >= 0 ? title : side.length, 0, "status");
	}

	const segmentOptions = { ...settings.segmentOptions };
	for (const [id, defaults] of Object.entries(preset.segmentOptions)) {
		const key = id as keyof typeof segmentOptions;
		Object.assign(segmentOptions, { [id]: { ...defaults, ...segmentOptions[key] } });
	}
	return {
		...settings,
		preset: "custom",
		leftSegments: left.filter((id) => id !== "usage"),
		rightSegments: right.filter((id) => id !== "usage"),
		separator: settings.separator ?? preset.separator,
		segmentOptions,
	};
}

let installed = false;

export default function codexUsageBar(pi: ExtensionAPI): void {
	pi.setLabel("Remaining Usage Bar");
	if (installed) return;
	installed = true;

	const quotas = new Map<string, { codex?: StatusQuota; active?: StatusQuota }>();
	const revision = signal(0);
	const fetchUsageReports = statusLineHost.fetchUsageReports;
	statusLineHost.fetchUsageReports = async (session, abort) => {
		const reports = await fetchUsageReports(session, abort);
		if (!Array.isArray(reports) || abort?.aborted) return reports;
		const model = session.state.model ?? session.model;
		const now = Date.now();
		const codex = quotaFromReports(reports, {
			provider: CODEX,
			modelId: model?.provider === CODEX ? model.id : undefined,
			identity: statusLineHost.activeAccount(session, CODEX),
		}, statusLineHost, now);
		const active = model && model.provider !== CODEX ? quotaFromReports(reports, {
			provider: model.provider,
			modelId: model.id,
			identity: statusLineHost.activeAccount(session, model.provider),
		}, statusLineHost, now) : undefined;
		quotas.set(session.sessionManager.getSessionId(), { codex, active });
		revision.set(revision.peek() + 1);
		return reports;
	};

	// shortcut: OMP 19.2 binds the accessors after this call; replace this hook if OMP exposes a quota renderer.
	const setAutoCompactEnabled = SessionStatusLine.prototype.setAutoCompactEnabled;
	const attached = new WeakSet<SessionStatusLine>();
	SessionStatusLine.prototype.setAutoCompactEnabled = function (enabled) {
		setAutoCompactEnabled.call(this, enabled);
		if (attached.has(this)) return;
		attached.add(this);

		const { facts, settings } = this;
		Object.assign(this, {
			settings: computed(() => remainingLayout(settings())),
			facts: computed(() => {
				const snapshot = facts();
				revision();
				const quota = snapshot.sessionId ? quotas.get(snapshot.sessionId) : undefined;
				if (!quota) return snapshot;
				const options = (settings().segmentOptions as (StatusLineSegmentOptions & { usage?: UsageOptions }) | undefined)?.usage ?? {};
				const codex = quota.codex && remainingText(quota.codex, options);
				const active = quota.active && remainingText(quota.active, options);
				if (!codex && !active) return snapshot;
				const hooks = [...snapshot.hooks];
				if (codex) hooks.push(`Codex · ${codex}`);
				if (active) hooks.push(active);
				return { ...snapshot, hooks };
			}),
		});
	};
}
