import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { scrubToolResultEvent, scrubToolOutputText, isSecretBearingToolResult, loadLocalSecretValuesForScrubbing } from "./redaction.ts";
import { isDirectSensitiveRead } from "./paths.ts";

const secret = "Fixture-Secret/with+symbols!@=0123456789>?>?".repeat(4);
const known = [{ secret, label: "fixture" }];
const marker = "<redacted:encoded:fixture>";

function eventFor(text: string, command = "fixture_tool") {
	return { type: "tool_result", toolCallId: "encoded", toolName: "bash", input: { command }, isError: false,
		content: [{ type: "text", text }], structuredContent: { data: text } } as never;
}

test("encoded known secrets are redacted in text and structured tool results", () => {
	const bytes = Buffer.from(secret, "utf8");
	const b64 = bytes.toString("base64");
	expect(bytes.toString("base64url")).not.toBe(b64.replace(/=+$/, ""));
	const hex = bytes.toString("hex");
	for (const encoded of [b64, b64.replace(/=+$/, ""), bytes.toString("base64url"),
		b64.match(/.{1,76}/g)!.join("\n"), b64.match(/.{1,17}/g)!.join("\r\n\t"),
		hex, hex.toUpperCase(), hex.match(/.{1,2}/g)!.join(" "),
		encodeURIComponent(secret), Array.from(secret).reverse().join("")]) {
		const value = "Result: " + encoded + " MODE=debug";
		const result = scrubToolResultEvent(eventFor(value), known);
		expect(result.scrubbedCount).toBeGreaterThan(0);
		expect(result.result?.content).toEqual([{ type: "text", text: "Result: " + marker + " MODE=debug" }]);
		expect(result.result?.structuredContent).toEqual({ data: "Result: " + marker + " MODE=debug" });
	}
});

test("whole-file base64 redacts all quanta at each byte and secret-length alignment", () => {
	const alignments = new Set<number>();
	const lengths = new Set<number>();
	for (const tail of ["", "a", "ab"]) {
		const value = secret + tail;
		const entries = [{ secret: value, label: "fixture" }];
		lengths.add(Buffer.byteLength(value) % 3);
		for (let n = 0; n < 3; n++) {
			const json = JSON.stringify({ pad: "x".repeat(n), token: value, end: "benign" });
			const offset = Buffer.byteLength(json.slice(0, json.indexOf(value)));
			alignments.add(offset % 3);
			const start = Math.floor(offset / 3) * 4;
			const end = Math.ceil((offset + Buffer.byteLength(value)) / 3) * 4;
			const encoded = Buffer.from(json).toString("base64");
			const expected = encoded.slice(0, start) + marker + encoded.slice(end);
			for (const source of [encoded, encoded.match(/.{1,76}/g)!.join("\n")]) {
				const result = scrubToolResultEvent(eventFor(source, "base64 auth.json"), entries);
				const actual = result.result?.content?.[0];
				expect(actual?.type).toBe("text");
				if (actual?.type !== "text") throw Error("missing text");
				expect(actual.text.replace(/\s/g, "")).toBe(expected);
				expect((result.result?.structuredContent as { data: string }).data.replace(/\s/g, "")).toBe(expected);
			}
		}
	}
	expect([...alignments].sort()).toEqual([0, 1, 2]);
	expect([...lengths].sort()).toEqual([0, 1, 2]);
});

test("short secrets do not create encoded projections, benign code remains unchanged", () => {
	const short = "short-token";
	const shortEncoded = Buffer.from(short).toString("base64");
	expect(scrubToolOutputText(shortEncoded, [{ secret: short, label: "short" }])).toEqual({ text: shortEncoded, scrubbedCount: 0 });
	const benign = 'const tokenCount = 100; const query = "ordinary code and documentation";\n' + "abc123 ".repeat(100);
	for (let i = 0; i < 100; i++) expect(scrubToolOutputText(benign, known)).toEqual({ text: benign, scrubbedCount: 0 });
});

test("projection bounds fail closed rather than returning unscreened encoded data", () => {
	const value = Buffer.from(secret).toString("base64");
	const oversized = value + "x".repeat(2 * 1024 * 1024);
	expect(scrubToolOutputText(oversized, known)).toEqual({ text: "[redaction-unavailable]", scrubbedCount: 1 });
	expect(scrubToolOutputText(value.repeat(8193), known).text).toBe("[redaction-unavailable]");
});

test("stat-bound cached entries cover encoded output after rotation and removal", () => {
	const home = mkdtempSync(join(tmpdir(), "guardian-encoded-cache-"));
	const old = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = home;
	const a = "fixture-old-opaque-credential-1234567", b = "fixture-new-opaque-credential-7654321";
	try {
		const path = join(home, "auth.json");
		writeFileSync(path, JSON.stringify({ token: a }));
		const first = loadLocalSecretValuesForScrubbing().find(e => e.secret === a)!;
		expect(scrubToolOutputText(Buffer.from(a).toString("base64"), [first]).scrubbedCount).toBeGreaterThan(0);
		expect(loadLocalSecretValuesForScrubbing().find(e => e.secret === a)).toBe(first);
		writeFileSync(path, JSON.stringify({ token: b }));
		const rotated = loadLocalSecretValuesForScrubbing();
		expect(rotated.some(e => e.secret === a)).toBe(false);
		expect(scrubToolOutputText(Buffer.from(b).toString("hex"), rotated).scrubbedCount).toBeGreaterThan(0);
		rmSync(path);
		expect(loadLocalSecretValuesForScrubbing().some(e => e.secret === b)).toBe(false);
	} finally {
		if (old === undefined) delete process.env.PI_CODING_AGENT_DIR; else process.env.PI_CODING_AGENT_DIR = old;
		rmSync(home, { recursive: true, force: true });
	}
});

test("encoding and dump utilities reading sensitive paths trigger the secret-source floor", () => {
	for (const command of [
		"base64 .env", "xxd -p .env", "od -An -tx1 .env", "hexdump .env", "strings .env",
		"jq . auth.json", "tr -d '\\n' <.env", "rev .env", "openssl enc -base64 -in auth.json",
		"echo ok\nbase64 <.env", "echo ok; rev < .env",
	]) {
		expect(isSecretBearingToolResult(eventFor("fixture", command), process.cwd())).toBe(true);
		expect(isDirectSensitiveRead("bash", { command }, process.cwd())).toBe(true);
	}
});
