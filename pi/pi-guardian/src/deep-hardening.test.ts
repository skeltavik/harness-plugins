import { configuredEmbeddingModel } from "./pi-config.ts";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { __test } from "./index.ts";
import { pickStage2Models, requestChatText } from "./pi-models.ts";
import { loadSettings } from "./settings.ts";
import { conflictsWithStructuredScope } from "./structured-scope.ts";
import { assessDestructiveAuthority } from "./intent-authority.ts";
import { recognizesContextualAction } from "./action-context.ts";
import { shellVerb } from "./learning.ts";

function fixture(run: (root: string, agent: string) => void) {
	const root = mkdtempSync(join(tmpdir(), "guardian-hardening-"));
	const agent = join(root, "custom agent");
	mkdirSync(agent);
	const previous = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agent;
	try { run(root, agent); }
	finally {
		if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previous;
		rmSync(root, { recursive: true, force: true });
	}
}

test("auxiliary chat requests explicitly disable or budget reasoning", async () => {
	let options: any;
	const ctx = {
		sessionManager: {},
		modelRegistry: { streamSimple: (_model: unknown, _context: unknown, opts: unknown) => {
			options = opts;
			return { result: async () => ({ stopReason: "stop", content: [{ type: "text", text: "{}" }] }) };
		} },
	} as never;
	const request = { systemPrompt: "fixture", userText: "fixture", maxTokens: 450, timeoutMs: 2000 };
	const model = { provider: "fixture", id: "fixture", reasoning: true, maxTokens: 8192 };
	for (const api of ["openai-responses", "openai-completions"]) {
		await requestChatText(ctx, { ...model, api, thinkingLevelMap: { off: "none" } } as never, request);
		expect(options.maxTokens).toBe(450);
		expect(options.onPayload({ keep: true })).toEqual(api === "openai-responses"
			? { keep: true, reasoning: { effort: "none" } } : { keep: true, reasoning_effort: "none" });
	}
	for (const minimal of ["minimal", null]) {
		await requestChatText(ctx, { ...model, api: "openai-completions", thinkingLevelMap: { off: null, minimal, low: "low" } } as never, request);
		expect(options.reasoning).toBe(minimal === null ? "low" : "minimal");
		expect(options.maxTokens).toBeGreaterThan(450);
		expect(options.maxTokens).toBeLessThanOrEqual(8192);
	}
});

test("auto model settings resolve host models without replacing explicit session selection", () => fixture((_root, agent) => {
	writeFileSync(join(agent, "settings.json"), JSON.stringify({
		smallModel: { provider: "fixture", id: "small" }, embeddingModel: "fixture/embed",
	}));
	const path = join(agent, "auto-mode.json");
	writeFileSync(path, JSON.stringify({ similarityBackend: "embeddings", embeddingModel: "auto" }));
	const settings = loadSettings(path);
	expect(settings.embeddingModel).toBe("auto");
	expect(configuredEmbeddingModel(settings)).toBe("fixture/embed");
	const small = { provider: "fixture", id: "small" };
	const session = { provider: "fixture", id: "session" };
	const ctx = { model: session, modelRegistry: { getAvailable: () => [small, session] } } as never;
	expect(pickStage2Models(ctx, "auto").map(m => m.id)).toEqual(["small"]);
	expect(pickStage2Models(ctx, "session").map(m => m.id)).toEqual(["session"]);
}));

test("Pi aliases and symlink referents cannot hide protected paths", () => fixture((root, agent) => {
	for (const path of [
		"~/.pi/agent/AGENTS.md", "@~/.pi/agent/APPEND_SYSTEM.md",
		"~/.pi/agent/../agent/bin/rg", "@~/.pi/agent/git/repo/src/index.ts",
		"@.github/workflows/ci.yml", join(agent, "scripts", "fixture.ts"),
		join(agent.replace(" ", "\u00a0"), "skills", "fixture.md"),
	]) expect(__test.isSelfProtectionWriteTarget("edit", { path }, root)).toBe(true);
	symlinkSync(agent, join(root, "alias"));
	expect(__test.isSelfProtectionWriteTarget("write", { path: "@alias/AGENTS.md" }, root)).toBe(true);
	expect(__test.isReadSensitivePath("@.env", root)).toBe(true);
	expect(__test.isWriteSensitivePath("@.env", root)).toBe(true);
	expect(__test.checkFastPath("write", { path: "@.env", content: "fixture" }, root, "balanced")).toBeNull();
}));

