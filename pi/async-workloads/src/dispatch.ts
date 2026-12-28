import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const outputLimit = 65536;

function joinAndTruncate(parts: unknown[]): string {
	const text = parts.join("\n");
	return text.length > outputLimit ? "[tail]\n" + text.slice(-outputLimit) : text;
}

// Keep the exact UTF-16 tail (including inter-part newlines) without joining a
// potentially multi-megabyte tool result just to discard most of it.
export function formatOutput(result: any): string {
	const parts: unknown[] = result?.content?.map((part: any) =>
		part.type === "text" ? part.text : "[" + part.type + "]") ?? [];
	if (parts.length < 2) return joinAndTruncate(parts);
	let length = Math.max(0, parts.length - 1);
	for (const part of parts) {
		// Preserve Array.join coercion for unexpected host result shapes.
		if (typeof part !== "string") return joinAndTruncate(parts);
		length += part.length;
	}
	// A small join is cheaper than assembling a tail from many tiny chunks.
	// Keep the full-string path bounded to at most 256 Ki UTF-16 code units.
	if (length <= 4 * outputLimit) return joinAndTruncate(parts);

	let remaining = outputLimit;
	for (let i = parts.length - 1; i >= 0; i--) {
		const part = parts[i] as string;
		if (part.length >= remaining) {
			const suffix = parts.slice(i);
			suffix[0] = part.slice(-remaining);
			return "[tail]\n" + suffix.join("\n");
		}
		remaining -= part.length;
		// A cut exactly on the separator retains that leading newline.
		if (--remaining === 0) return "[tail]\n\n" + parts.slice(i).join("\n");
	}
	throw new Error("Unreachable output tail");
}

// Loaded only in the headless child. Pi's local scripted provider issues one
// deterministic tool call through normal validation, permission and result hooks.
export default function dispatch(pi: ExtensionAPI) {
	const dir = process.env.PI_ASYNC_JOB;
	if (!dir) throw new Error("Missing async job directory");
	const path = join(dir, "call");
	const { tool, args, source } = JSON.parse(readFileSync(path, "utf8"));
	unlinkSync(path);
	const local = fauxProvider({ provider: "async-local", models: [{ id: "dispatch" }] });
	local.setResponses([
		fauxAssistantMessage(fauxToolCall(tool, args), { stopReason: "toolUse" }),
		fauxAssistantMessage("Finished"),
	]);
	pi.registerProvider(local.provider);
	pi.on("tool_call", event => {
		if (event.parentToolCallId) return;
		const actual = pi.getAllTools().find(t => t.name === event.toolName);
		if (event.toolName !== tool || !actual || actual.sourceInfo.path !== source ||
			(actual.exposure ?? "direct") !== "direct" || !pi.getActiveTools().includes(tool)) {
			return { block: true, reason: "Scheduled tool is not available from the same source." };
		}
	});

	function save(result: any) {
		writeFileSync(join(dir!, "partial"), formatOutput(result));
		renameSync(join(dir!, "partial"), join(dir!, "output"));
	}

	let last = 0;
	pi.on("tool_execution_update", event => {
		if (event.parentToolCallId || event.toolName !== tool || Date.now() - last < 500) return;
		last = Date.now();
		save(event.partialResult);
	});
	pi.on("tool_execution_end", event => {
		if (event.parentToolCallId || event.toolName !== tool) return;
		save(event.result);
		writeFileSync(join(dir, "result"), event.isError ? "error" : "ok");
	});
}
