import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = resolve(fileURLToPath(new URL("../../", import.meta.url)));

const piHostPackages = ["@earendil-works/pi-ai", "@earendil-works/pi-coding-agent", "@earendil-works/pi-tui"];
export const piPluginDirs = Object.freeze([
	"pi/pi-guardian",
	"pi/nerd-footer",
	"pi/next-prompt",
	"pi/auto-learn",
	"pi/codex-web-search",
	"pi/codex-compact",
	"pi/dynamic-context",
	"pi/secure-input",
	"pi/proton-pass",
	"pi/pi-ssh",
	"pi/async-workloads",
]);

function packageFile(directory, entry) {
	if (typeof entry !== "string" || !entry) return false;
	const path = resolve(directory, entry);
	return path.startsWith(directory + sep) && existsSync(path) && statSync(path).isFile();
}

export function verifyPins(path, manifest) {
	// Host peers describe compatibility, not versions installed by this repository.
	for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
		for (const [name, version] of Object.entries(manifest[field] ?? {})) {
			if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
				throw new Error(`${path}: pin ${field}.${name} to an exact stable version`);
			}
		}
	}
}

function readManifest(directory) {
	const manifest = JSON.parse(readFileSync(resolve(directory, "package.json"), "utf8"));
	verifyPins(directory, manifest);
	return manifest;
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

export function verifyInventory() {
	const entries = piPluginDirs;
	const discovered = readdirSync(resolve(repoRoot, "pi"), { withFileTypes: true })
		.filter(entry => entry.isDirectory() && existsSync(resolve(repoRoot, "pi", entry.name, "package.json")))
		.map(entry => `pi/${entry.name}`);
	const unlisted = discovered.filter(path => !entries.includes(path));
	const absent = entries.filter(path => !discovered.includes(path));
	if (unlisted.length || absent.length || new Set(entries).size !== entries.length) {
		throw new Error(`Plugin inventory mismatch; unlisted: ${unlisted.join(", ") || "none"}; missing: ${absent.join(", ") || "none"}; check for duplicates`);
	}
	const piEntries = new Set();
	for (const path of entries) {
		const directory = resolve(repoRoot, path);
		const manifest = readManifest(directory);
		const entryPoints = manifest.pi?.extensions;
		if (!manifest.name || !Array.isArray(entryPoints) || !entryPoints.length ||
			!entryPoints.every(entry => packageFile(directory, entry))) {
			throw new Error(`${path} needs a name and valid Pi entry points`);
		}
		if (!manifest.scripts?.test || !manifest.scripts?.typecheck || !packageFile(directory, "bun.lock")) {
			throw new Error(`${path} needs test/typecheck scripts and a Bun lockfile`);
		}
		verifyPiHostDependencies(path, manifest);
		for (const entry of entryPoints) piEntries.add(resolve(directory, entry));
	}
	verifyPiCatalog(readManifest(repoRoot), piEntries);
	return entries;
}

// Roam builds facets from the repository root, not Pi's catalog. One SDK and test suite
// covers the whole Roam package. Keep it out of the Pi-only host upgrade matrix.
export function verifyRoamInventory() {
	const directory = resolve(repoRoot, "roam");
	const manifest = readManifest(directory);
	const sdk = "@earendil-works/pi-roam";
	if (!manifest.peerDependencies?.[sdk] || !manifest.devDependencies?.[sdk] ||
		manifest.dependencies?.[sdk] || !manifest.scripts?.test || !manifest.scripts?.typecheck ||
		!packageFile(directory, "bun.lock")) {
		throw new Error("roam needs the host SDK as a peer, a test SDK, test/typecheck scripts and a Bun lockfile");
	}
	const plugins = readManifest(repoRoot).chord?.plugins;
	const found = readdirSync(directory, { withFileTypes: true })
		.filter(entry => entry.isDirectory() && packageFile(directory, `${entry.name}/plugin.json`))
		.map(entry => `roam/${entry.name}`);
	if (!Array.isArray(plugins) || !found.length || plugins.length !== found.length ||
		!found.every(path => plugins.includes(path) && packageFile(repoRoot, `${path}/plugin.ts`))) {
		throw new Error("Roam inventory mismatch: check chord.plugins and plugin manifests");
	}
	return ["roam"];
}