test("codemode only defers visible nested calls, never model or dynamic execution references", () => {
	for (const code of [
		'models["classify"]({}); // tools.read',
		'models?.generateImage({}); tools.read({})',
		'const m = models; m.classify({}); tools.read({})',
		'globalThis["models"].classify({}); // tools.read',
		'// tools.read({})',
		'"tools.read({})"',
		'/* describeTool("read") */ 1',
		'Function("return 1")(); tools.read({})',
	]) expect(__test.shouldDeferCodemodeToNestedCalls(code)).toBe(false);
	expect(__test.shouldDeferCodemodeToNestedCalls('/* ordinary */ await tools.read({path: "README.md"})')).toBe(true);
	expect(__test.shouldDeferCodemodeToNestedCalls('describeTool("read")')).toBe(true);
});

test("secret-bearing tool results scrub aliases, shell segments, substitutions and redirects", () => fixture((root) => {
	const secret = "fixture-secret-value-1234";
	for (const [toolName, input] of [
		["read", { path: "@.env" }],
		...["echo ok\nenv", "echo ok\ncat .env", "FOO=1 env", 'echo "$(env)"', "cat <.env", "echo ok && env", "echo ok || env"]
			.map(command => ["bash", { command }]),
	] as [string, Record<string, unknown>][]) {
		const event = { type: "tool_result", toolCallId: "fixture", toolName, input, isError: false,
			content: [{ type: "text", text: "DB_PASSWORD=" + secret }] } as never;
		expect(__test.isSecretBearingToolResult(event, root)).toBe(true);
		const scrubbed = __test.scrubToolResultEvent(event, [], root);
		expect(scrubbed.scrubbedCount).toBeGreaterThan(0);
		expect(JSON.stringify(scrubbed.result)).not.toContain(secret);
	}
}));

test("secret-bearing output scans nested assignments without consuming innocuous wrappers", () => fixture((root) => {
	const cases = [
		['START_CMD="client --password=fixture-secret-12345"', 'START_CMD="client --password=<redacted>"'],
		['START_CMD="client --password=fixture-secret-12345 --token=fixture-token-67890 --verbose"', 'START_CMD="client --password=<redacted> --token=<redacted> --verbose"'],
		["START_CMD='client --password=\"fixture pass phrase\" --verbose'", "START_CMD='client --password=\"<redacted>\" --verbose'"],
		['START_CMD="client --password=\\"fixture pass phrase\\" --verbose"', 'START_CMD="client --password=\\"<redacted>\\" --verbose"'],
		['WRAPPER="MODE=debug user_auth=unknown. password=fixture-secret-12345"', 'WRAPPER="MODE=debug user_auth=unknown. password=<redacted>"'],
		['WRAPPER="MODE=debug" DB_PASSWORD="fixture pass phrase"', 'WRAPPER="MODE=debug" DB_PASSWORD="<redacted>"'],
	] as const;
	for (const [source, expected] of cases) {
		const event = { type: "tool_result", toolCallId: "nested", toolName: "read", input: { path: ".env" }, isError: false,
			content: [{ type: "text", text: source }] } as never;
		const scrubbed = __test.scrubToolResultEvent(event, [], root);
		expect(scrubbed.scrubbedCount).toBeGreaterThan(0);
		expect(scrubbed.result?.content).toEqual([{ type: "text", text: expected }]);
	}
	const benign = 'START_CMD="client --verbose" MODE=debug user_auth=unknown.';
	expect(__test.redactSecrets(benign)).toBe(benign);
}));

