import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// One list feeds locked and latest installs, tests, and upstream version preparation.
export const pluginDirs = ["pi/pi-guardian", "pi/nerd-footer", "pi/next-prompt", "pi/codex-web-search"];

export function verifyPluginDirs() {
	const packages = readdirSync("pi", { withFileTypes: true })
		.filter((entry) => entry.isDirectory() && existsSync(join("pi", entry.name, "package.json")))
		.map((entry) => join("pi", entry.name));
	const missing = packages.filter((directory) => !pluginDirs.includes(directory));
	const stale = pluginDirs.filter((directory) => !packages.includes(directory));
	if (missing.length || stale.length || new Set(pluginDirs).size !== pluginDirs.length) {
		throw new Error(`Pi CI inventory mismatch; missing from CI: ${missing.join(", ") || "none"}; missing manifest: ${stale.join(", ") || "none"}; check for duplicates`);
	}
	for (const directory of pluginDirs) {
		const pkg = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
		if (!Array.isArray(pkg.pi?.extensions) || !pkg.pi.extensions.length ||
			!pkg.scripts?.test || !pkg.scripts?.typecheck || !existsSync(join(directory, "bun.lock"))) {
			throw new Error(`${directory} needs Pi extension entries, test/typecheck scripts and a Bun lockfile`);
		}
	}
	return pluginDirs;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	console.log(verifyPluginDirs().join("\n"));
}
