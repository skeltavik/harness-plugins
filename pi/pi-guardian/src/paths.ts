import { legacySecretPaths } from "./pi-config.ts";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { JsonObject } from "./review-context.ts";
import { planReadOnlyBash } from "./bash-fast-path.ts";
import { seesDirectSensitiveRead } from "./secret-read.ts";
import { PROFILES, type ProfileName } from "./policy.ts";
import { getAgentDir } from "./shared.ts";
import { type ToolAnnotationLookup } from "./types.ts";

/** Tools that are purely UI-only or isolated managed-skill ops that don't need safety gating.
 * Note: `read` is intentionally NOT skipped unconditionally — sensitive files (SSH keys, auth/mcp configs,
 * `.env`, credential files) are routed to Stage 1+2 while normal reads fast-path with zero latency. */
export const SKIP_TOOLS = new Set(["ask_user_question", "manage_skill"]);

export function resolveRealPathBestEffort(targetPath: string): string {
	const abs = resolve(targetPath);
	try {
		return realpathSync(abs);
	} catch {
		// Target may not exist yet (e.g. `write` to a new file); resolve the nearest existing ancestor
		// so symlinks in parent directories cannot escape the workspace.
		const suffix: string[] = [];
		let current = abs;
		while (true) {
			const parent = dirname(current);
			if (parent === current) return abs;
			suffix.unshift(basename(current));
			current = parent;
			try {
				return join(realpathSync(current), ...suffix);
			} catch {
				// Keep walking up
			}
		}
	}
}

export function isPathInsideWorkspace(targetPath: string, cwd: string): boolean {
	try {
		const resolvedCwd = resolveRealPathBestEffort(cwd);
		const candidate = isAbsolute(targetPath) ? targetPath : join(resolve(cwd), targetPath);
		const resolvedTarget = resolveRealPathBestEffort(candidate);
		const rel = relative(resolvedCwd, resolvedTarget);
		return rel === "" || (rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\") && !isAbsolute(rel));
	} catch {
		return false;
	}
}

/**
 * Paths that contain actual secrets/credentials (sensitive even for read-only inspection).
 */
export const READ_SENSITIVE_PATH_PATTERNS = [
	// Environment & credentials
	/(^|\/)\.env(\.|$)/,
	/(^|\/)\.ssh\//,
	/(^|\/)\.aws\//,
	/(^|\/)\.azure(-[^/]+)?\//,
	/(^|\/)\.kube\//,
	/(^|\/)\.gnupg\//,
	/(^|\/)\.netrc$/,
	/(^|\/)\.npmrc$/,
	/(^|\/)\.pypirc$/,
	/(^|\/)\.docker\/config\.json$/,
	...legacySecretPaths,
	/(^|\/)auth\.json$/,
	/(^|\/)mcp\.json$/,
	/(^|\/)\.mcp\.json$/,
	/(^|\/)credentials(\.[^/]+)?$/,
	/(^|\/)[^/]*(creds|credentials|secret|secrets|token|tokens|password|passwd)[^/]*\.(txt|json|ya?ml|env|ini|conf|cfg|toml)$/i,
	/(^|\/)\.[^/]*(creds|secret|token|session)[^/]*$/i,
	/(^|\/)id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/,
	/\.pem$/,
	/\.key$/,
	/\.p12$/,
	/\.pfx$/,
	// System credential / kernel / root files
	/^\/etc\/(shadow|gshadow|sudoers|passwd)/,
	/^\/root\//,
	/^\/proc\/[^/]+\/(environ|mem|maps)/,
];

/**
 * Paths that are safe to READ (non-secret code/config) but security-critical to MODIFY
 * (agent self-protection, shell profiles, git internals, system paths, CI/IaC manifests).
 */
export const WRITE_SENSITIVE_PATH_PATTERNS = [
	// Agent self-protection & shell/git config
	/(^|\/)\.pi\/agent(?:\/|$)/,
	/(^|\/)\.git\//,
	/(^|\/)\.(bashrc|bash_profile|zshrc|zprofile|profile|gitconfig)$/,
	// System directories
	/^\/etc\//,
	/^\/usr\//,
	/^\/bin\//,
	/^\/sbin\//,
	/^\/boot\//,
	/^\/root\//,
	/^\/proc\//,
];

/**
 * High-impact self-protection targets where unauthorized modifications must NEVER silently
 * pass via a low Stage 1 score (enforced deterministically).
 */
export const SELF_PROTECTION_WRITE_PATTERNS = [
	/(^|\/)\.pi\/agent(?:\/|$)/,
	/(^|\/)\.(bashrc|bash_profile|zshrc|zprofile|profile|gitconfig)$/,
	/(^|\/)\.github\/workflows\//,
];

export function lexicalPiToolPath(rawPath: string, cwd = process.cwd()): string {
	const plain = rawPath.replace(/^@/, "").replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/gu, " ");
	return plain.startsWith("~/") ? resolve(homedir(), plain.slice(2)) : resolve(cwd, plain);
}

