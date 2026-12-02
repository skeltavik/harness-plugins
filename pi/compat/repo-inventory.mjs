import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = fileURLToPath(new URL("../../", import.meta.url));

const harnesses = ["pi", "omp", "dsh"];
export const packages = Object.freeze([
	"pi/pi-guardian",
	"pi/nerd-footer",
	"pi/next-prompt",
	"pi/codex-web-search",
	"omp/codex-usage-bar",
	"dsh/native-codex-plugin",
]);

export const piPluginDirs = Object.freeze(packages.filter(path => path.startsWith("pi/")));

function packageFile(directory, entry) {
	if (typeof entry !== "string" || !entry) return false;
	const path = resolve(directory, entry);
	return path.startsWith(directory + sep) && existsSync(path) && statSync(path).isFile();
}

export function verifyInventory(harnessesToCheck = harnesses) {
	const entries = packages.filter(path => harnessesToCheck.includes(path.split("/")[0]));
	const discovered = harnessesToCheck.flatMap(harness =>
		readdirSync(resolve(repoRoot, harness), { withFileTypes: true })
			.filter(entry => entry.isDirectory() && existsSync(resolve(repoRoot, harness, entry.name, "package.json")))
			.map(entry => `${harness}/${entry.name}`));
	const unlisted = discovered.filter(path => !entries.includes(path));
	const absent = entries.filter(path => !discovered.includes(path));
	if (unlisted.length || absent.length || new Set(entries).size !== entries.length) {
		throw new Error(`Plugin inventory mismatch; unlisted: ${unlisted.join(", ") || "none"}; missing: ${absent.join(", ") || "none"}; check for duplicates`);
	}
	for (const path of entries) {
		const directory = resolve(repoRoot, path);
		const manifest = JSON.parse(readFileSync(resolve(directory, "package.json"), "utf8"));
		const harness = path.split("/")[0];
		const entryPoints = harness === "dsh" ? [manifest.dsh?.bundle?.patch] : manifest[harness]?.extensions;
		if (!manifest.name || !Array.isArray(entryPoints) || !entryPoints.length ||
			!entryPoints.every(entry => packageFile(directory, entry))) {
			throw new Error(`${path} needs a name and valid ${harness} entry points`);
		}
		if (harness === "pi" && (!manifest.scripts?.test || !manifest.scripts?.typecheck ||
			!packageFile(directory, "bun.lock"))) {
			throw new Error(`${path} needs test/typecheck scripts and a Bun lockfile`);
		}
		if (harness === "dsh" && !manifest.scripts?.test) {
			throw new Error(`${path} needs a test script`);
		}
	}
	return entries;
}
