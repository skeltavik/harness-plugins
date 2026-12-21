import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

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
		const text = result?.content?.map((part: any) =>
			part.type === "text" ? part.text : "[" + part.type + "]").join("\n") ?? "";
		writeFileSync(join(dir!, "partial"), text.length > 65536 ? "[tail]\n" + text.slice(-65536) : text);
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
