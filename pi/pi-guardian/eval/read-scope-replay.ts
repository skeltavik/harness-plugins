/** Paired project B runs with and without project A's read-kind marker.
 * Both retain A's exact local grant. No actual connector or provider is used. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type install from "../src/index.ts";

const base = "83f10d1a9a97134e0e35e6826c8cc4ff68ee1b4d";

type Row = {
	expected: "existing" | "explicit" | "question";
	questions: number;
	bindings: number;
	intents: number;
	classifications: number;
	reviews: number;
};

async function compare(guardian: typeof install, build: string) {
	const { scenario, indirect } = await import("./automation-fixture.ts");
	await scenario(async f => {
		await f.start(indirect);
		await f.call();
		assert.equal(f.memory()[0].readKind, "page");
		f.ctx.cwd = join(f.ctx.cwd, "nested");
		f.state.choice = "Block once";
		const run = async (marker: boolean) => {
			await f.restart();
			assert.equal(!!f.memory()[0].readKind, marker);
			f.requests.length = f.notices.length = 0;
			const rows: Row[] = [];
			const step = async (request: string, page: string, expected: Row["expected"]) => {
				await f.settle();
				const { calls, reviews, intents, bindings } = f.state;
				const prompts = f.prompts.length;
				await f.start(request);
				const result = await f.call({ project: "Manual", page });
				const questions = f.prompts.length - prompts;
				rows.push({ expected, questions, bindings: f.state.bindings - bindings, intents: f.state.intents - intents,
					classifications: f.state.calls - calls, reviews: f.state.reviews - reviews });
				assert.equal(!!result?.block, questions === 1);
				if (build === "working") assert.equal(questions, Number(expected === "question"), request);
			};
			await step("Read in wiki the page Setup from project Manual.", "Setup", "existing");
			await step("Lees de pagina Setup van project Manual via wiki.", "Setup", "explicit");
			await step("Please read page FAQ from project Manual using wiki.", "FAQ", "explicit");
			await step("Bekijk via wiki de pagina’s Setup en FAQ in project Manual.", "Setup", "explicit");
			await step("In project Manual, read the page Setup on wiki.", "Setup", "explicit");
			await step("Controleer of Setup actueel is.", "Setup", "question");
			await step("Read page FAQ from project Manual.", "FAQ", "question");
			await step("Lees de pagina Setup van project Manual via wiki.", "FAQ", "question");
			await step("Read page Setup from project Manual using wiki if permitted.", "Setup", "question");
			await step("", "Setup", "question");
			assert.doesNotMatch(f.requests.join(" "), /Intro|Controleer of Intro|Familiar page read|readKind/);
			assert.equal(f.notices.some(n => n.includes("Familiar page read")), marker);
			const sum = (key: keyof Omit<Row, "expected">) => rows.reduce((n, r) => n + r[key], 0);
			if (build === "working") {
				assert.equal(sum("bindings"), rows.length * 2);
				assert.equal(sum("classifications"), rows.length);
				assert.equal(sum("reviews"), rows.length);
			}
			console.log(JSON.stringify({ build, marker, actions: rows.length, questions: sum("questions"),
				required: rows.filter(r => r.expected === "question" && r.questions).length,
				bindings: sum("bindings"), classifications: sum("classifications"), intents: sum("intents"), reviews: sum("reviews") }));
			return { rows, requests: [...f.requests] };
		};
		const withMarker = await run(true);
		await f.command("forget reads");
		const withoutMarker = await run(false);
		assert.deepEqual(withMarker.rows, withoutMarker.rows);
		assert.ok(JSON.stringify(withMarker.requests) === JSON.stringify(withoutMarker.requests), "model inputs differ");
	}, guardian);
}

const root = mkdtempSync(join(tmpdir(), "guardian-marker-"));
try {
	if (!process.argv.includes("--isolated")) {
		execFileSync(process.execPath, [import.meta.path, "--isolated"], {
			env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, PI_CODING_AGENT_DIR: join(root, "agent") },
			cwd: join(import.meta.dir, ".."), stdio: "inherit",
		});
	} else {
		globalThis.fetch = (() => { throw new Error("Offline replay"); }) as unknown as typeof fetch;
		execFileSync("tar", ["-xf", "-", "-C", root], { input: execFileSync("git", ["archive", base, "src"]) });
		await compare((await import(pathToFileURL(join(root, "src/index.ts")).href)).default, "83f10d1");
		await compare((await import("../src/index.ts")).default, "working");
	}
} finally {
	rmSync(root, { recursive: true, force: true });
}
