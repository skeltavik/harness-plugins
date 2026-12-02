import { pathToFileURL } from "node:url";
import { piPluginDirs, verifyInventory } from "./repo-inventory.mjs";

// Used by locked and latest installs, tests, and upstream version preparation.
export const pluginDirs = piPluginDirs;

export function verifyPluginDirs() {
	return verifyInventory(["pi"]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	console.log(verifyPluginDirs().join("\n"));
}