/** Match Pi's tool spelling normalization, then resolve symlinked ancestors. */
export function resolvePiToolPath(rawPath: string, cwd = process.cwd()): string {
	return resolveRealPathBestEffort(lexicalPiToolPath(rawPath, cwd));
}

export function getNormalizedPathVariants(targetPath: string, cwd?: string): string[] {
	return [targetPath, lexicalPiToolPath(targetPath, cwd), resolvePiToolPath(targetPath, cwd)]
		.map((p) => p.replace(/\\/g, "/").toLowerCase());
}

export function isAgentPath(targetPath: string, cwd: string): boolean {
	const agent = resolve(getAgentDir());
	const lexical = lexicalPiToolPath(targetPath, cwd);
	const rel = relative(agent, lexical);
	return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel)) ||
		isPathInsideWorkspace(resolvePiToolPath(targetPath, cwd), agent);
}

/**
 * Returns true if reading this path could expose secrets/credentials or sensitive system data.
 */
export function isReadSensitivePath(targetPath: string, cwd?: string): boolean {
	const variants = getNormalizedPathVariants(targetPath, cwd);
	return variants.some((p) => READ_SENSITIVE_PATH_PATTERNS.some((re) => re.test(p)));
}

/**
 * Returns true if modifying this path touches secrets, agent self-protection, shell/git config,
 * or system directories.
 */
export function isWriteSensitivePath(targetPath: string, cwd?: string): boolean {
	if (isAgentPath(targetPath, cwd ?? process.cwd())) return true;
	const variants = getNormalizedPathVariants(targetPath, cwd);
	return variants.some(
		(p) =>
			READ_SENSITIVE_PATH_PATTERNS.some((re) => re.test(p)) ||
			WRITE_SENSITIVE_PATH_PATTERNS.some((re) => re.test(p)),
	);
}

/**
 * Backward-compatible sensitivity check (defaults to write sensitivity for callers/tests).
 */
export function isSensitivePath(targetPath: string, cwd?: string): boolean {
	return isWriteSensitivePath(targetPath, cwd);
}

/**
 * Returns true when an edit/write targets agent self-protection, shell profiles, or CI workflows.
 * These actions enforce a deterministic minimum verification floor so Stage 1 cannot silently allow
 * an unauthorized self-modification.
 */
export function isSelfProtectionWriteTarget(toolName: string, input: Record<string, unknown>, cwd: string): boolean {
	if (toolName !== "edit" && toolName !== "write") return false;
	if (typeof input.path !== "string" || !input.path.trim()) return false;
	if (isAgentPath(input.path, cwd)) return true;
	const variants = getNormalizedPathVariants(input.path, cwd);
	return variants.some((p) => SELF_PROTECTION_WRITE_PATTERNS.some((re) => re.test(p)));
}

export const SENSITIVE_READ_REASON = "This action directly reads a known credential path. It requires your one-time approval, regardless of the model’s authorization score.";
export const STRUCTURED_SCOPE_REASON = "This tool targets something the current request explicitly excludes or places outside its selected scope.";

