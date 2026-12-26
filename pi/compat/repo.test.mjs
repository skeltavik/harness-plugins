import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";
import { resolve, dirname } from "node:path";
import { tmpdir } from "node:os";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { repoRoot, piPluginDirs, verifyPins, verifyPiCatalog, verifyPiHostDependencies } from "./repo-inventory.mjs";

const cli = ["pi/compat/repo.mjs"];
const run = (...args) => execFileSync(process.execPath, [...cli, ...args], { encoding: "utf8" });
const reject = (...args) => spawnSync(process.execPath, [...cli, ...args], { encoding: "utf8" });

test("lists the same Pi package paths as the CI entry point", () => {
	const ci = execFileSync(process.execPath, ["pi/compat/plugin-dirs.mjs"], { encoding: "utf8" }).trim().split("\n");
	const pi = run("list", "pi").trim().split("\n").map(line => line.split("\t")[0]);
	assert.deepEqual(pi, ci);
	assert.equal(pi.length, 11);
	assert(pi.includes("pi/pi-ssh"));
	assert(pi.includes("pi/proton-pass"));
	assert(pi.includes("pi/async-workloads"));
	assert(pi.includes("pi/secure-input"));
	assert(pi.includes("pi/dynamic-context"));
	assert(pi.includes("pi/pi-guardian"));
	assert(pi.includes("pi/codex-compact"));
});

test("checks both hosts but keeps Roam out of the Pi-only matrix", () => {
	assert.equal(run("list"), run("list", "pi") + run("list", "roam"));
	assert.equal(run("list", "roam").trim(), "roam\ttypecheck, test");
	for (const line of run("list", "pi").trim().split("\n")) {
		assert.match(line, /^pi\/[^/\t]+\ttypecheck, test$/);
	}
	assert.match(run("verify"), /Verified 12 plugin packages/);
});

test("supports selecting one Pi package", () => {
	assert.equal(run("list", "pi/codex-compact").trim(), "pi/codex-compact\ttypecheck, test");
});

test("Safe Chain rejects unverified downloads before caching or running them", () => {
	const home = mkdtempSync(resolve(tmpdir(), "harness-safe-chain-"));
	try {
		const result = spawnSync(process.execPath, ["--input-type=module", "--eval", `
			globalThis.fetch = async () => new Response("invalid release");
			await import("./pi/compat/safe-chain.mjs");
		`], { cwd: repoRoot, env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8" });
		assert.notEqual(result.status, 0);
		assert.match(result.stderr, /Safe Chain SHA-256 mismatch/);
		assert.equal(existsSync(resolve(home, ".cache/harness-plugins")), false);
	} finally { rmSync(home, { recursive: true, force: true }); }
});

test("pins installed dependencies but allows host peer ranges", () => {
	const peerDependencies = { sdk: "^1.0.0" };
	for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
		assert.doesNotThrow(() => verifyPins("fixture", { peerDependencies, [field]: { sdk: "1.2.3" } }));
		for (const version of ["*", "latest", "^1.2.3", "~1.2.3", "1.2"]) {
			assert.throws(() => verifyPins("fixture", { [field]: { sdk: version } }), /exact stable version/);
		}
	}
});

test("keeps Pi host SDKs as peers, not bundled or runtime-installed SDKs", () => {
	const sdk = "@earendil-works/pi-coding-agent";
	for (const field of ["dependencies", "optionalDependencies", "devDependencies"]) {
		assert.throws(() => verifyPiHostDependencies("fixture", { [field]: { [sdk]: "*" } }), /declare host package/);
	}
	assert.throws(() => verifyPiHostDependencies("fixture", { bundledDependencies: [sdk] }), /do not install or bundle/);
	assert.doesNotThrow(() => verifyPiHostDependencies("fixture", {
		peerDependencies: { [sdk]: "*" }, devDependencies: { [sdk]: "1.7.0" },
	}));
});

test("root catalog can omit standalone plugins but cannot select arbitrary files or duplicate entries", () => {
	const path = "pi/next-prompt/src/index.ts";
	const entries = new Set([resolve(repoRoot, path), resolve(repoRoot, "pi/nerd-footer/src/index.ts")]);
	const manifest = { peerDependencies: Object.fromEntries(["pi-ai", "pi-coding-agent", "pi-tui"].map(name =>
		[`@earendil-works/${name}`, "*"])) };
	verifyPiCatalog({ ...manifest, pi: { extensions: [path] } }, entries);
	for (const extensions of [[], [path, `./${path}`], ["package.json"], ["../package.json"], [null]]) {
		assert.throws(() => verifyPiCatalog({ ...manifest, pi: { extensions } }, entries), /Root Pi catalog/);
	}
});

test("rejects unknown filters and malformed calls", () => {
	assert.notEqual(reject("deps", "pi/typo").status, 0);
	assert.notEqual(reject("check", "pi/typo").status, 0);
	assert.notEqual(reject("list", "pi", "extra").status, 0);
	assert.notEqual(reject("verify", "pi").status, 0);
});

test("scoped latest-host preparation leaves the independently locked Proton Pass package unchanged", () => {
	const root = mkdtempSync(resolve(tmpdir(), "harness-prepare-"));
	try {
		const copy = relative => {
			const target = resolve(root, relative);
			mkdirSync(dirname(target), { recursive: true });
			copyFileSync(resolve(repoRoot, relative), target);
		};
		for (const file of ["package.json", "pi/compat/prepare-latest.mjs", "pi/compat/plugin-dirs.mjs",
			"pi/compat/repo-inventory.mjs"]) copy(file);
		for (const path of piPluginDirs) {
			copy(path + "/package.json");
			copy(path + "/bun.lock");
			const manifest = JSON.parse(readFileSync(resolve(root, path, "package.json"), "utf8"));
			for (const entry of manifest.pi.extensions) copy(path + "/" + entry);
		}
		const version = "999.0.0";
		const metadata = resolve(root, "fixture.json");
		writeFileSync(metadata, JSON.stringify({ name: "@earendil-works/pi-coding-agent", version,
			dependencies: { "@earendil-works/pi-ai": version, "@earendil-works/pi-tui": version } }));
		const prepare = (only = []) => spawnSync(process.execPath, [
			resolve(root, "pi/compat/prepare-latest.mjs"), metadata, ...only,
		], { encoding: "utf8", cwd: root });
		const read = file => readFileSync(resolve(root, file), "utf8");
		const locked = read("pi/proton-pass/package.json"), lockfile = read("pi/proton-pass/bun.lock");
		const agent = "@earendil-works/pi-coding-agent";
		assert.notEqual(prepare(["pi/typo"]).status, 0);
		const result = prepare(["pi/codex-compact"]);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.stdout.trim(), version);
		assert.equal(JSON.parse(read("pi/codex-compact/package.json")).devDependencies[agent], version);
		assert.equal(read("pi/proton-pass/package.json"), locked);
		assert.equal(read("pi/proton-pass/bun.lock"), lockfile);
		assert.equal(prepare().status, 0);
		assert.equal(JSON.parse(read("pi/proton-pass/package.json")).devDependencies[agent], version);
	} finally { rmSync(root, { recursive: true, force: true }); }
});
