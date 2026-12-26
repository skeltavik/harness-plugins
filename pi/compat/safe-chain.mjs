import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Update the release and its GitHub asset digests together. Never run a remote installer.
const version = "1.5.32";
const digests = {
	"linux-x64": "fc92bc6af8fe735a8a813737efb15d3795c3daf7b871ee97c7d85cc36f4058e5",
	"linux-arm64": "3fe31edfdf8e92c82ff5eef9a69d92f1ced94be8e8985ac13f710cd604e03749",
	"macos-x64": "cb1ddc9a258d66c617e3bd40c04763135ee58f8ff4e6a122d2d56641ebfc9bb3",
	"macos-arm64": "ebd34c58be6e9d6b6dae5e8f18d31263130039bddb20418a4276f268fbf7be4c",
	"win-x64.exe": "baceab03c77d0dce9a4d4e520a9fcec263384dd75e36985b7c1b8ff82fadfc9b",
	"win-arm64.exe": "a0746be69c433628dafa6e3f100363b7caf144e70c8681a861c5d554e2550846",
};

const platform = { darwin: "macos", win32: "win", linux: "linux" }[process.platform];
const suffix = `${platform}-${process.arch}${platform === "win" ? ".exe" : ""}`;
if (!digests[suffix]) throw new Error(`Unsupported Safe Chain platform: ${process.platform}-${process.arch}`);

// Safe Chain keeps its proxy certificates and threat lists next to bin/, outside the checkout.
const bin = join(homedir(), ".cache", "harness-plugins", version, suffix, "bin");
const file = join(bin, platform === "win" ? "safe-chain.exe" : "safe-chain");
const cached = existsSync(file);
let bytes;
if (cached) {
	bytes = readFileSync(file);
} else {
	const url = `https://github.com/AikidoSec/safe-chain/releases/download/${version}/safe-chain-${suffix}`;
	const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
	if (!response.ok) throw new Error(`Safe Chain download failed: HTTP ${response.status}`);
	bytes = await response.bytes();
}
if (hash("sha256", bytes) !== digests[suffix]) throw new Error(`Safe Chain SHA-256 mismatch: ${file}`);
if (!cached) {
	mkdirSync(bin, { recursive: true, mode: 0o700 });
	writeFileSync(file, bytes, { flag: "wx", mode: 0o700 });
}

// Explicit invocation also protects non-interactive shells without altering PATH or shell profiles.
const result = spawnSync(file, process.argv.slice(2), { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
