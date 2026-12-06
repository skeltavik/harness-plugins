import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resolve } from "node:path";
import { repoRoot } from "./repo-inventory.mjs";

const cwd = resolve(repoRoot, "dsh/native-codex-plugin");
const manifest = JSON.parse(readFileSync(resolve(cwd, "package.json"), "utf8"));

test("DSH ships only its runtime bundle; installing it needs no lifecycle scripts", () => {
	assert.equal(manifest.type, "module");
	for (const hook of ["preinstall", "install", "postinstall", "prepare", "prepack", "postpack", "dependencies"]) {
		assert.ok(!Object.hasOwn(manifest.scripts ?? {}, hook), `unexpected npm lifecycle hook: ${hook}`);
	}
	const [pack] = JSON.parse(execFileSync(process.env.npm_execpath ? process.execPath : "npm", [
		...(process.env.npm_execpath ? [process.env.npm_execpath] : []),
		"pack", "--dry-run", "--json", "--ignore-scripts", "--offline",
	], { cwd, encoding: "utf8" }));
	const actual = new Set(pack.files.map(file => file.path));
	const required = new Set(["package.json", "LICENSE", manifest.dsh.bundle.patch.slice(2)]);
	for (const target of Object.values(manifest.exports)) {
		if (target.endsWith("*.json")) {
			for (const locale of ["en", "nl", "zh"]) required.add(target.slice(2).replace("*", locale));
		} else {
			required.add(target.slice(2));
		}
	}
	for (const path of required) assert.ok(actual.has(path), `missing packaged file: ${path}`);
	for (const path of actual) {
		assert.ok(required.has(path) || path === "README.md" || /^[^/]+\.js$/.test(path), `unexpected packaged file: ${path}`);
	}
});
