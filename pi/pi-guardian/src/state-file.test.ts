import { afterEach, expect, test } from "bun:test";
import {
	appendFileSync,
	closeSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendBoundedLine, replaceStateFile, withStateLock } from "./state-file.ts";

const dirs: string[] = [];
function fixtureDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-guardian-state-"));
	dirs.push(dir);
	return dir;
}
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const stateModule = JSON.stringify(new URL("./state-file.ts", import.meta.url).href);

test("rotates by UTF-8 bytes, retaining a complete record at the exact byte boundary", () => {
	const path = join(fixtureDir(), "nested", "audit.jsonl");
	appendBoundedLine(path, '"old"', 12);
	appendBoundedLine(path, '"é"', 12);
	appendBoundedLine(path, '"🙂"', 12);
	expect(readFileSync(path, "utf8")).toBe('"é"\n"🙂"\n');
	expect(statSync(path).size).toBe(12);
	if (process.platform !== "win32") {
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(statSync(`${path}.lock.sqlite`).mode & 0o777).toBe(0o600);
	}
});

test("drops oversized data and a torn final record from a legacy log", () => {
	const path = join(fixtureDir(), "audit.jsonl");
	writeFileSync(path, "");
	truncateSync(path, 32 * 1024 * 1024);
	appendFileSync(path, '\n{"id":1}\n{"id":2}\n{"id":');
	appendBoundedLine(path, '{"id":3}', 27);
	expect(readFileSync(path, "utf8")).toBe('{"id":1}\n{"id":2}\n{"id":3}\n');
});

test("preserves a complete legacy JSON record without a final newline", () => {
	const path = join(fixtureDir(), "audit.jsonl");
	writeFileSync(path, '"old"\n"é"');
	appendBoundedLine(path, '"new"', 11);
	expect(readFileSync(path, "utf8")).toBe('"é"\n"new"\n');
});

test("rejects a record larger than the byte bound without changing the log", () => {
	const path = join(fixtureDir(), "audit.jsonl");
	appendBoundedLine(path, '"ok"', 5);
	expect(() => appendBoundedLine(path, '"🙂"', 5)).toThrow();
	expect(readFileSync(path, "utf8")).toBe('"ok"\n');
});

test("replaces the file without truncating an open reader's snapshot", () => {
	const dir = fixtureDir();
	const path = join(dir, "settings.json");
	writeFileSync(path, '{"old":true}');
	const reader = openSync(path, "r");
	try {
		replaceStateFile(path, '{"new":true}');
		expect(readFileSync(reader, "utf8")).toBe('{"old":true}');
		expect(readFileSync(path, "utf8")).toBe('{"new":true}');
		if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(readdirSync(dir)).toEqual(["settings.json"]);
	} finally {
		closeSync(reader);
	}
});

test("cleans up the scratch file after rename fails", () => {
	const dir = fixtureDir();
	const path = join(dir, "settings.json");
	mkdirSync(path);
	expect(() => replaceStateFile(path, "new")).toThrow();
	expect(readdirSync(dir)).toEqual(["settings.json"]);
});

test("releases the lock after a callback throws or its process exits without cleanup", async () => {
	const path = join(fixtureDir(), "state.json");
	expect(() => withStateLock(path, () => { throw new Error("callback failed"); })).toThrow("callback failed");
	const child = Bun.spawn([process.execPath, "-e", `
		import { withStateLock } from ${stateModule};
		withStateLock(${JSON.stringify(path)}, () => process.exit(23));
	`], { stdout: "ignore", stderr: "inherit" });
	expect(await child.exited).toBe(23);
	expect(withStateLock(path, () => 42)).toBe(42);
});

test("serializes read-modify-write across processes without losing updates", async () => {
	const path = join(fixtureDir(), "counter");
	writeFileSync(path, "0");
	const children = Array.from({ length: 3 }, () => Bun.spawn([process.execPath, "-e", `
		import { readFileSync } from "node:fs";
		import { replaceStateFile, withStateLock } from ${stateModule};
		const path = ${JSON.stringify(path)};
		const pause = new Int32Array(new SharedArrayBuffer(4));
		for (let i = 0; i < 10; i++) {
			withStateLock(path, () => {
				const value = Number(readFileSync(path, "utf8"));
				Atomics.wait(pause, 0, 0, 3);
				replaceStateFile(path, String(value + 1));
			});
		}
	`], { stdout: "ignore", stderr: "inherit" }));
	expect(await Promise.all(children.map((child) => child.exited))).toEqual([0, 0, 0]);
	expect(readFileSync(path, "utf8")).toBe("30");
});

test("queued audit returns while SQLite is locked and preserves both writers' records", async () => {
	const { DatabaseSync } = await import("node:sqlite");
	const { AuditWriter } = await import("./audit-writer.ts");
	const path = join(fixtureDir(), "audit.jsonl");
	appendBoundedLine(path, '{"id":0}', 128);
	const lock = new DatabaseSync(`${path}.lock.sqlite`);
	lock.exec("BEGIN IMMEDIATE");
	const failures: string[] = [];
	const a = new AuditWriter((reason) => failures.push(reason));
	const b = new AuditWriter((reason) => failures.push(reason));
	try {
		const started = performance.now();
		a.enqueue(path, '{"id":1}', 128);
		a.enqueue(path, '{"id":2}', 128);
		b.enqueue(path, '{"id":3}', 128);
		expect(performance.now() - started).toBeLessThan(1000);
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(readFileSync(path, "utf8")).toBe('{"id":0}\n');
	} finally {
		lock.close();
		await Promise.all([a.close(), b.close()]);
	}
	const ids = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line).id);
	expect(ids.toSorted()).toEqual([0, 1, 2, 3]);
	expect(ids.indexOf(1)).toBeLessThan(ids.indexOf(2));
	expect(failures).toEqual([]);
});
