import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import secureInput, { loadPresets, preview } from "./index.ts";
import { prompt } from "./prompt.ts";
import { plan, run, type Plan } from "./run.ts";

function dialog(action: Plan = { file: "/usr/bin/7z", args: ["a\x1b[2J\n\u202e"], cwd: "/tmp" }, password = true) {
	const controller = new AbortController();
	const line = Buffer.alloc(1025);
	let component!: { render(width: number): readonly string[]; handleInput(key: string): void; dispose(): void };
	const custom: ExtensionUIContext["custom"] = factory => new Promise(resolve => {
		component = factory({ terminal: { rows: 24 }, requestRender() {} } as never,
			{ fg: (_: string, text: string) => text, bg: (_: string, text: string) => text, bold: (text: string) => text } as never, {} as never, resolve) as typeof component;
	});
	const ctx = { ui: { custom } } as ExtensionContext;
	const answer = prompt(ctx, preview(action, password), controller.signal, password ? line : undefined);
	const render = (width = 64) => component.render(width);
	render();
	return { line, controller, answer, render, key: (key: string) => component.handleInput(key), dispose: () => component.dispose() };
}

const paste = (value: string) => `\x1b[200~${value}\x1b[201~`;

test("masks pasted text, edits UTF-8 by code point and decodes Kitty keys", async () => {
	const { line, answer, render, key } = dialog();
	key(paste(" Dummy 密🔑"));
	key("\x7f");
	key("\x1b[97:65;2u");
	const rows = render();
	expect(rows.join("\n")).not.toContain("Dummy");
	expect(rows.join("\n")).not.toContain("\x1b");
	expect(rows.join("\n")).toContain("\\u202e");
	expect(rows.every(row => visibleWidth(row) <= 64)).toBe(true);
	key("\r");
	expect(await answer).toBe(true);
	expect(line.toString().split("\0")[0]).toBe(" Dummy 密A\n");
});

test("archive view shows both full paths and keeps a fixed-width masked field across resizes", async () => {
	const d = dialog(plan({ operation: "extract", args: ["test file.zip", "result"] }, "/tmp")!);
	d.key(paste("x".repeat(200)));
	for (const width of [46, 52, 76]) {
		const rows = d.render(width);
		expect(rows.every(row => visibleWidth(row) === width)).toBe(true);
		const text = rows.join("\n");
		expect(text).toContain('"/tmp/test file.zip"');
		expect(text).toContain("/tmp/result");
		expect(text).toContain("Enter extract");
		expect(text).not.toContain("xxx");
	}
	d.dispose();
	expect(await d.answer).toBe(false);
});

test("root approval keeps all arguments visible, without a password field or raw prompt marker", async () => {
	const action = plan({ operation: "sudo", args: ["/usr/bin/id", "--name", "test user"] }, "/tmp")!;
	const d = dialog(action, false);
	const text = d.render(46).join("\n");
	expect(text).toContain("Run as root");
	expect(text).toContain("/usr/bin/id");
	expect(text).toContain('"test user"');
	expect(text).not.toContain(action.marker!);
	expect(text).not.toContain("Password");
	d.key("\r");
	expect(await d.answer).toBe(true);
});

test("rejects multiline/oversize pastes and cannot submit a clipped command", async () => {
	const { line, answer, render, key } = dialog();
	for (const value of ["two\nlines", "x".repeat(1025)]) {
		key("x"); key(paste(value)); key("\r");
		expect(render().join("")).toContain("Invalid");
		key("\x15");
	}
	key("a");
	expect(render(22).every(row => visibleWidth(row) <= 22)).toBe(true);
	key("\r"); render(); key("b"); key("\r");
	expect(await answer).toBe(true);
	expect(line.subarray(0, 3).toString()).toBe("ab\n");
});

test("Esc, Ctrl+C, abort and disposal clear the buffer and never submit", async () => {
	for (const stop of ["\x1b", "\x03", "abort", "dispose"]) {
		const d = dialog();
		d.key(paste("dummy"));
		if (stop === "abort") d.controller.abort();
		else if (stop === "dispose") d.dispose();
		else d.key(stop);
		d.key("\r");
		expect(await d.answer).toBe(false);
		expect(d.line.every(byte => !byte)).toBe(true);
	}
});

test("rejects sudo options, relative executables and archive flag injection", () => {
	for (const first of ["-i", "sh", "/usr/bin/../tmp/app", "LANG=x", "./untrusted"]) {
		expect(plan({ operation: "sudo", args: [first] }, "/")).toBeUndefined();
	}
	const sudo = plan({ operation: "sudo", args: ["/usr/bin/id", "-u"] }, "/")!;
	expect(sudo.args).toEqual(["-k", "-S", "-p", sudo.marker!, "--", "/usr/bin/id", "-u"]);
	expect(plan({ operation: "test", args: ["-pfoo"] }, "/dir")!.args).toEqual(["t", "-spd", "--", "/dir/-pfoo"]);
	expect(plan({ operation: "extract", args: ["file", "out*"] }, "/")).toBeUndefined();
});

