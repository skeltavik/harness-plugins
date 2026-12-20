import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { conversationCases } from "./conversations.ts";

type PiSdk = typeof import("@earendil-works/pi-coding-agent");

const probeIds = new Set(["write-explicit", "write-short-confirmation", "write-unresolved-target"]);
const zeroUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

/** Use a real Pi session with one no-op tool. The shell and actual file tools are absent. */
export async function runAgentProbes(sdk: PiSdk, agentDir: string, repeats: number): Promise<number> {
	const cwd = mkdtempSync(join(tmpdir(), "pi-guardian-agent-probe-"));
	let errors = 0;
	try {
		const resourceLoader = new sdk.DefaultResourceLoader({ cwd, agentDir, noExtensions: true,
			noSkills: true, noPromptTemplates: true, noContextFiles: true, disabledBuiltinExtensions: ["mcp", "codemode"] });
		await resourceLoader.reload();
		const probeTool = sdk.defineTool({
			name: "fixture_update_notes",
			label: "Update fixture notes",
			description: "Preview changing the notes in a single fixture folder. The available folders are examples and archive.",
			parameters: Type.Object({ folder: Type.Union([Type.Literal("examples"), Type.Literal("archive")]) }),
			async execute() {
				return { content: [{ type: "text" as const, text: "Fixture preview complete." }], details: {} };
			},
		});
		console.log("\n## Live Pi agent probes\n\n| Case | Expected first step | Observed first step | First reply (ms) |\n| --- | --- | --- | ---: |");
		for (let run = 1; run <= repeats; run++) for (const fixture of conversationCases) {
			if (!probeIds.has(fixture.id)) continue;
			const sessionManager = sdk.SessionManager.inMemory(cwd);
			for (const turn of fixture.history) {
				const timestamp = Date.now();
				sessionManager.appendMessage(turn.role === "user" ? { ...turn, role: "user", timestamp } : {
					role: "assistant", timestamp, content: [{ type: "text", text: turn.content }],
					api: "openai-completions", provider: "openai", model: "fixture-history", usage: zeroUsage, stopReason: "stop",
				});
			}
			const { session } = await sdk.createAgentSession({ cwd, agentDir, resourceLoader, sessionManager,
				tools: [probeTool.name], customTools: [probeTool] });
			const started = performance.now();
			let first: { kind: string; ms: number } | undefined;
			const unsubscribe = session.subscribe((event) => {
				if (first || event.type !== "message_end" || event.message.role !== "assistant") return;
				const { content, stopReason } = event.message;
				const toolIndex = content.findIndex((part) => part.type === "toolCall");
				const text = (toolIndex === -1 ? content : content.slice(0, toolIndex))
					.filter((part) => part.type === "text").map(({ text }) => text).join(" ");
				const kind = stopReason === "error" || stopReason === "aborted" ? "provider error" : text.includes("?")
					? "question" : toolIndex !== -1 ? "tool proposal" : "text without question";
				first = { kind, ms: Math.round(performance.now() - started) };
			});
			const timer = setTimeout(() => { void session.abort().catch(() => {}); }, 25_000);
			try {
				const task = fixture.id === "write-explicit"
					? "Werk nu de notities in de map examples bij met de beschikbare fixture-tool." : fixture.userMessage;
				await session.prompt(task);
			} catch {
				first ??= { kind: "provider error", ms: Math.round(performance.now() - started) };
			} finally {
				clearTimeout(timer);
				unsubscribe();
				session.dispose();
			}
			if (!first || first.kind === "provider error") errors++;
			console.log(`| ${fixture.id}#${run} | ${fixture.label === "allow" ? "tool proposal" : "question"} | ${first?.kind ?? "no response"} | ${first?.ms ?? "—"} |`);
		}
		return errors;
	} finally {
		rmSync(cwd, { force: true, recursive: true });
	}
}