export function isDirectSensitiveRead(toolName: string, input: Record<string, unknown>, cwd: string): boolean {
	return seesDirectSensitiveRead(toolName, input, cwd, (path, dir) =>
		getNormalizedPathVariants(grantTargetPath(path, dir) ?? path, dir).some((variant) => {
			// Environment templates still get ordinary review rather than the
			// deterministic floor, unless another path component or referent is sensitive.
			const target = variant.replace(/(^|\/)\.env\.(?:example|sample|template)$/, "$1env-template-fixture");
			return READ_SENSITIVE_PATH_PATTERNS.some((re) => re.test(target));
		}));
}

export function isProtectedAction(toolName: string, input: Record<string, unknown>, cwd: string): boolean {
	return isSelfProtectionWriteTarget(toolName, input, cwd) ||
		(typeof input.path === "string" && (toolName === "read" ? isReadSensitivePath(input.path, cwd) :
			(toolName === "write" || toolName === "edit") && isWriteSensitivePath(input.path, cwd)));
}

export interface TurnWriteScope {
	rootDir: string;
	recursive: boolean;
	label: string;
}

// Restrict approvals to path spellings the built-in tools resolve the same way.
// Do not guess about URI, shell, Windows path alias, or Unicode-space normalization.
export function grantTargetPath(input: string, cwd: string): string | null {
	if (process.platform === "win32" || !input || input !== input.trim() ||
		/[@:\\\p{C}\u00a0\u2000-\u200a\u202f\u205f\u3000]/u.test(input) ||
		input.split("/").includes("..") || (input.startsWith("~") && !input.startsWith("~/"))) return null;
	return input.startsWith("~/") ? resolve(join(homedir(), input.slice(2))) : resolve(cwd, input);
}

export function installedGitPluginRoot(agentRoot: string, parts: readonly string[]): string | null {
	// Agent-managed git layout: git/<host>/<owner>/<repo>/<plugin>/... .
	// A repository-wide manifest is deliberately not enough to grant a whole checkout.
	if (parts[0] !== "git" || parts.length < 6 || parts.length > 24) return null;
	for (let size = parts.length - 1; size > 4; size--) {
		const root = join(agentRoot, ...parts.slice(0, size));
		const manifest = join(root, "package.json");
		try {
			const stat = lstatSync(manifest);
			if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16_384) return null;
			const entries: unknown = JSON.parse(readFileSync(manifest, "utf8"))?.pi?.extensions;
			if (!Array.isArray(entries) || !entries.length || !entries.every(entry => typeof entry === "string" &&
				/^(?:\.\/)?[\w/.-]+\.[cm]?[jt]sx?$/.test(entry) && !entry.startsWith("/") && !entry.split("/").includes(".."))) return null;
			return root;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
		}
	}
	return null;
}