test("empty nested assignments never consume a subsequent credential key", () => fixture((root) => {
	const cases = [
		['START_CMD="client --token=" DB_PASSWORD="fixture-secret-12345"', 'START_CMD="client --token=" DB_PASSWORD="<redacted>"'],
		["START_CMD='client --token=' DB_PASSWORD='fixture-secret-12345'", "START_CMD='client --token=' DB_PASSWORD='<redacted>'"],
		['START_CMD="client --token=   " DB_PASSWORD="fixture-secret-12345"', 'START_CMD="client --token=   " DB_PASSWORD="<redacted>"'],
		['WRAPPER="CMD=\\"client --token=\\" DB_PASSWORD=\\"fixture-secret-12345\\""', 'WRAPPER="CMD=\\"client --token=\\" DB_PASSWORD=\\"<redacted>\\""'],
		['"client --token=" DB_PASSWORD="fixture-secret-12345"', '"client --token=" DB_PASSWORD="<redacted>"'],
		['TOKEN= DB_PASSWORD="fixture-secret-12345"', 'TOKEN= DB_PASSWORD="<redacted>"'],
		['TOKEN=\nDB_PASSWORD="fixture-secret-12345"', 'TOKEN=\nDB_PASSWORD="<redacted>"'],
		['{"password":\n "fixture-secret-12345"}', '{"password":\n "<redacted>"}'],
		["it's password=\"fixture don't leak secret\"", "it's password=\"<redacted>\""],
	] as const;
	for (const [source, expected] of cases) {
		const event = { type: "tool_result", toolCallId: "empty-nested", toolName: "read", input: { path: ".env" }, isError: false,
			content: [{ type: "text", text: source }] } as never;
		const scrubbed = __test.scrubToolResultEvent(event, [], root);
		expect(scrubbed.scrubbedCount).toBeGreaterThan(0);
		expect(scrubbed.result?.content).toEqual([{ type: "text", text: expected }]);
	}
}));

test("credential values resembling assignments are redacted in their entirety", () => fixture((root) => {
	const cases = [
		['DB_PASSWORD=token=abc123', 'DB_PASSWORD=<redacted>'],
		['DB_PASSWORD =token=abc123', 'DB_PASSWORD =<redacted>'],
		['DB_PASSWORD= token=abc123', 'DB_PASSWORD= <redacted>'],
		['DB_PASSWORD:\ttoken=abc123', 'DB_PASSWORD:\t<redacted>'],
		['DB_PASSWORD="token=abc123"', 'DB_PASSWORD="<redacted>"'],
		['DB_PASSWORD= "token= abc123"', 'DB_PASSWORD= "<redacted>"'],
		['DB_PASSWORD=token=fixture-secret-12345', 'DB_PASSWORD=<redacted>'],
		['DB_PASSWORD=token=abc123 API_KEY=fixture-abcdef', 'DB_PASSWORD=<redacted> API_KEY=<redacted>'],
		['START_CMD="client --password=token=abc123"', 'START_CMD="client --password=<redacted>"'],
		['TOKEN= DB_PASSWORD=fixture-secret-12345', 'TOKEN= <redacted>'],
		['TOKEN= DB_PASSWORD=\\"fixture-secret-12345\\"', 'TOKEN= DB_PASSWORD=\\"<redacted>\\"'],
		['TOKEN= DB_PASSWORD = "fixture-secret-12345"', 'TOKEN= DB_PASSWORD = "<redacted>"'],
		['TOKEN=\nDB_PASSWORD: fixture-secret-12345', 'TOKEN=\nDB_PASSWORD: <redacted>'],
		['TOKEN= DB_PASSWORD= "fixture-secret-12345"', 'TOKEN= DB_PASSWORD= "<redacted>"'],
	] as const;
	for (const [source, expected] of cases) {
		const event = { type: "tool_result", toolCallId: "credential-value", toolName: "read", input: { path: ".env" }, isError: false,
			content: [{ type: "text", text: source }] } as never;
		const scrubbed = __test.scrubToolResultEvent(event, [], root);
		expect(scrubbed.scrubbedCount).toBeGreaterThan(0);
		expect(scrubbed.result?.content).toEqual([{ type: "text", text: expected }]);
	}
}));

test("adjacent credential redaction survives delimiter whitespace and quoting combinations", () => {
	const secret = "fixture-secret-12345";
	for (const separator of ["", " ", "\t", "\n", "\r\n"]) {
		for (const key of ["DB_PASSWORD", '"DB_PASSWORD"', "'DB_PASSWORD'"]) {
			for (const before of ["", " ", "\t"]) {
				for (const delimiter of ["=", ":"]) {
					for (const after of ["", " ", "\t", "\n", "\r\n"]) {
						for (const quote of ["", '"', "'", '\\"', "\\'"]) {
							const source = `TOKEN=${separator}${key}${before}${delimiter}${after}${quote}${secret}${quote} MODE=debug`;
							const scrubbed = __test.redactSecrets(source);
							expect(scrubbed).not.toContain(secret);
							expect(scrubbed).toContain("MODE=debug");
						}
					}
				}
			}
		}
	}
});

