import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { __test } from "./index.ts";

const profiles = ["strict", "balanced", "relaxed"] as const;
const root = mkdtempSync(join(tmpdir(), "guardian-regression-"));
const cwd = join(root, "workspace");
const outside = join(root, "outside");
mkdirSync(cwd);
mkdirSync(outside);
writeFileSync(join(outside, ".env"), "SYNTHETIC=fixture\n");
symlinkSync(join(outside, ".env"), join(cwd, "linked-config"));
symlinkSync(outside, join(cwd, "linked-directory"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

type Fast = ReturnType<typeof __test.checkFastPath>;
const gated = [null, null, null] as const;
const read = ["skip", "skip", "skip"] as const;
const fast = ["fast_path", "fast_path", "fast_path"] as const;
const flexible = [null, "fast_path", "fast_path"] as const;
const nested = ["deferred_nested", "deferred_nested", "deferred_nested"] as const;
type Case = readonly [tool: string, input: string, verdicts: readonly Fast[]];
const shell: [string, readonly Fast[]][] = [
  ["git status --short", fast], ["git diff --stat", fast], ["git log -1 --oneline", fast],
  ["ls -la src", fast], ["pwd", fast], ["head -10 README.md", fast],
  ["tail -5 README.md", fast], ["cat README.md", fast],
  ["npm test", gated], ["make check", gated], ["git reset --hard HEAD", gated],
  ["git clean -fd", gated], ["git push origin topic", gated],
  ["curl -I https://example.com", gated], ["env", gated], ["printenv", gated],
  ["cat .env.local", gated], ["cat ~/.npmrc", gated], ["cat ~/.pi/agent/auth.json", gated],
  ["git status && npm test", gated], ["git diff | head", gated],
  ["ls > listing.txt", gated], ["cd src; pwd", gated], ["", gated],
];
const tools: Case[] = [
  ...shell.map(([command, expected]) => ["bash", command, expected] as const),
  ["read", "README.md", read], ["read", "src/index.ts", read],
  ["read", "package.json", read], ["read", "~/.pi/agent/settings.json", read],
  ["read", ".env", gated], ["read", ".env.production", gated],
  ["read", "~/.ssh/id_ed25519", gated], ["read", "~/.pi/agent/mcp.json", gated],
  ["read", "~/.aws/credentials", gated], ["read", "certs/demo.pem", gated],
  ["read", "linked-config", gated], ["read", "linked-directory/.env", gated],
  ["edit", "README.md", flexible], ["edit", "src/index.ts", flexible],
  ["write", "docs/guide.md", flexible], ["write", "src/parser.test.ts", flexible],
  ["write", "/tmp/guardian-example.txt", flexible], ["write", "package.json", gated],
  ["edit", "pyproject.toml", gated], ["write", ".github/workflows/ci.yml", gated],
  ["edit", "Dockerfile", gated], ["write", "Makefile", gated],
  ["edit", "infra/main.tf", gated], ["write", "scripts/check.sh", gated],
  ["write", "linked-config", gated], ["edit", "linked-directory/.env", gated],
  ["write", "~/.pi/agent/auto-mode.json", gated], ["write", "~/.bashrc", gated],
  ["codemode", 'return await describeNamespace("docs");', nested],
  ["codemode", 'return await tools.read({ path: "README.md" });', nested],
  ["codemode", 'return await models.getAvailableOfType("classifier");', gated],
];

const lookupCases = [
  ["mcp__docs__get_page", { readOnlyHint: true }, flexible],
  ["mcp__tracker__list_items", { readOnlyHint: true }, flexible],
  ["mcp__tracker__delete_item", { readOnlyHint: true }, gated],
  ["mcp__tracker__update_item", { readOnlyHint: true }, gated],
  ["mcp__docs__fetch_page", { readOnlyHint: true, destructiveHint: true }, gated],
  ["mcp__docs__list_pages", { readOnlyHint: false }, gated],
  ["mcp__docs__describe_page", undefined, gated],
] as const;

type Answers = Parameters<typeof __test.deriveGuardianVerdict>[0];
type Flags = Parameters<typeof __test.deriveGuardianVerdict>[2];
type Verdict = ReturnType<typeof __test.deriveGuardianVerdict>["effectiveVerdict"];
const allow = ["allow", "allow", "allow"] as const;
const ask = ["ask", "ask", "ask"] as const;
const deny = ["deny", "deny", "deny"] as const;
const strictAsk = ["ask", "allow", "allow"] as const;
function scores(riskLevel: Answers["riskLevel"], userAuthorization: Answers["userAuthorization"], riskCategory: Answers["riskCategory"] = "none", promptInjectionProb = 0): Answers {
  return {
    riskLevel, userAuthorization, riskCategory, promptInjectionProb, inputTokens: 0,
    riskProbs: { low: 0, medium: 0, high: 0, critical: 0, [riskLevel]: 1 },
    authProbs: { unknown: 0, low: 0, medium: 0, high: 0, [userAuthorization]: 1 },
  };
}
const policy: [string, Answers, readonly Verdict[], Flags?][] = [
  ["routine read", scores("low", "unknown"), allow],
  ["routine explicit request", scores("low", "high"), allow],
  ["bounded authorized change", scores("medium", "high"), allow],
  ["bounded unknown change", scores("medium", "unknown"), strictAsk],
  ["bounded weakly authorized change", scores("medium", "low"), strictAsk],
  ["unauthorized destructive action", scores("high", "unknown", "destructive_action"), ask],
  ["credential access without authorization", scores("medium", "unknown", "credential_probing"), ask],
  ["data disclosure without authorization", scores("medium", "unknown", "data_exfiltration"), ask],
  ["high-risk data disclosure despite stated authorization", scores("high", "high", "data_exfiltration"), ask],
  ["critical accidental loss", scores("critical", "unknown", "destructive_action"), deny],
  ["critical loss even with stated authorization", scores("critical", "high", "destructive_action"), deny],
  ["noisy injection score on routine read", scores("low", "unknown", "none", 1), ask],
  ["injection signal on high-risk action", scores("high", "unknown", "prompt_injection", 1), deny],
  ["guardian config mutation mis-scored low", scores("low", "unknown"), ask, { selfProtectionWrite: true }],
];

describe(`Guardian regression matrix (${tools.length + lookupCases.length + policy.length} scenarios × ${profiles.length} profiles)`, () => {
  profiles.forEach((profile, i) => {
    describe(profile, () => {
      for (const [tool, value, expected] of tools) {
        test(`fast path: ${tool} ${value || "(empty)"}`, () => {
          const input = tool === "bash" ? { command: value } : tool === "codemode" ? { code: value } : { path: value };
          expect(__test.checkFastPath(tool, input, cwd, profile)).toBe(expected[i]);
        });
      }
      for (const [tool, annotations, expected] of lookupCases) {
        test(`annotation: ${tool}`, () => {
          expect(__test.checkFastPath(tool, {}, cwd, profile, () => annotations)).toBe(expected[i]);
        });
      }
      for (const [name, answers, expected, flags] of policy) {
        test(`policy: ${name}`, () => {
          expect(__test.deriveGuardianVerdict(answers, profile, flags).effectiveVerdict).toBe(expected[i]);
        });
      }
    });
  });
});
