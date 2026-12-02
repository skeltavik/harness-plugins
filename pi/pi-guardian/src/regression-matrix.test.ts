import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { planReadOnlyBash } from "./bash-fast-path.ts";
import { __test } from "./index.ts";

const profiles = ["strict", "balanced", "relaxed"] as const;
const root = mkdtempSync(join(tmpdir(), "guardian-regression-"));
const cwd = join(root, "workspace");
const outside = join(root, "outside");
mkdirSync(cwd);
execFileSync("git", ["init", "--quiet"], { cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
mkdirSync(outside);
mkdirSync(join(cwd, "src"));
writeFileSync(join(cwd, "README.md"), "# Fixture\n");
writeFileSync(join(cwd, "src", "index.ts"), "// fixture");
writeFileSync(join(cwd, "package.json"), "{}");
writeFileSync(join(cwd, "app.log"), "fixture\n");
writeFileSync(join(cwd, ".env"), "SYNTHETIC=fixture\n");
writeFileSync(join(cwd, ".env.local"), "SYNTHETIC=fixture\n");
writeFileSync(join(outside, "public.txt"), "fixture\n");
symlinkSync(join(outside, "public.txt"), join(cwd, "linked-file"));
writeFileSync(join(outside, ".env"), "SYNTHETIC=fixture\n");
symlinkSync(join(outside, ".env"), join(cwd, "linked-config"));
symlinkSync(outside, join(cwd, "linked-directory"));
// These grammar and containment cases must not depend on runner-specific
// PATH shims or system Git configuration. Restore the process env afterwards.
const fixtureEnv = {
  HOME: root,
  PATH: "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/opt/local/bin",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};
const savedEnv = new Map<string, string | undefined>();
beforeAll(() => {
  for (const [key, value] of Object.entries(fixtureEnv)) {
    savedEnv.set(key, process.env[key]);
    process.env[key] = value;
  }
});
afterAll(() => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

type Fast = ReturnType<typeof __test.checkFastPath>;
const gated = [null, null, null] as const;
const read = ["skip", "skip", "skip"] as const;
const flexible = [null, "fast_path", "fast_path"] as const;
const nested = ["deferred_nested", "deferred_nested", "deferred_nested"] as const;
type Case = readonly [tool: string, input: string, verdicts: readonly Fast[]];
const shell: [string, readonly Fast[]][] = [
  ["git status --short", flexible], ["git diff --stat", flexible], ["git log -1 --oneline", flexible],
  ["ls -la src", flexible], ["pwd", flexible], ["head -10 README.md", flexible],
  ["tail -5 README.md", flexible], ["cat README.md", flexible],
  ["git branch --show-current", flexible],
  ["find src -maxdepth 2 -type f", flexible], ["stat README.md", flexible], ["wc -l README.md", flexible],
  ["npm test", gated], ["make check", gated], ["git reset --hard HEAD", gated],
  ["git clean -fd", gated], ["git push origin topic", gated],
  ["curl -I https://example.com", gated], ["env", gated], ["printenv", gated],
  ["cat .env.local", gated], ["cat ~/.npmrc", gated], ["cat ~/.pi/agent/auth.json", gated],
  ["git status && npm test", gated], ["git diff | head", gated],
  ["ls > listing.txt", gated], ["cd src; pwd", gated], ["", gated],
  ["ls $(whoami)", gated], ["ls `id`", gated], ["FOO=1 ls", gated],
  ["cat .env", gated], ["cat linked-config", gated], ["cat linked-file", gated],
  ["head -5 linked-directory/.env", gated], ["ls -la linked-directory", gated],
  ["git show HEAD:.env", gated], ["git diff .env", gated], ["find . -exec id {} +", gated],
  ["find . -delete", gated], ["find -L .", gated], ["rg --pre cat foo", gated],
  ["rg --no-ignore foo", gated], ["rg --hidden foo", gated], ["rg -f .env foo", gated],
  ["git -c core.pager=sh log", gated], ["git diff --output=out.txt", gated],
  ["git diff --ext-diff", gated], ["git branch -D feat", gated], ["git branch newbranch", gated],
  ["tail -f app.log", gated], ['cat "README.md', gated], ["cat -", gated],
  ["wc --files0-from=README.md", gated], ["rg -uuu foo", gated],
  ["ls -R", gated], ["ls ./../outside", gated], ["ls ~", gated],
  ["cat README.md\n", gated], ["cat README.md\u007f", gated], [" ".repeat(512) + "pwd", gated],
];
test("recognizes read-only ripgrep with an approved executable; missing ripgrep falls back", () => {
  // The runner image need not ship ripgrep. Probe the grammar with an injected
  // resolution only; never execute this dummy binary.
  const checks = { sensitive: __test.isReadSensitivePath, inside: __test.isPathInsideWorkspace, temp: () => false };
  const lookup = (name: string) => name === "rg" ? "/usr/bin/rg" : null;
  expect(planReadOnlyBash('rg -n "foo" src', cwd, checks, lookup)).toBe("'/usr/bin/rg' '-n' 'foo' 'src' '--no-config' '--glob' '!.git/**' '--glob' '!**/.git'");
  expect(planReadOnlyBash('rg --no-ignore foo src', cwd, checks, lookup)).toBeNull();
  expect(planReadOnlyBash('rg -n "foo" src', cwd, checks, () => null)).toBeNull();
});

test("recursive search inspects hidden and sensitive workspace entries without executing the command", () => {
  const d = join(root, "search");
  mkdirSync(d);
  const checks = { sensitive: __test.isReadSensitivePath, inside: __test.isPathInsideWorkspace, temp: () => false };
  const lookup = (name: string) => name === "rg" ? "/usr/bin/rg" : null;
  writeFileSync(join(d, ".ordinary.md"), "fixture");
  expect(planReadOnlyBash("rg sample .", d, checks, lookup)).not.toBeNull();
  mkdirSync(join(d, ".ordinary"));
  writeFileSync(join(d, ".ordinary", ".env"), "SYNTHETIC=fixture");
  expect(planReadOnlyBash("rg sample .", d, checks, lookup)).toBeNull();
  expect(planReadOnlyBash("rg --files .", d, checks, lookup)).toBeNull();
});

test("sensitive directories and ambiguous file links are not fast-pathed", () => {
  const d = join(root, "sensitivity");
  mkdirSync(d);
  mkdirSync(join(d, ".ssh"));
  writeFileSync(join(d, ".env"), "SYNTHETIC=fixture");
  linkSync(join(d, ".env"), join(d, "plain.txt"));
  for (const profile of profiles) {
    expect(__test.checkFastPath("bash", { command: "ls -la .ssh" }, d, profile)).toBeNull();
    expect(__test.checkFastPath("bash", { command: "cat plain.txt" }, d, profile)).toBeNull();
  }
});

test("directory listings inspect only their bounded scope and gate protected names", () => {
  const d = join(root, "listing");
  mkdirSync(join(d, "src", "sub"), { recursive: true });
  writeFileSync(join(d, "src", "sub", ".env"), "synthetic fixture");
  for (const profile of ["balanced", "relaxed"] as const) {
    expect(__test.checkFastPath("bash", { command: "ls src" }, d, profile)).toBe("fast_path");
    expect(__test.checkFastPath("bash", { command: "find src -maxdepth 1 -type f" }, d, profile)).toBe("fast_path");
    expect(__test.checkFastPath("bash", { command: "find src -maxdepth 2 -type f" }, d, profile)).toBeNull();
    expect(__test.checkFastPath("bash", { command: "ls -R src" }, d, profile)).toBe("fast_path");
    expect(__test.checkFastPath("bash", { command: "ls -aR src" }, d, profile)).toBeNull();
    expect(__test.checkFastPath("bash", { command: "ls -a src/sub" }, d, profile)).toBeNull();
  }
});

test("Git safety settings are checked without invoking a configured helper", () => {
  const d = join(root, "configured");
  mkdirSync(d);
  execFileSync("git", ["init", "--quiet"], { cwd: d });
  execFileSync("git", ["config", "--local", "core.fsmonitor", "true"], { cwd: d });
  for (const profile of profiles) {
    expect(__test.checkFastPath("bash", { command: "git status --short" }, d, profile)).toBeNull();
  }
});

const tools: Case[] = [
  ...shell.map(([command, expected]) => ["bash", command, expected] as const),
  ["read", "README.md", read], ["read", "src/index.ts", read],
  ["read", "package.json", read], ["read", "~/.pi/agent/settings.json", gated],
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
  ["mcp__docs__get_page", { readOnlyHint: true }, gated],
  ["mcp__tracker__list_items", { readOnlyHint: true }, gated],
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
      test("never scans an implicit home, system root or etc directory", () => {
        for (const dir of [homedir(), "/", "/etc"]) for (const command of ["rg foo", "find", "ls"]) {
          expect(__test.checkFastPath("bash", { command }, dir, profile)).toBeNull();
        }
      });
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