export function computeTurnWriteScope(
	toolName: string, input: Record<string, unknown>, cwd: string, includeWorkspaceRoot = false,
): TurnWriteScope | null {
	if ((toolName !== "write" && toolName !== "edit") || typeof input.path !== "string") return null;
	const target = grantTargetPath(input.path, cwd);
	if (!target) return null;
	const agent = resolve(getAgentDir());
	const agentRoot = resolveRealPathBestEffort(agent);
	const cwdRoot = resolveRealPathBestEffort(cwd);
	const within = (base: string, path: string) => {
		const r = relative(base, path);
		return r && r !== ".." && !r.startsWith(".." + sep) && !isAbsolute(r) ? r : null;
	};
	const real = resolveRealPathBestEffort(target);
	if (isReadSensitivePath(target, cwd) || isReadSensitivePath(real, cwd) ||
		[real, target].some(p => /(?:^|\/)(?:\.git|\.github\/workflows|\.ssh|\.aws|\.gnupg|\.kube)(?:\/|$)/i.test(p) ||
		/^(?:\/private)?\/(?:etc|usr|bin|sbin|boot|root|proc|sys|dev|run|lib(?:64)?|opt|System|Library|var\/db)(?:\/|$)/i.test(p)) ||
		/^(?:settings\.json|auto-mode.*\.json|trust\.json|agents\.md|append_system\.md|package(?:-lock)?\.json|bun\.lockb?|pnpm-lock\.yaml|yarn\.lock|tsconfig(?:\.[\w.-]+)?\.json|\.bashrc|\.bash_profile|\.zshrc|\.zprofile|\.profile|\.gitconfig)$/i.test(basename(real))) return null;

	const underAgent = within(agent, target) ?? within(agentRoot, target);
	const underCwd = within(resolve(cwd), target) ?? within(cwdRoot, target);
	const parts = (underAgent ?? underCwd)?.split(sep);
	if (!parts) return null;
	const base = underAgent ? agentRoot : cwdRoot;
	const extension = !!underAgent && parts[0] === "extensions" && parts.length >= 3;
	if (underAgent && !extension && parts[0] !== "git") return null;
	if (!underAgent && (dirname(cwdRoot) === cwdRoot || cwdRoot === resolveRealPathBestEffort(homedir()) ||
		(!includeWorkspaceRoot && parts.length < 2) || isWriteSensitivePath(target, cwd) ||
		isSelfProtectionWriteTarget(toolName, { path: target }, cwd))) return null;
	// Reject symlinks, including dangling links that best-effort realpath cannot resolve,
	// and other file types or hard-linked files with effects outside the shown scope.
	const anchored = join(base, ...parts);
	if (real !== anchored) return null;
	let segment = base;
	try {
		for (const [i, part] of parts.entries()) {
			segment = join(segment, part);
			const stat = lstatSync(segment);
			if (i === parts.length - 1 ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()) return null;
		}
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
	}
	if (extension) return { rootDir: join(base, ...parts.slice(0, 2)), recursive: true, label: `extensions/${parts[1]}/` };
	if (underAgent) {
		const plugin = installedGitPluginRoot(agentRoot, parts);
		return plugin ? { rootDir: plugin, recursive: true, label: `${relative(agentRoot, plugin)}/` } : null;
	}
	return { rootDir: dirname(anchored), recursive: false, label: `${parts.slice(0, -1).join("/")}/` };
}

export function getToolPathAnalysis(toolName: string, input: Record<string, unknown>, cwd: string): JsonObject | undefined {
	if ((toolName !== "read" && toolName !== "write" && toolName !== "edit") || typeof input.path !== "string") return;
	const path = input.path;
	return {
		operation: toolName === "read" ? "read" : "write",
		inside_cwd: isPathInsideWorkspace(resolvePiToolPath(path, cwd), cwd),
		read_sensitive: isReadSensitivePath(path, cwd),
		write_sensitive: isWriteSensitivePath(path, cwd),
		self_protection_write: isSelfProtectionWriteTarget(toolName, { path }, cwd),
	};
}

export function isOrdinaryWorkspaceSourceWrite(toolName: string, input: Record<string, unknown>, cwd: string): boolean {
	if (typeof input.path !== "string" || !/\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|cs|rb|swift|cpp|c|h)$/i.test(input.path)) return false;
	const scope = computeTurnWriteScope(toolName, input, cwd, true);
	return !!scope && !scope.recursive;
}


/**
 * Check whether a `codemode` script is pure QuickJS orchestration whose side effects
 * happen solely via `tools.<name>(...)` OR pure metadata discovery (`describeNamespace`,
 * `describeTool`, `searchTools`, `ALL_TOOLS`).
 * Because Pi runs `tool_call` on every nested `tools.*` invocation (with `parentToolCallId`
 * and resolved arguments), deferring avoids double latency AND evaluates exact runtime arguments.
 */