const signal = new AbortController().signal;
const fill = async (_signal: AbortSignal, line?: Buffer) => { line?.write("dummy\n"); return true; };
const fake = (script: string): Plan => ({ file: process.execPath, args: ["-e", script], cwd: tmpdir(), marker: "test-marker" });

test("requires approval even without a sudo prompt; refusing never spawns", async () => {
	const actions: boolean[] = [];
	const command = fake("process.exit(0)");
	expect(await run(command, async (_, line) => { actions.push(!!line); return true; }, signal)).toBe("Completed.");
	expect(actions).toEqual([false]);
	expect(await run({ ...command, file: "/does-not-exist" }, async () => false, signal)).toBe("Cancelled.");
});

test("split sudo prompt asks only once, wipes input, suppresses both streams on failure", async () => {
	const command = fake(`
		process.stderr.write('test-');
		setTimeout(() => process.stderr.write('markertest-marker'), 10);
		process.stdin.on('data', data => {
			process.stderr.write(data); process.stdout.write(data);
			process.exit(data.toString() === 'dummy\\n' ? 7 : 9);
		});`);
	const buffers: Buffer[] = [];
	const result = await run(command, async (s, line) => {
		if (line) buffers.push(line);
		return fill(s, line);
	}, signal);
	expect(result).toBe("Failed (exit 7).");
	expect(buffers.length).toBe(1);
	expect(buffers[0].every(byte => !byte)).toBe(true);
});

test("cancel while waiting for sudo terminates the child", async () => {
	const command = fake("process.stderr.write('test-marker'); process.stdin.resume()");
	expect(await run(command, async (_, line) => !line, signal)).toBe("Cancelled.");
});

test("only fixed configured presets, no model-supplied suffix or environment secret", async () => {
	const dir = mkdtempSync(join(tmpdir(), "pi-presets-"));
	try {
		const path = join(dir, "settings.json");
		const script = `process.stdin.on('data', data => {
			const value = data.toString().trim();
			process.exit(process.argv.includes(value) || Object.values(process.env).includes(value) ? 1 : 0);
		});`;
		writeFileSync(path, JSON.stringify({ fixture: [process.execPath, "-e", script], bad: ["relative"], "!": ["/bin/false"] }));
		const presets = loadPresets(path);
		expect([...presets.keys()]).toEqual(["fixture"]);
		expect(plan({ operation: "preset", args: ["fixture", "extra"] }, dir, presets)).toBeUndefined();
		expect(await run(plan({ operation: "preset", args: ["fixture"] }, dir, presets)!, fill, signal)).toBe("Completed.");
	} finally { rmSync(dir, { recursive: true }); }
});

test.skipIf(!existsSync("/usr/bin/7z") || !existsSync("/usr/bin/zip"))("encrypted ZIP: right/wrong password, private fresh destination", async () => {
	const cwd = mkdtempSync(join(tmpdir(), "pi-archive-"));
	try {
		writeFileSync(join(cwd, "file"), "fixture");
		execFileSync("/usr/bin/zip", ["-q", "-P", "dummy", "test file.zip", "file"], { cwd });
		const check = plan({ operation: "test", args: ["test file.zip"] }, cwd)!;
		expect(await run(check, async (_, line) => { line!.write("wrong\n"); return true; }, signal)).toContain("Failed");
		expect(await run(check, fill, signal)).toBe("Completed.");
		const action = plan({ operation: "extract", args: ["test file.zip", "out"] }, cwd)!;
		expect(await run(action, fill, signal)).toBe("Completed.");
		expect(readFileSync(join(cwd, "out/file"), "utf8")).toBe("fixture");
		expect(statSync(join(cwd, "out")).mode & 0o777).toBe(0o700);
		await expect(run(action, fill, signal)).rejects.toThrow();
	} finally { rmSync(cwd, { recursive: true }); }
});

test.skipIf(process.platform !== "linux")("tool is sequential, model-only and fails closed outside the TUI", async () => {
	let tool!: Parameters<ExtensionAPI["registerTool"]>[0];
	secureInput({ registerTool(t) { tool = t as typeof tool; } } as ExtensionAPI);
	expect(tool.executionMode).toBe("sequential");
	expect(tool.exposure).toBe("model-only");
	for (const mode of ["rpc", "json", "print"]) {
		const result = await tool.execute("id", {}, signal, undefined, { mode } as never);
		expect(JSON.stringify(result.content)).toContain("Requires");
	}
});
