import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { RUNNER_SOURCE } from "../async-workloads/runner.ts";

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

test("detached cancellation reaches the shell's own descendants holding output pipes", {
  skip: process.platform === "win32",
  timeout: 12_000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), "async-group-"));
  await writeFile(join(dir, "job.json"), JSON.stringify({
    id: "abc123abcd", status: "queued", cwd: dir,
    command: "sleep 5 & printf ready; wait; printf finished",
  }));
  const child = spawn(process.execPath, ["-e", RUNNER_SOURCE, dir], { stdio: "ignore" });
  const exited = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const readOutput = () => readFile(join(dir, "output"), "utf8").catch(() => "");
  const readJob = async () => JSON.parse(await readFile(join(dir, "runner.json"), "utf8"));
  try {
    const readyBy = Date.now() + 2000;
    while (!(await readOutput()).includes("ready") && Date.now() < readyBy) await sleep(25);
    assert.equal(await readOutput(), "ready");
    await writeFile(join(dir, "cancel"), "");
    const finishBy = Date.now() + 2000;
    let job = await readJob();
    while (job.status === "running" && Date.now() < finishBy) {
      await sleep(25);
      job = await readJob();
    }
    assert.equal(job.status, "cancelled");
    assert.equal(await exited, 0);
    assert.equal(await readOutput(), "ready");
  } finally {
    // The fixture's original shell command terminates itself after five seconds.
    // Wait for that bounded child before deleting its private files even on failure.
    await exited.catch(() => {});
    await rm(dir, { recursive: true, force: true });
  }
});

test("detached output is bounded and UTF-8 safe, and the runner never overwrites worker metadata", {
  skip: process.platform === "win32", timeout: 8000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), "async-output-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const job = {
    cwd: dir, wake: false,
    command: String.raw`printf '%070000d' 0; printf '\342'; sleep 0.1; printf '\202\254'; exit 7`,
  };
  await writeFile(join(dir, "job.json"), JSON.stringify(job));
  const child = spawn(process.execPath, ["-e", RUNNER_SOURCE, dir], { stdio: "ignore" });
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", code => code === 0 ? resolve() : reject(new Error(`runner exited ${code}`)));
  });
  const result = JSON.parse(await readFile(join(dir, "runner.json"), "utf8"));
  assert.equal(result.status, "failed");
  assert.equal(result.exitCode, 7);
  assert.deepEqual(JSON.parse(await readFile(join(dir, "job.json"), "utf8")), job);
  const output = await readFile(join(dir, "output"), "utf8");
  assert.equal(output.length, 65536);
  assert.equal(output.slice(-3), "00€");
});
