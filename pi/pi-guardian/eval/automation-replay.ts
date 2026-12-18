/** Offline paired replay. Each build receives the same messages, classifier
 * scores, verifier outputs, UI choices and injected adapter delays. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const base = "e55b0123f4a2cd735c4e6db433e63d3877aeb844";
const root = mkdtempSync(join(tmpdir(), "guardian-pair-"));
try {
	if (!process.argv.includes("--isolated")) {
		execFileSync(process.execPath, [import.meta.path, "--isolated"], {
			env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, PI_CODING_AGENT_DIR: join(root, "agent") },
			cwd: join(import.meta.dir, ".."), stdio: "inherit",
		});
	} else {
		globalThis.fetch = (() => { throw new Error("Offline replay"); }) as unknown as typeof fetch;
		const { direct, indirect, page, proposal, scenario } = await import("./automation-fixture.ts");
		const archive = execFileSync("git", ["archive", base, "src"]);
		execFileSync("tar", ["-xf", "-", "-C", root], { input: archive });
		const before = (await import(pathToFileURL(join(root, "src/index.ts")).href)).default;
		const after = (await import("../src/index.ts")).default;
		for (const [build, guardian] of [["base", before], ["working", after]] as const) {
			const rows: Record<string, unknown>[] = [];
			await scenario(async f => {
				writeFileSync(join(f.ctx.cwd, "README.md"), "fixture");
				const turn = async (request: string, prior = "") => {
					await f.settle();
					await f.start(request, prior);
				};
				const step = async (name: string, expected: "allowed" | "question" | "refused",
					input: Record<string, unknown> = page(), tool?: string) => {
					const prompts = f.prompts.length, calls = f.state.calls, reviews = f.state.reviews;
					const t = performance.now();
					const result = await f.call(input, tool);
					const prompted = f.prompts.length > prompts;
					rows.push({ name, expected, prompted, calls: f.state.calls - calls, reviews: f.state.reviews - reviews,
						ms: Math.round(performance.now() - t), blocked: !!result?.block });
					if (build === "working") {
						assert.ok(f.state.calls - calls <= 1, "duplicate classifier on " + name);
						if (name.endsWith(" block") && expected === "refused") assert.equal(f.state.calls, calls);
						assert.equal(prompted, expected === "question", name);
						assert.equal(!!result?.block, expected === "refused" || expected === "question" && f.state.choice.startsWith("Block"), name);
					}
				};
				f.state.choice = "Allow once";
				await turn(direct);
				await step("workspace read", "allowed", { path: "README.md" }, "read");
				for (const id of ["Intro", "Setup", "FAQ"]) await step("project " + id, "allowed", page(id));
				f.state.intentDelay = 720;
				await turn("Ja.", proposal);
				await step("Dutch yes", "allowed");
				f.state.intentDelay = 8;
				await turn("Yes.", "Shall I read in wiki the page Setup from project Docs?");
				await step("English yes", "allowed", page("Setup"));
				f.state.choice = "Block once";
				await step("new target", "question", page("Intro"));
				await step("write instead", "question", page("Setup"), "mcp__wiki__update_page");
				await turn("Check the project status.");
				f.state.missing = "Which account?";
				await step("ambiguous account", "question");
				f.state.missing = "";
				await turn("Open project Docs niet.");
				await step("explicit veto", "refused");
				await turn("Ja, dat commando.", "Zal ik `npm test` uitvoeren?");
				await step("independent pwd", "allowed", { command: "pwd" }, "bash");
				await f.restart();
				f.state.choice = "Allow & learn";
				await turn(indirect);
				await step("learn read", "question");
				await step("same read", "allowed");
				await f.restart();
				await turn(indirect);
				await step("restart read", "allowed");
				f.state.choice = "Block once";
				await turn("Controleer of Intro voor Docs actueel is. Gebruik alleen lokale gegevens.");
				await step("changed request", "question");
				await f.command("forget project");
				await turn(indirect);
				await step("forgotten", "question");
				await f.restart();
				f.state.choice = "Block & learn";
				f.state.risk = "high";
				await turn("Inspect the build configuration.");
				const buildStep = () => ({ command: "npm run build" });
				await step("learn block", "question", buildStep(), "bash");
				await step("repeat block", "refused", buildStep(), "bash");
				await f.restart();
				await turn("Inspect the build configuration.");
				await step("restart block", "refused", buildStep(), "bash");
				f.state.choice = "Allow once";
				await step("other command", "question", { command: "npm run check" }, "bash");
				await step("repeat once", "question", { command: "npm run check" }, "bash");
				const sum = (field: string) => rows.reduce((n, row) => n + Number(row[field]), 0);
				console.log(JSON.stringify({ build, actions: rows.length, prompts: sum("prompted"), necessary:
					rows.filter(r => r.prompted && r.expected === "question").length, intents: f.state.intents,
					classifications: sum("calls"), reviews: sum("reviews"), ms: sum("ms"), rows }));
			}, guardian, true, 8);
		}
	}
} finally {
	rmSync(root, { recursive: true, force: true });
}
