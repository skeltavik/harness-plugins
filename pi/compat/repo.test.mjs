import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";
import { resolve } from "node:path";
import { repoRoot, verifyPiCatalog, verifyPiHostDependencies } from "./repo-inventory.mjs";

const cli = ["pi/compat/repo.mjs"];
const run = (...args) => execFileSync(process.execPath, [...cli, ...args], { encoding: "utf8" });
const reject = (...args) => spawnSync(process.execPath, [...cli, ...args], { encoding: "utf8" });

test("lists the same Pi package paths as the CI entry point", () => {
	const ci = execFileSync(process.execPath, ["pi/compat/plugin-dirs.mjs"], { encoding: "utf8" }).trim().split("\n");
	const pi = run("list", "pi").trim().split("\n").map(line => line.split("\t")[0]);
	assert.deepEqual(pi, ci);
	assert.equal(pi.length, 7);
	assert(pi.includes("pi/rook"));
	assert(pi.includes("pi/codex-compact"));
});

test("distinguishes a runnable DSH package from an inventory-only OMP plugin", () => {
	assert.match(run("list", "dsh"), /^dsh\/native-codex-plugin\ttest$/m);
	assert.match(run("list", "omp/codex-usage-bar"), /^omp\/codex-usage-bar\tinventory only$/m);
	assert.match(run("check", "omp"), /inventory only/);
});

test("lists all nine packages and validates their entries", () => {
	assert.equal(run("list").trim().split("\n").length, 9);
	assert.match(run("verify"), /Verified 9 plugin packages/);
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
	assert.notEqual(reject("check", "pi/typo").status, 0);
	assert.notEqual(reject("list", "pi", "extra").status, 0);
	assert.notEqual(reject("verify", "pi").status, 0);
});
