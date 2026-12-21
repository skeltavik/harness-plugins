import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { prompt, type Preview } from "./prompt.ts";
import { plan, run, type Plan } from "./run.ts";

// 7-Zip's switches are fixed. Show both full paths instead of repeating them in a command line.
export function preview(action: Plan, password: boolean): Preview {
	if (action.archive) {
		const fields: Preview["fields"] = [["Archive", [action.archive]]];
		if (action.destination) fields.push(["Extract to", [action.destination]]);
		return { title: "7-Zip", fields, submit: action.destination ? "extract" : "test" };
	}
	const command = [action.file, ...action.args.map(arg => arg === action.marker ? "<prompt>" : arg)];
	return {
		title: action.marker ? "sudo · Run as root" : "Send to stdin",
		fields: [["Folder", [action.cwd]], ["Command", command]],
		submit: password ? "submit" : "authorize",
		root: !!action.marker,
	};
}

function result(text: string) {
	return { content: [{ type: "text" as const, text }], details: {} };
}

export function loadPresets(file: string) {
	const presets = new Map<string, string[]>();
	try {
		const config = JSON.parse(readFileSync(file, "utf8"));
		for (const [name, argv] of Object.entries(config)) {
			if (!/^[a-z][a-z0-9_-]{0,31}$/.test(name) || !Array.isArray(argv) || !argv.length ||
				!argv.every(arg => typeof arg === "string" && !arg.includes("\0")) || !argv[0].startsWith("/")) continue;
			presets.set(name, argv);
		}
	} catch { /* Missing or malformed user configuration enables no presets. */ }
	return presets;
}

export default function secureInput(pi: ExtensionAPI) {
	if (process.platform !== "linux") return;
	const presets = loadPresets(join(getAgentDir(), "secure-input.json"));
	const presetHelp = presets.size ? ` For preset, pass just one configured name: ${[...presets.keys()].join(", ")}.` : "";
	let busy = false;
	pi.registerTool({
		name: "secure_input",
		label: "Secure Input",
		description: "Run one reviewed local sudo command or test/extract an encrypted archive with 7-Zip. Pi TUI only. Returns status, not process output. All arguments are public. Never supply a password." + presetHelp,
		promptSnippet: "Request local authentication for sudo or encrypted archives without putting passwords in chat",
		promptGuidelines: [
			"Use secure_input for requested sudo operations and password-protected archives instead of asking the user to run commands. Never ask for secrets in chat or tool arguments. Stop on cancellation; do not retry automatically. Never create or modify secure_input presets for a tool call.",
		],
		executionMode: "sequential",
		exposure: "model-only",
		parameters: Type.Object({
			operation: Type.Union([Type.Literal("sudo"), Type.Literal("extract"), Type.Literal("test"),
				...(presets.size ? [Type.Literal("preset")] : [])]),
			args: Type.Array(Type.String({ maxLength: 1024 }), {
				minItems: 1, maxItems: 48,
				description: 'Public arguments only. sudo: ["/usr/bin/program", "arg", ...] (noninteractive, no shell). extract: ["archive.zip", "new-directory"]. test: ["archive.zip"].',
			}),
		}, { additionalProperties: false }),
		async execute(_id, params, signal, _update, ctx) {
			if (ctx.mode !== "tui") return result("Requires a local Linux Pi TUI. Do not request passwords in chat.");
			if (busy || signal?.aborted) return result("Cancelled.");
			busy = true;
			try {
				const action = plan(params, ctx.cwd, presets);
				if (!action) return result("Invalid operation or public argument list.");
				return result(await run(action, (active, line) => prompt(ctx, preview(action, !!line), active, line),
					signal ?? ctx.signal ?? new AbortController().signal));
			} catch {
				return result("Unable to run. Check the program, archive and destination (must not exist).");
			} finally {
				busy = false;
			}
		},
	});
}