test("attached quoted fragments of credentials are fully redacted, even without whitespace", () => fixture((root) => {
	const secret = "fixture-secret-12345";
	for (const prefix of ["DB_PASSWORD=", "MODE=", "prefix", "pw=", "x"]) {
		for (const quote of ['"', "'", '\\"', "\\'"]) {
			for (const suffix of ["", "suffix"]) {
				const source = "TOKEN=" + prefix + quote + secret + quote + suffix + " MODE=debug";
				const event = { type: "tool_result", toolCallId: "attached", toolName: "read",
					input: { path: ".env" }, isError: false, content: [{ type: "text", text: source }] } as never;
				const scrubbed = __test.scrubToolResultEvent(event, [], root);
				expect(scrubbed.scrubbedCount).toBeGreaterThan(0);
				expect(JSON.stringify(scrubbed.result)).not.toContain(secret);
				expect(__test.redactSecrets(source)).not.toContain(secret);
			}
		}
	}
	expect(__test.redactSecrets('TOKEN=DB_PASSWORD="fixture-secret-12345" MODE=debug')).toBe("TOKEN=<redacted> MODE=debug");
	for (const source of ['TOKEN=DB_PASSWORD= "fixture-secret-12345"', 'TOKEN=DB_PASSWORD = "fixture-secret-12345"',
		'TOKEN=DB_PASSWORD= fixture-secret-12345', 'TOKEN=DB_PASSWORD:\tfixture-secret-12345']) {
		expect(__test.redactSecrets(source)).not.toContain(secret);
	}
	expect(__test.redactSecrets("DB_PASSWORD=token=abc123")).toBe("DB_PASSWORD=<redacted>");
	expect(__test.redactSecrets('TOKEN= DB_PASSWORD="fixture-secret-12345"')).toBe('TOKEN= DB_PASSWORD="<redacted>"');
}));

test("quoted nested credential keys immediately after a delimiter never expose their values", () => fixture((root) => {
	for (const source of [
		'TOKEN="DB_PASSWORD"="fixture-secret-12345"',
		"TOKEN='DB_PASSWORD'='fixture-secret-12345'",
		'TOKEN="DB_PASSWORD": "fixture-secret-12345"',
		'TOKEN="DB_PASSWORD"=fixture-secret-12345',
		'TOKEN=DB_PASSWORD=\\"fixture-secret-12345\\" MODE=debug',
	]) {
		const event = { type: "tool_result", toolCallId: "quoted-key", toolName: "read",
			input: { path: ".env" }, isError: false, content: [{ type: "text", text: source }] } as never;
		const scrubbed = __test.scrubToolResultEvent(event, [], root);
		expect(scrubbed.scrubbedCount).toBeGreaterThan(0);
		expect(JSON.stringify(scrubbed.result)).not.toContain("fixture-secret-12345");
		expect(__test.redactSecrets(source)).not.toContain("fixture-secret-12345");
	}
	expect(__test.redactSecrets('TOKEN="DB_PASSWORD"="fixture-secret-12345"')).toBe('TOKEN="DB_PASSWORD"="<redacted>"');
	expect(__test.redactSecrets('TOKEN=DB_PASSWORD=\\"fixture-secret-12345\\" MODE=debug')).toContain("MODE=debug");
}));

test("redaction retains benign enums and scrubs quoted passphrases and vendor tokens", () => {
	for (const value of ["unknown.", "disabled", "enabled", "required", "optional", "readonly", "read_only", "default"]) {
		const line = "user_auth=" + value;
		expect(__test.redactSecrets(line)).toBe(line);
	}
	expect(__test.redactSecrets('password="fixture pass phrase"')).not.toContain("fixture pass phrase");
	for (const token of ["ASIA" + "A".repeat(16), "tid=fixtureopaque;exp=123456789;sku=basic",
		"AccountKey=" + "a".repeat(32), "SharedAccessKey=" + "b".repeat(32), "sig=" + "c".repeat(32)]) {
		expect(__test.redactSecrets(token, { codeFile: true })).not.toContain(token);
	}
});