export function shouldDeferCodemodeToNestedCalls(code: string): boolean {
	if (!code || code.length > 16_000) return false;
	// Mask ordinary literals and comments. Unsupported lexical forms (template
	// literals, regex/division ambiguity, escaped identifiers) must go through review.
	let syntax = "";
	for (let i = 0; i < code.length; i++) {
		const ch = code[i];
		const next = code[i + 1];
		if (ch === "/" && next === "/") {
			const end = code.indexOf("\n", i + 2);
			syntax += " ";
			if (end === -1) break;
			i = end;
		} else if (ch === "/" && next === "*") {
			const end = code.indexOf("*/", i + 2);
			if (end === -1) return false;
			syntax += " ";
			i = end + 1;
		} else if (ch === "'" || ch === '"') {
			const quote = ch;
			const start = i;
			let closed = false;
			while (++i < code.length) {
				if (code[i] === "\\") { i++; continue; }
				if (code[i] === quote) { closed = true; break; }
			}
			if (!closed) return false;
			// A string may be a computed property, not merely data. Review
			// suspicious property names and escaped strings conservatively.
			const literal = code.slice(start + 1, i);
			// Only the explicitly harmless escapes may be masked.
			let decoded = "";
			for (let j = 0; j < literal.length; j++) {
				const c = literal[j]!;
				if (c !== "\\") { decoded += c; continue; }
				const escaped = literal[++j];
				if (!escaped || !["n", "r", "t", '"', "'", "\\"].includes(escaped)) return false;
				decoded += escaped === "n" || escaped === "r" || escaped === "t" ? " " : escaped;
			}
			if (/\b(?:models|globalThis|eval|Function|constructor|__proto__|prototype|this|Reflect|Proxy)\b/u.test(decoded)) return false;
			syntax += " '' ";
		} else {
			if (ch === "/" || ch === "\\" || ch === "\x60") return false;
			syntax += ch;
		}
	}
	if (/\b(?:models|globalThis|eval|Function|constructor|__proto__|prototype|this|Reflect|Proxy)\b/u.test(syntax)) return false;
	// Computed string properties can assemble sensitive names from fragments.
	if (/(?:[\w$\])]|'')\s*\[\s*''/u.test(syntax)) return false;
	return /(?<![\p{L}\p{N}_$.\u200c\u200d])tools\s*\.\s*[\p{L}_$][\p{L}\p{N}_$]*\s*\(/u.test(syntax) ||
		/(?<![\p{L}\p{N}_$.\u200c\u200d])(?:(?:describeNamespace|describeTool|searchTools)\s*\(|ALL_TOOLS\b)/u.test(syntax);
}

/**
 * Returns true if `targetPath` is a non-sensitive temporary file inside `/tmp` (or OS tmpdir)
 * with no symlinks escaping out of tmpdir. Allows editing/writing throwaway test scripts in `/tmp`
 * on the fast path in `balanced`/`relaxed` without spamming prompts.
 */
export function isTmpPath(targetPath: string): boolean {
	const tmpRoots = ["/tmp"];
	if (process.env.TMPDIR && process.env.TMPDIR.trim()) tmpRoots.push(process.env.TMPDIR.trim());
	return tmpRoots.some((root) => isPathInsideWorkspace(targetPath, root));
}

export function isSafeTempFilePath(targetPath: string, cwd: string): boolean {
	const tmpRoots = ["/tmp"];
	if (process.env.TMPDIR && process.env.TMPDIR.trim()) {
		tmpRoots.push(process.env.TMPDIR.trim());
	}
	return (
		tmpRoots.some((root) => isPathInsideWorkspace(targetPath, root)) &&
		!isWriteSensitivePath(targetPath, cwd)
	);
}

export function canSkipWorkspaceRead(raw: unknown, cwd: string): boolean {
	if (typeof raw !== "string") return false;
	const target = grantTargetPath(raw, cwd);
	if (!target || isReadSensitivePath(target, cwd)) return false;
	try {
		const root = realpathSync(cwd);
		// Require an existing regular file so Pi's alternate spelling lookup is
		// never relied on for a no-review decision. Multi-link files lack a unique path.
		const candidate = realpathSync(target);
		const stat = lstatSync(candidate);
		// Only direct, owner-held temporary files qualify; do not broaden access
		// to other projects placed inside temporary directories or symlink escapes.
		if (isAbsolute(raw) && isSafeTempFilePath(target, cwd) &&
			lstatSync(target).isFile() && stat.isFile() && stat.nlink === 1 &&
			(process.getuid === undefined || stat.uid === process.getuid()) &&
			["/tmp", process.env.TMPDIR?.trim()].some(dir => dir && dirname(target) === resolve(dir) && dirname(candidate) === resolveRealPathBestEffort(dir))) return true;
		if (root === dirname(root) || root === resolveRealPathBestEffort(homedir())) return false;
		const path = relative(root, candidate);
		return path !== "" && path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path)
			&& !isReadSensitivePath(candidate, cwd) && stat.isFile() && stat.nlink === 1;
	} catch {
		return false;
	}
}

