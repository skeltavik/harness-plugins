import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import dispatch, { formatOutput } from "../src/dispatch.ts";

function original(result: any): string {
	const text = result?.content?.map((part: any) =>
		part.type === "text" ? part.text : "[" + part.type + "]").join("\n") ?? "";
	return text.length > 65536 ? "[tail]\n" + text.slice(-65536) : text;
}
const text = (value: string) => ({ type: "text", text: value });

test("bounded tool output matches the original join and UTF-16 slice exactly", () => {
	const cases: any[] = [
		undefined, {}, { content: [] }, { content: [text("")] },
		{ content: [text(""), {type: "image"}, text("café 🔧"), text("")] },
		{ content: [text("x".repeat(65535)), text("")] },
		{ content: [text("x".repeat(65536)), text("")] },
		{ content: [text("a"), text("x".repeat(65535))] },
		{ content: [text("🔧" + "x".repeat(65535))] },
		{ content: [text("a".repeat(2_000_000)), text("b".repeat(2_000_000)), text("last")] },
		{ content: [text("x".repeat(70000)), ...Array.from({ length: 70000 }, () => text(""))] },
		{ content: [text("x".repeat(70000)), {type: "text", text: null}, text("z")] },
		{ content: [text("x".repeat(70000)), , text("z")] },
	];
	for (const n of [0, 1, 2, 31, 32767, 32768, 65534, 65535, 65536, 65537, 131072]) {
		for (const suffix of ["", "café", "🔧", "\n", "a".repeat(200)]) {
			cases.push({ content: [text("x".repeat(n)), { type: "image" }, text(suffix), text("")] });
		}
	}
	// Exercise the large-result path at every cut around a part or separator,
	// including UTF-16 surrogate boundaries, empty parts and placeholders.
	for (const n of [0, 1, 2, 65533, 65534, 65535, 65536, 65537, 131072]) {
		for (const suffix of ["", "café", "🔧", "\n", "a".repeat(200)]) {
			cases.push({ content: [text("p".repeat(300000)), text("🔧".repeat(n)), {type: "image"}, text(suffix), text("")] });
			cases.push({ content: [text("p".repeat(300000)), text("x".repeat(n))] });
		}
	}
	for (const result of cases) expect(formatOutput(result)).toBe(original(result));
});

test("dispatch update and final output hooks persist the exact bounded tail", () => {
	const dir = mkdtempSync(join(tmpdir(), "async-dispatch-tail-"));
	const prev = process.env.PI_ASYNC_JOB;
	try {
		process.env.PI_ASYNC_JOB = dir;
		writeFileSync(join(dir, "call"), JSON.stringify({ tool: "echo_test", args: {}, source: "fixture" }));
		const hooks = new Map<string, (event: any) => void>();
		dispatch({
			registerProvider() {},
			on(name: string, handler: (event: any) => void) { hooks.set(name, handler); },
		} as unknown as ExtensionAPI);
		const result = { content: [text("a".repeat(1_000_000)), {type: "image"}, text("🔧".repeat(40_000)), text("last")] };
		hooks.get("tool_execution_update")!({ toolName: "echo_test", partialResult: result });
		expect(readFileSync(join(dir, "output"), "utf8")).toBe(Buffer.from(original(result)).toString("utf8"));
		hooks.get("tool_execution_end")!({ toolName: "echo_test", result, isError: false });
		expect(readFileSync(join(dir, "output"), "utf8")).toBe(Buffer.from(original(result)).toString("utf8"));
		expect(readFileSync(join(dir, "result"), "utf8")).toBe("ok");
	} finally {
		if (prev === undefined) delete process.env.PI_ASYNC_JOB; else process.env.PI_ASYNC_JOB = prev;
		rmSync(dir, { recursive: true, force: true });
	}
});