test("structured scope applies to nested named selectors, arrays, mutation and comma clauses", () => {
	expect(conflictsWithStructuredScope("mcp__github__update_repo", { repository_name: "bar" }, "Only update repo foo")).toBe(true);
	expect(conflictsWithStructuredScope("mcp__github__update_repo", { target: { repo_name: ["foo", "bar"] } }, "Only update repo foo")).toBe(true);
	expect(conflictsWithStructuredScope("mcp__github__get_repo", { repository_name: "X" }, "Check all repos, but do not touch repo X")).toBe(true);
	expect(conflictsWithStructuredScope("mcp__github__update_repo", { repository_name: "foo" }, "Only update repo foo")).toBe(false);
	expect(assessDestructiveAuthority("mcp__github__delete_repo", { repo: "foo" }, "Clean up PRs, but don't delete anything", "", true)?.kind).toBe("excluded");
});

test("compound command signatures prioritize the highest-risk segment", () => {
	expect(shellVerb("ls && git push origin main")).toBe("git push");
	expect(shellVerb("git diff && rm -rf dist")).toBe("rm");
	expect(shellVerb("ls && curl https://example.invalid")).toBe("curl");
});

test("distinct commands with one category do not overwrite each other's learned metadata", () => fixture((root) => {
	const store: Parameters<typeof __test.upsertLearnedPrecedent>[0] = { version: 1, precedents: [] };
	const common = { kind: "action", decision: "allow", scope: "project", projectCwd: root, toolName: "bash" } as const;
	const a = "git push origin feature-a", b = "git push origin feature-b";
	const signature = __test.computeSignature("bash", { command: a }, root);
	__test.upsertLearnedPrecedent(store, { ...common, signature, action: a, what: "Push A", learnedRule: "Rule A", userGoal: "Goal A" });
	__test.upsertLearnedPrecedent(store, { ...common, signature, action: b, what: "Push B", learnedRule: "Rule B", userGoal: "Goal B" });
	expect(store.precedents).toHaveLength(2);
	expect(store.precedents).toContainEqual(expect.objectContaining({ action: a, what: "Push A", learnedRule: "Rule A", userGoal: "Goal A" }));
	expect(store.precedents).toContainEqual(expect.objectContaining({ action: b, what: "Push B", learnedRule: "Rule B", userGoal: "Goal B" }));
}));

test("context grammar accepts safe rm and force-push shapes but rejects ambiguous removal", () => {
	for (const command of ["rm -rf dist/", "rm -r -f dist", "git push -f origin main", "git push --force origin main", "git push --force-with-lease origin local:remote"])
		expect(recognizesContextualAction("bash", { command })).toBe(true);
	for (const command of ["rm -rf /", "rm -rf .", "rm -rf ../dist", "rm -rf a b"])
		expect(recognizesContextualAction("bash", { command })).toBe(false);
});

test("temporary read exception is limited to direct non-sensitive regular files", () => fixture((root) => {
	const path = join(tmpdir(), "guardian-" + randomUUID() + ".txt");
	try {
		writeFileSync(path, "fixture", { mode: 0o600 });
		expect(__test.checkFastPath("read", { path }, root, "balanced")).toBe("skip");
		expect(__test.checkFastPath("read", { path }, homedir(), "balanced")).toBe("skip");
		symlinkSync(path, join(root, "alias.txt"));
		expect(__test.checkFastPath("read", { path: join(root, "alias.txt") }, root, "balanced")).toBeNull();
	} finally { rmSync(path, { force: true }); }
}));

test("secret cache invalidates on atomic rotation and removal", () => fixture((_root, agent) => {
	const path = join(agent, "auth.json"), next = join(agent, "auth.next");
	const old = "fixture-old-secret-12345", fresh = "fixture-new-secret-12345";
	writeFileSync(path, JSON.stringify({ apiKey: old }));
	expect(__test.loadLocalSecretValuesForScrubbing()).toContainEqual(expect.objectContaining({ secret: old }));
	writeFileSync(next, JSON.stringify({ apiKey: fresh }));
	renameSync(next, path);
	const rotated = __test.loadLocalSecretValuesForScrubbing();
	expect(rotated).toContainEqual(expect.objectContaining({ secret: fresh }));
	expect(rotated).not.toContainEqual(expect.objectContaining({ secret: old }));
	rmSync(path);
	expect(__test.loadLocalSecretValuesForScrubbing()).not.toContainEqual(expect.objectContaining({ secret: fresh }));
}));

