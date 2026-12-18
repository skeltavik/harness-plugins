import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createDefaultSettings,
	loadSettings,
	MODULE_KEYS,
	resolveModuleKey,
	saveSettings,
} from "../settings.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-nerd-footer-settings-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe("settings persistence & migration", () => {
	test("returns defaults when settings file does not exist", () => {
		const dir = makeTempDir();
		const settings = loadSettings(join(dir, "missing.json"));
		expect(settings).toEqual(createDefaultSettings());
		for (const key of MODULE_KEYS) {
			expect(settings.modules[key]).toBe(true);
		}
	});

	test("loads legacy nerd-footer.json without modules key cleanly", () => {
		const dir = makeTempDir();
		const path = join(dir, "nerd-footer.json");
		writeFileSync(
			path,
			JSON.stringify({ style: "compact", embeddedContextLine: false, iconGap: " " }),
		);

		const loaded = loadSettings(path);
		expect(loaded.style).toBe("compact");
		expect(loaded.embeddedContextLine).toBe(false);
		expect(loaded.iconGap).toBe(" ");
		expect(loaded.modules.providerUsage).toBe(true);
		expect(loaded.modules.copilotQuota).toBe(true);
		expect(loaded.modules.git).toBe(true);
	});

	test("persists and reloads partial module overrides", async () => {
		const dir = makeTempDir();
		const path = join(dir, "nested", "nerd-footer.json");
		const settings = createDefaultSettings();
		settings.modules.copilotQuota = false;
		settings.modules.autoMode = false;

		await saveSettings(settings, path);
		const reloaded = loadSettings(path);

		expect(reloaded.modules.copilotQuota).toBe(false);
		expect(reloaded.modules.autoMode).toBe(false);
		expect(reloaded.modules.git).toBe(true);
	});

	test("resolves module keys case-insensitively with optional dashes/underscores", () => {
		expect(resolveModuleKey("copilotQuota")).toBe("copilotQuota");
		expect(resolveModuleKey("copilot-quota")).toBe("copilotQuota");
		expect(resolveModuleKey("provider-usage")).toBe("providerUsage");
		expect(resolveModuleKey("terminal_title")).toBe("terminalTitle");
		expect(resolveModuleKey("unknown-mod")).toBeNull();
	});
});
