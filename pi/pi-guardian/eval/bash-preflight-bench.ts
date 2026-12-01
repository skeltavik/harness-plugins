import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mayUseReadOnlyBash, planReadOnlyBash } from "../src/bash-fast-path.ts";
import { __test } from "../src/index.ts";

const checks = { sensitive: __test.isReadSensitivePath, inside: __test.isPathInsideWorkspace, temp: () => false };
const root = mkdtempSync(join(tmpdir(), "guardian-fast-path-bench-"));
const p95 = (values: number[]) => values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]!.toFixed(3);
try {
  const src = join(root, "src");
  mkdirSync(src);
  for (let i = 0; i < 256; i++) writeFileSync(join(src, `entry-${i}.txt`), "fixture");
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  for (const command of ["git status --short", "rg -n fixture src"]) {
    if (!planReadOnlyBash(command, root, checks)) {
      console.log(`${command}: gated in the current environment; not measured`);
      continue;
    }
    const double: number[] = [];
    const single: number[] = [];
    for (let i = 0; i < 110; i++) {
      const trials = [
        { result: double, run: () => planReadOnlyBash(command, root, checks) && planReadOnlyBash(command, root, checks) },
        { result: single, run: () => mayUseReadOnlyBash(command) && planReadOnlyBash(command, root, checks) },
      ];
      if (i % 2) trials.reverse();
      for (const { result, run } of trials) {
        const start = performance.now();
        if (!run()) throw new Error("Benchmark fixture did not stay eligible");
        if (i >= 10) result.push(performance.now() - start);
      }
    }
    console.log(`${command}: two full checks p95 ${p95(double)} ms; syntax plus final check p95 ${p95(single)} ms`);
  }
} finally {
  rmSync(root, { force: true, recursive: true });
}
