import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";

const cli = ["pi/compat/repo.mjs"];
const run = (...args) => execFileSync(process.execPath, [...cli, ...args], { encoding: "utf8" });
const reject = (...args) => spawnSync(process.execPath, [...cli, ...args], { encoding: "utf8" });

test("lists the same Pi package paths as the CI entry point", () => {
	const ci = execFileSync(process.execPath, ["pi/compat/plugin-dirs.mjs"], { encoding: "utf8" }).trim().split("\n");
	const pi = run("list", "pi").trim().split("\n").map(line => line.split("\t")[0]);
	assert.deepEqual(pi, ci);
	assert.equal(pi.length, 4);
});

test("distinguishes a runnable DSH package from an inventory-only OMP plugin", () => {
	assert.match(run("list", "dsh"), /^dsh\/native-codex-plugin\ttest$/m);
	assert.match(run("list", "omp/codex-usage-bar"), /^omp\/codex-usage-bar\tinventory only$/m);
	assert.match(run("check", "omp"), /inventory only/);
});

test("lists all six packages and validates their entries", () => {
	assert.equal(run("list").trim().split("\n").length, 6);
	assert.match(run("verify"), /Verified 6 plugin packages/);
});

test("rejects unknown filters and malformed calls", () => {
	assert.notEqual(reject("check", "pi/typo").status, 0);
	assert.notEqual(reject("list", "pi", "extra").status, 0);
	assert.notEqual(reject("verify", "pi").status, 0);
});