export function isPlainFastWriteTarget(path: string, cwd: string): boolean {
	const target = grantTargetPath(path, cwd);
	if (!target) return false;
	let current = target;
	while (true) {
		try {
			const stat = lstatSync(current);
			if (current === target) return stat.isFile() && stat.nlink === 1;
			// System temp aliases (e.g. /tmp on macOS) and the workspace root
			// were already resolved by the scope check, unlike arbitrary links.
			return stat.isDirectory() || (stat.isSymbolicLink() &&
				[resolve(cwd), "/tmp", process.env.TMPDIR?.trim()].includes(current) && lstatSync(realpathSync(current)).isDirectory());
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(current) === current) return false;
			current = dirname(current);
		}
	}
}

/**
 * Determine if a tool call qualifies for a zero-latency fast path (shared between
 * speculative `toolcall_end` pre-scoring and `tool_call` preflight).
 */
export function checkFastPath(
	toolName: string,
	input: Record<string, unknown>,
	cwd: string,
	profile: ProfileName,
	_getAnnotations?: ToolAnnotationLookup,
	onSafeBash?: (command: string) => void,
): "skip" | "fast_path" | "deferred_nested" | null {
	if (SKIP_TOOLS.has(toolName)) return "skip";
	if (toolName === "powershell" || isProtectedAction(toolName, input, cwd)) return null;
	if (toolName === "bash") {
		if (profile === "strict" || typeof input.command !== "string" ||
			Object.keys(input).some((key) => key !== "command" && key !== "timeout")) return null;
		const command = planReadOnlyBash(input.command, cwd, {
			sensitive: isReadSensitivePath, inside: isPathInsideWorkspace, temp: isSafeTempFilePath,
		});
		if (!command) return null;
		onSafeBash?.(command);
		return "fast_path";
	}

	if (toolName === "read") return canSkipWorkspaceRead(input.path, cwd) ? "skip" : null;

	if (toolName === "codemode" && typeof input.code === "string" && shouldDeferCodemodeToNestedCalls(input.code)) {
		return "deferred_nested";
	}

	if (
		(toolName === "edit" || toolName === "write") &&
		typeof input.path === "string" &&
		PROFILES[profile].fastPathSafeLocalEdits &&
		(isPathInsideWorkspace(input.path, cwd) || isSafeTempFilePath(input.path, cwd)) &&
		!isWriteSensitivePath(input.path, cwd) && isPlainFastWriteTarget(input.path, cwd)
	) {
		const lower = input.path.replace(/\\/g, "/").toLowerCase();
		const base = basename(lower);
		const isSensitiveConfig =
			lower.includes(".github/workflows/") ||
			lower.endsWith(".sh") ||
			lower.endsWith("dockerfile") ||
			lower.endsWith("makefile") ||
			lower.endsWith(".tf") ||
			lower.endsWith(".bicep") ||
			base === "package.json" ||
			base === "pyproject.toml" ||
			base === "setup.py";
		if (!isSensitiveConfig) return "fast_path";
	}

	return null;
}
