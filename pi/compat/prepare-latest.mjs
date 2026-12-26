import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { verifyPluginDirs } from "./plugin-dirs.mjs";

const agent = "@earendil-works/pi-coding-agent";
const upstream = JSON.parse(readFileSync(process.argv[2], "utf8"));
const stable = /^\d+\.\d+\.\d+$/;
if (upstream.name !== agent || !stable.test(upstream.version)) {
	throw new Error("Expected stable Pi coding-agent metadata from npm");
}
const versions = new Map([[agent, upstream.version]]);
for (const name of ["@earendil-works/pi-ai", "@earendil-works/pi-tui"]) {
	const version = upstream.dependencies?.[name];
	if (typeof version !== "string" || !stable.test(version)) {
		throw new Error(`Upstream Pi does not pin a stable ${name} version: review the test setup`);
	}
	versions.set(name, version);
}

const directories = verifyPluginDirs();
// The macOS catalog installs only the latest host SDK for Codex Compact.
// Leave other manifests untouched when their locked dependency tests follow.
const only = process.argv[3];
if (process.argv.length > 4 || (only !== undefined && !directories.includes(only))) {
	throw new Error("Expected an exact Pi plugin directory");
}
for (const directory of only === undefined ? directories : [only]) {
	const path = resolve(directory, "package.json");
	const pkg = JSON.parse(readFileSync(path, "utf8"));
	pkg.devDependencies ??= {};
	for (const [name, version] of versions) {
		if (!Object.hasOwn(pkg.peerDependencies ?? {}, name) && !Object.hasOwn(pkg.devDependencies, name)) continue;
		pkg.devDependencies[name] = version;
	}
	writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`);
}
// Only the selected stable version goes to stdout so callers can assert the loaded host.
console.log(upstream.version);
