import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { repoRoot, verifyInventory } from "./repo-inventory.mjs";

const checks = {
	pi: { command: "bun", scripts: ["typecheck", "test"] },
	dsh: { command: "npm", scripts: ["test"] },
	omp: null,
};

function main([verb, filter, ...extra]) {
	if (extra.length || !["list", "verify", "check"].includes(verb) || (verb === "verify" && filter)) {
		throw new Error("Usage: node pi/compat/repo.mjs list|check [pi|omp|dsh|<package path>], or verify");
	}
	const inventory = verifyInventory();
	if (verb === "verify") {
		console.log(`Verified ${inventory.length} plugin packages.`);
		return 0;
	}
	const selected = inventory.filter(path => !filter || path === filter || path.startsWith(`${filter}/`) && !filter.includes("/"));
	if (!selected.length) throw new Error(`Unknown plugin or harness: ${filter}`);
	for (const path of selected) {
		const check = checks[path.split("/")[0]];
		const coverage = check ? check.scripts.join(", ") : "inventory only";
		if (verb === "list") {
			console.log(`${path}\t${coverage}`);
			continue;
		}
		if (!check) {
			console.log(`${path}: inventory only (no automated host test)`);
			continue;
		}
		for (const script of check.scripts) {
			console.log(`\n${path}: ${check.command} run ${script}`);
			const result = spawnSync(check.command, ["run", script], {
				cwd: resolve(repoRoot, path),
				stdio: "inherit",
				// Pi checks use the installed local fixtures, never live evals.
				env: { ...process.env, PI_TELEMETRY: "0", PI_SKIP_VERSION_CHECK: "1" },
			});
			if (result.error) throw new Error(`${path}: could not run ${check.command}: ${result.error.message}`);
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
