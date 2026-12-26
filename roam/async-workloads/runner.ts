// A detached Node process, independent of the worker. Only the worker writes job.json
// (including wake preferences); the runner publishes progress and its final receipt separately.
export const RUNNER_SOURCE = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");
const dir = process.argv[1];
const file = (name) => path.join(dir, name);
const job = JSON.parse(fs.readFileSync(file("job.json"), "utf8"));
function write(name, value) {
  const next = file(name + ".next");
  fs.writeFileSync(next, value, { mode: 0o600 });
  fs.renameSync(next, file(name));
}
function save(change) {
  write("runner.json", JSON.stringify({ runnerPid: process.pid, beat: Date.now(), ...change }));
}
if (fs.existsSync(file("cancel"))) {
  save({ status: "cancelled", finished: Date.now() });
  process.exit(0);
}
save({ status: "running" });
let output = "";
let pending;
function flush() {
  clearTimeout(pending);
  pending = undefined;
  write("output", output);
}
function append(chunk) {
  const text = chunk.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, "");
  if (!text) return;
  output = (output + text).slice(-65536).replace(/^[\udc00-\udfff]/, "");
  pending ??= setTimeout(flush, 100);
}
const child = cp.spawn("/bin/sh", ["-c", job.command], {
  cwd: job.cwd,
  detached: true,
  stdio: ["ignore", "pipe", "pipe"],
});
child.stdout.setEncoding("utf8").on("data", append);
child.stderr.setEncoding("utf8").on("data", append);
let cancelling = false;
let killTimer;
function signalGroup(signal) {
  // Only the POSIX process group created here, never a PID read from disk.
  if (child.pid === undefined) return;
  try { process.kill(-child.pid, signal); } catch {}
}
const poll = setInterval(() => {
  if (cancelling || !fs.existsSync(file("cancel"))) return;
  cancelling = true;
  signalGroup("SIGTERM");
  killTimer = setTimeout(() => signalGroup("SIGKILL"), 5000);
}, 150);
const heartbeat = setInterval(() => save({ status: "running" }), 5000);
child.once("error", error => append("\n" + error.message));
child.once("close", code => {
  clearInterval(poll);
  clearInterval(heartbeat);
  clearTimeout(killTimer);
  // A descendant can ignore TERM and close its pipes before the grace timer fires.
  if (cancelling) signalGroup("SIGKILL");
  if (pending) flush();
  save({
    status: cancelling ? "cancelled" : code === 0 ? "done" : "failed",
    finished: Date.now(),
    ...(typeof code === "number" ? { exitCode: code } : {}),
  });
});
`;
