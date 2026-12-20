import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = resolve(fileURLToPath(new URL("../../", import.meta.url)));

const harnesses = ["pi", "omp", "dsh"];
const piHostPackages = ["@earendil-works/pi-ai", "@earendil-works/pi-coding-agent", "@earendil-works/pi-tui"];
export const packages = Object.freeze([
	"pi/pi-guardian",
	"pi/nerd-footer",
	"pi/next-prompt",
	"pi/auto-learn",
	"pi/codex-web-search",
	"pi/codex-compact",
	"pi/rook",
	"omp/codex-usage-bar",
	"dsh/native-codex-plugin",
]);

export const piPluginDirs = Object.freeze(packages.filter(path => path.startsWith("pi/")));

function packageFile(directory, entry) {
	if (typeof entry !== "string" || !entry) return false;
	const path = resolve(directory, entry);
	return path.startsWith(directory + sep) && existsSync(path) && statSync(path).isFile();
}

function readManifest(directory) {
	return JSON.parse(readFileSync(resolve(directory, "package.json"), "utf8"));
}

export function verifyPiHostDependencies(path, manifest, { catalog = false } = {}) {
	for (const name of piHostPackages) {
		const peers = manifest.peerDependencies ?? {};
		const bundled = manifest.bundleDependencies ?? manifest.bundledDependencies;
		if (Object.hasOwn(manifest.dependencies ?? {}, name) ||
			Object.hasOwn(manifest.optionalDependencies ?? {}, name) || bundled === true ||
			(Array.isArray(bundled) && bundled.includes(name)) ||
			((catalog || Object.hasOwn(manifest.devDependencies ?? {}, name)) && !peers[name])) {
			throw new Error(`${path}: declare host package ${name} as a peer; do not install or bundle it at runtime`);
		}
	}
}

export function verifyPiCatalog(manifest, packageEntries) {
	const entries = manifest.pi?.extensions;
	if (!Array.isArray(entries) || !entries.length || entries.some(entry => typeof entry !== "string") ||
		new Set(entries.map(entry => resolve(repoRoot, entry))).size !== entries.length ||
		!entries.every(entry => packageFile(repoRoot, entry) && packageEntries.has(resolve(repoRoot, entry)))) {
		throw new Error("Root Pi catalog must select distinct, existing entry points from registered Pi packages");
	}
	verifyPiHostDependencies("Root Pi catalog", manifest, { catalog: true });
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
	const piEntries = new Set();
	for (const path of entries) {
		const directory = resolve(repoRoot, path);
		const manifest = readManifest(directory);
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
		if (harness === "pi") {
			verifyPiHostDependencies(path, manifest);
			for (const entry of entryPoints) piEntries.add(resolve(directory, entry));
		}
		if (harness === "dsh" && !manifest.scripts?.test) {
			throw new Error(`${path} needs a test script`);
		}
	}
	if (harnessesToCheck.includes("pi")) verifyPiCatalog(readManifest(repoRoot), piEntries);
	return entries;
}
