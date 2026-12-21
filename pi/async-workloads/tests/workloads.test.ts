import { afterEach, beforeEach, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { active, cancel, get, list, output, plain, projectDir } from "../src/queue.ts";

const pkg = fileURLToPath(new URL("../", import.meta.url));
const cli = process.env.ASYNC_TEST_PI ? [process.env.ASYNC_TEST_PI] :
	["node", join(pkg, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js")];
let cwd: string, root: string, profile: string;

beforeEach(() => {
	cwd = mkdtempSync(join(tmpdir(), "async-workloads-"));
	profile = join(cwd, "profile");
	root = projectDir(profile, cwd);
	mkdirSync(join(profile, "extensions"), { recursive: true });
	writeFileSync(join(profile, "extensions/fixture.ts"), `
		import { fauxProvider, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
		import { Type } from "typebox";
		export default pi => {
			const model = fauxProvider({ provider: "local-test", models: [{ id: "agent" }] });
			model.setResponses([context => fauxAssistantMessage(
				JSON.stringify(context.messages).includes("test-assignment") ? "agent result" : "missing task")]);
			if (process.env.TEST_CHAT) model.setResponses([
				fauxAssistantMessage(fauxToolCall("async_workload", {
					action: "tool", tool: "echo_test", args: { value: "from chat" }, name: "Voorbeeldtest", wake: true
				}), { stopReason: "toolUse" }),
				fauxAssistantMessage("started"),
				fauxAssistantMessage(fauxToolCall("async_workload", {
					action: "show", name: "voorbeeldtest"
				}), { stopReason: "toolUse" }),
				context => fauxAssistantMessage(JSON.stringify(context.messages).includes("echo: from chat") ?
					"resumed" : "missing result"),
			]);
			if (process.env.TEST_ACTION) model.setResponses([
				fauxAssistantMessage(fauxToolCall("async_workload", JSON.parse(process.env.TEST_ACTION)), { stopReason: "toolUse" }),
				context => fauxAssistantMessage(context.messages.findLast(m => m.role === "toolResult")?.content[0]?.text ?? "no result"),
			]);
			pi.registerProvider(model.provider);
			pi.registerTool({
				name: "echo_test", label: "Echo", description: "Test", parameters: Type.Object({ value: Type.String() }),
				execute: async (_id, args) => ({ content: [{ type: "text", text: "echo: " + args.value }], details: {} }),
			});
			pi.on("tool_call", e => {
				if (e.toolName === "bash" && e.input.command.includes("forbidden")) {
					return { block: true, reason: "fixture policy denied" };
				}
			});
		};
	`);
});

async function until(ok: () => boolean) {
	for (let n = 0; n < 180; n++) {
		if (ok()) return;
		await Bun.sleep(75);
	}
	throw new Error("Timed out: " + JSON.stringify(list(root)));
}

afterEach(async () => {
	for (const job of list(root).filter(active)) cancel(root, job.id);
	await until(() => !list(root).some(active));
	rmSync(cwd, { force: true, recursive: true });
});

function pi(command: string, action?: object) {
	const res = spawnSync(cli[0], [...cli.slice(1), "-e", pkg, "--offline", "--no-session", "--no-approve",
		"--model", "local-test/agent", "-p", action ? command : "/jobs " + command], {
		cwd, timeout: 15000, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
		env: { PATH: process.env.PATH, HOME: cwd, PI_CODING_AGENT_DIR: profile, PI_TELEMETRY: "0", TEST_ACTION: action && JSON.stringify(action) },
	});
	if (res.status !== 0) throw new Error(String(res.error ?? res.stderr));
	return res.stdout + res.stderr;
}

function start(command: string) {
	const text = pi(command);
	const id = text.match(/([a-f0-9]{10}) +queued/)?.[1];
	if (!id) throw new Error("Job not started: " + text);
	return id;
}

test("shell continues after the launching Pi exits; another Pi can read the result", async () => {
	const id = start("shell sleep 1; printf 'survived'");
	expect(active(get(root, id))).toBe(true);
	await until(() => !active(get(root, id)));
	expect(pi("show " + id)).toContain("survived");
	expect(output(root, id)).toBe("survived");
	expect(get(root, id).status).toBe("done");
	expect(existsSync(join(root, id, "request"))).toBe(false);
	expect(existsSync(join(root, id, "call"))).toBe(false);
}, 30000);

test("installed tool, validation, and headless tool_call policy all run in Pi", async () => {
	const id = start('tool echo_test {"value":"café 🔧"}');
	const invalid = start("tool echo_test {}");
	const blocked = start("shell touch forbidden");
	await until(() => !list(root).some(active));
	expect(output(root, id)).toBe("echo: café 🔧");
	expect(get(root, invalid).status).toBe("failed");
	expect(output(root, invalid)).toContain("value");
	expect(get(root, blocked).status).toBe("failed");
	expect(output(root, blocked)).toContain("fixture policy denied");
	expect(existsSync(join(cwd, "forbidden"))).toBe(false);
}, 30000);

test("agent uses the selected provider and receives the assignment offline", async () => {
	const id = start("agent test-assignment");
	await until(() => !active(get(root, id)));
	expect(output(root, id).trim()).toBe("agent result");
	expect(get(root, id).status).toBe("done");
}, 30000);

test("two slots per workspace; cancel both queued and running work from a new Pi", async () => {
	const first = start("shell echo $$ > started; exec sleep 20");
	const second = start("shell sleep 20");
	await until(() => existsSync(join(cwd, "started")) && get(root, second).status === "running");
	const third = start("shell touch queued");
	await Bun.sleep(600);
	expect(get(root, third).status).toBe("queued");
	pi("cancel " + third);
	await until(() => get(root, third).status === "cancelled");
	const next = start("shell exit 7");
	expect(get(root, next).status).toBe("queued");
	pi("cancel " + first);
	await until(() => get(root, first).status === "cancelled");
	const pid = Number(readFileSync(join(cwd, "started"), "utf8"));
	await until(() => !existsSync("/proc/" + pid));
	await until(() => !active(get(root, next)));
	expect(get(root, next).status).toBe("failed");
	expect(existsSync(join(cwd, "queued"))).toBe(false);
}, 35000);

test("RPC starts from chat, wakes once and retrieves a result by name without a dialog", async () => {
	const child = spawn(cli[0], [...cli.slice(1), "-e", pkg, "--offline", "--no-session", "--no-approve",
		"--model", "local-test/agent", "--mode", "rpc"], {
		cwd, env: { PATH: process.env.PATH, HOME: cwd, PI_CODING_AGENT_DIR: profile, TEST_CHAT: "1", PI_TELEMETRY: "0" },
	});
	const send = (record: unknown) => child.stdin.write(JSON.stringify(record) + "\n");
	const events: any[] = [];
	let buffer = "";
	child.stdout.setEncoding("utf8").on("data", chunk => {
		const lines = (buffer + chunk).split("\n");
		buffer = lines.pop()!;
		for (const line of lines) events.push(JSON.parse(line));
	});
	try {
		send({ type: "prompt", message: "Draai de voorbeeldtest op de achtergrond en vertel me de uitkomst." });
		await until(() => events.some(e => e.type === "message_end" && e.message.content?.[0]?.text === "resumed"));
		expect(events.some(e => e.method === "confirm")).toBe(false);
		expect(list(root)[0].label).toBe("Voorbeeldtest");
		expect(events.filter(e => e.method === "notify" && e.message.includes("done"))).toHaveLength(1);
		expect(output(root, list(root)[0].id)).toBe("echo: from chat");
	} finally {
		child.stdin.end();
		child.kill();
	}
}, 25000);

test("chat can list matching runs and only stop an unambiguous active job", async () => {
	const cliA = start("shell sleep 20 # tests frontend");
	const cliB = start("shell sleep 20 # tests backend");
	const runs = pi("Welke tests lopen er?", { action: "list", name: "tests" });
	expect(runs).toContain(cliA);
	expect(runs).toContain(cliB);
	expect(pi("Stop de tests", { action: "cancel", name: "tests" })).toContain("Multiple matches");
	for (const job of list(root)) expect(existsSync(join(root, job.id, "cancel"))).toBe(false);
	expect(pi("Alleen de frontend", { action: "cancel", name: "Frontend" })).toContain(cliA);
	await until(() => get(root, cliA).status === "cancelled");
	expect(get(root, cliB).status).toBe("running");
}, 30000);

test("chat cannot use hidden tools or skip a worker's policy", async () => {
	expect(pi("Plan deze tool in", { action: "tool", tool: "async_workload" })).toContain("Only active direct");
	expect(list(root)).toHaveLength(0);
	pi("Start dit commando op de achtergrond", { action: "shell", command: "touch forbidden", name: "Beleidstest" });
	await until(() => list(root)[0]?.status === "failed");
	expect(output(root, list(root)[0].id)).toContain("fixture policy denied");
	expect(existsSync(join(cwd, "forbidden"))).toBe(false);
}, 30000);

test("stale worker IDs are not reused and paths are scoped", () => {
	const id = "aaaa111111";
	mkdirSync(join(root, id), { recursive: true });
	writeFileSync(join(root, id, "job.json"), JSON.stringify({ id, status: "running", pid: process.pid, birth: "old" }));
	expect(get(root, id).status).toBe("interrupted");
	expect(cancel(root, id)).toContain("interrupted");
	expect(() => get(root, "../../elsewhere")).toThrow();
	expect(projectDir(profile, cwd + "-other")).not.toBe(root);
	expect(plain("a\x1b]8;\u0007b")).toBe("a]8;b");
});
