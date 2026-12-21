// Detached supervisor, one per job. No network listener, daemon or startup service.
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync, watch, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

process.umask(0o077);
const [dir, trust, pi, ...prefix] = process.argv.slice(2);
const file = name => join(dir, name);
const cancelled = () => existsSync(file("cancel"));
const job = JSON.parse(readFileSync(file("job.json"), "utf8"));
const stat = readFileSync("/proc/self/stat", "utf8");
job.pid = process.pid;
job.birth = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19];

function publish(status) {
	job.status = status;
	writeFileSync(file("next"), JSON.stringify(job));
	renameSync(file("next"), file("job.json"));
}

// flock(1) locks the shared open-file description. The supervisor retains it
// until exit, including if Pi is closed; the kernel releases it on a crash.
let slot;
function claimSlot() {
	for (let n = 0; n < 2; n++) {
		const fd = openSync(join(dirname(dir), "slot-" + n), "a");
		const lock = spawnSync("flock", ["-n", "3"], { stdio: ["ignore", "ignore", "ignore", fd] });
		if (lock.status === 0) {
			slot = fd;
			return true;
		}
		closeSync(fd);
		if (lock.status !== 1) throw lock.error ?? new Error("flock failed");
	}
	return false;
}

// Wake on cancellation or a released slot, not a spin loop spawning flock.
// Time out as a fallback if a runner was killed without sending a wake-up.
async function waitForSlot() {
	const { promise, resolve } = Promise.withResolvers();
	const timer = setTimeout(resolve, 10000);
	let queue, current;
	try {
		queue = watch(dirname(dir), (_event, name) => { if (name === "released") resolve(); });
		current = watch(dir, () => { if (cancelled()) resolve(); });
		if (!cancelled() && !claimSlot()) await promise;
	} finally {
		clearTimeout(timer);
		queue?.close();
		current?.close();
	}
}

async function run() {
	publish("queued");
	const request = JSON.parse(readFileSync(file("request"), "utf8"));
	rmSync(file("request"));
	while (!cancelled() && slot === undefined) await waitForSlot();
	if (cancelled()) return "cancelled";

	job.started = Date.now();
	publish("running");
	const agent = request.kind === "agent";
	const args = [...prefix, "-p", "--no-session", "--offline"];
	if (trust !== "trusted") args.push("--no-approve");
	if (agent) {
		args.push("--model", request.model, "--thinking", request.thinking);
		if (request.tools.length) args.push("--tools", request.tools.join(","));
		else args.push("--no-tools");
		if (!request.tools.some(name => name.startsWith("mcp__"))) args.push("--no-mcp");
	} else {
		const call = request.kind === "shell" ? { tool: "bash", source: request.source, args: { command: request.command } } : request;
		writeFileSync(file("call"), JSON.stringify(call));
		args.push("-e", fileURLToPath(new URL("./dispatch.ts", import.meta.url)), "--model", "async-local/dispatch");
	}
	const child = spawn(pi, args, {
		env: { ...process.env, PI_ASYNC_JOB: dir },
		stdio: ["pipe", "pipe", "pipe"],
	});
	let out = "", err = "", stop;
	child.stdout.setEncoding("utf8").on("data", chunk => { out = (out + chunk).slice(-65536); });
	child.stderr.setEncoding("utf8").on("data", chunk => { err = (err + chunk).slice(-4096); });
	child.stdin.on("error", () => {}); // Startup errors are reported by exit status and stderr.
	child.stdin.end(agent ? "Background assignment:\n" + request.task : "Execute the single scheduled tool call.");
	const timer = setInterval(() => {
		if (!cancelled() || stop) return;
		child.kill("SIGTERM"); // Pi aborts its tools and cleans up detached bash children.
		stop = setTimeout(() => child.kill("SIGKILL"), 5000);
	}, 200);
	let code;
	try {
		code = await new Promise((resolve, reject) => {
			child.once("error", reject);
			child.once("close", resolve);
		});
	} finally {
		clearInterval(timer);
		clearTimeout(stop);
	}
	if (stop) return "cancelled";
	if (agent || !existsSync(file("result"))) {
		const ok = agent && code === 0 && out.trim();
		writeFileSync(file("output"), ok ? out : [out, err, "Pi exited without a complete result (exit " + code + ")."].join("\n"));
		return ok ? "done" : "failed";
	}
	return code === 0 && readFileSync(file("result"), "utf8") === "ok" ? "done" : "failed";
}

let status;
try {
	status = await run();
} catch (error) {
	writeFileSync(file("output"), String(error));
	status = "failed";
} finally {
	rmSync(file("call"), { force: true });
	rmSync(file("request"), { force: true });
}
job.finished = Date.now();
publish(status);
if (slot !== undefined) {
	closeSync(slot);
	writeFileSync(join(dirname(dir), "released"), job.id);
}
