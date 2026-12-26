import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { repoRoot, verifyInventory, verifyRoamInventory } from "./repo-inventory.mjs";

const scripts = ["typecheck", "test"];

function main([verb, filter, ...extra]) {
	if (extra.length || !["list", "verify", "check", "deps"].includes(verb) || (verb === "verify" && filter)) {
		throw new Error("Usage: node pi/compat/repo.mjs list|deps|check [pi|roam|<package path>], or verify");
	}
	const inventory = [...verifyInventory(), ...verifyRoamInventory()];
	if (verb === "verify") {
		console.log(`Verified ${inventory.length} plugin packages.`);
		return 0;
	}
	const selected = inventory.filter(path => !filter || (filter === "pi" && path.startsWith("pi/")) || path === filter);
	if (!selected.length) throw new Error(`Unknown plugin or harness: ${filter}`);
	for (const path of selected) {
		if (verb === "list") {
			console.log(`${path}\t${scripts.join(", ")}`);
			continue;
		}
		if (verb === "deps") {
			console.log(`\n${path}: installing locked dependencies with Safe Chain`);
			const result = spawnSync(process.execPath, ["pi/compat/safe-chain.mjs", "bun", "install", "--cwd", path,
				"--frozen-lockfile", "--ignore-scripts", "--registry=https://registry.npmjs.org"], { cwd: repoRoot, stdio: "inherit" });
			if (result.error) throw result.error;
			if (result.status !== 0) return result.status ?? 1;
			continue;
		}
		for (const script of scripts) {
			console.log(`\n${path}: bun run ${script}`);
			const result = spawnSync("bun", ["run", script], {
				cwd: resolve(repoRoot, path),
				stdio: "inherit",
				// Pi checks use the installed local fixtures, never live evals.
				env: { ...process.env, PI_TELEMETRY: "0", PI_SKIP_VERSION_CHECK: "1" },
			});
			if (result.error) throw new Error(`${path}: could not run bun: ${result.error.message}`);
			if (result.status !== 0) return result.status ?? 1;
		}
	}
	return 0;
}

try {
	process.exitCode = main(process.argv.slice(2));
} catch (error) {
	console.error(error.message);
	process.exitCode = 1;
}
