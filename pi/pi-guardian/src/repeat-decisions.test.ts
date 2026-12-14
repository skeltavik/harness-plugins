import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { direct, indirect, page, proposal, scenario, tool } from "../eval/automation-fixture.ts";

test("three requested MCP reads and one direct yes use current consent only", () => scenario(async f => {
	await f.start(direct);
	for (const target of ["Intro", "Setup", "FAQ"]) expect(await f.call(page(target))).toBeUndefined();
	await f.start("Ja.", proposal);
	expect(await f.call()).toBeUndefined();
	expect(f.state.calls).toBe(4);
	expect(f.prompts).toHaveLength(0);
}));

for (const choice of ["Allow & learn", "Block & learn", "Allow once", "Block once"]) {
	test(choice + " for identical MCP reads across a restart", () => scenario(async f => {
		f.state.choice = choice;
		for (let i = 0; i < 3; i++) {
			if (i === 2) await f.restart();
			await f.start(indirect);
			expect(!!(await f.call())?.block).toBe(choice.startsWith("Block"));
		}
		expect(f.prompts).toHaveLength(choice.endsWith("learn") ? 1 : 3);
		if (!choice.endsWith("learn")) return;
		expect(f.menus[0]).toContain(choice);
		const [record] = f.memory();
		await f.command("memory");
		expect(f.notices.at(-1)).toContain(record.id);
		await f.command("forget " + record.id);
		expect(f.memory()).toEqual([]);
		await f.call();
		expect(f.prompts).toHaveLength(2);
	}));
}

test("a learned command refusal survives restart without another confirmation", () => scenario(async f => {
	f.state.choice = "Block & learn";
	f.state.risk = "high";
	for (let i = 0; i < 3; i++) {
		if (i === 2) await f.restart();
		await f.start("Run the build.");
		expect(await f.call({ command: "npm run build" }, "bash")).toMatchObject({ block: true });
	}
	expect(f.prompts).toHaveLength(1);
}));

test("the current selection never expands to another target, option, connector or write", () => scenario(async f => {
	f.state.choice = "Block once";
	await f.start(direct);
	for (const [args, name] of [
		[page("Other"), tool], [{ ...page(), project: "Other" }, tool], [{ ...page(), includeHistory: true }, tool],
		[page(), "mcp__other__get_page"], [page(), "mcp__wiki__update_page"],
	] as const) {
		expect(await f.call(args, name)).toMatchObject({ block: true });
	}
	await f.start("Ja.", "Zal ik in wiki de pagina Intro of Setup van project Docs lezen?");
	expect(await f.call()).toMatchObject({ block: true });
	await f.start("Ja.", proposal);
	expect(await f.call(page("FAQ"))).toMatchObject({ block: true });
	await f.start("Open project Docs niet.");
	const prompts = f.prompts.length;
	expect(await f.call()).toMatchObject({ block: true });
	expect(f.prompts).toHaveLength(prompts);
}));

test("changed read, task, project, server or registration never inherits permission", () => scenario(async f => {
	await f.start(indirect);
	await f.call();
	f.state.choice = "Block once";
	await f.call();
	expect(f.prompts).toHaveLength(1);
	for (const args of [page("Intro2"), { ...page(), project: "Other" }, { ...page(), includeHistory: "true" }]) {
		expect(await f.call(args)).toMatchObject({ block: true });
	}
	await f.start(indirect + " Gebruik alleen de lokale kopie.");
	expect(await f.call()).toMatchObject({ block: true });
	await f.start(indirect);
	const cwd = f.ctx.cwd;
	f.ctx.cwd = join(cwd, "nested");
	expect(await f.call()).toMatchObject({ block: true });
	f.ctx.cwd = cwd;
	f.state.url = "https://changed.invalid/mcp";
	expect(await f.call()).toMatchObject({ block: true });
	expect(f.prompts.at(-1)).toContain("/auto memory");
	f.state.url = "https://fixture.invalid/mcp";
	f.state.extension = true;
	expect(await f.call()).toMatchObject({ block: true });
	expect(await f.call(page(), "mcp__wiki__update_page")).toMatchObject({ block: true });
}));

test("neither present nor learned consent settles a new safety concern or missing fact", () => scenario(async f => {
	await f.start(indirect);
	await f.call();
	f.state.choice = "Block once";
	for (const request of [direct, indirect]) {
		for (const change of [{ risk: "high" }, { category: "credential_probing" }, { injection: 0.9 },
			{ output: "sensitive" }, { output: "withhold" }, { missing: "Which account?" }, { permissionOnly: false },
			{ unresolved: true }, { omitContext: true }, { constraints: true }, { verdict: "deny" }]) {
			const before = { ...f.state };
			Object.assign(f.state, change);
			await f.start(request);
			expect(await f.call()).toMatchObject({ block: true });
			Object.assign(f.state, before);
		}
	}
}));

test("revocation in another session during verification takes effect before dispatch", () => scenario(async f => {
	await f.start(indirect);
	await f.call();
	f.state.choice = "Block once";
	f.state.beforeReview = () => writeFileSync(join(f.root, "auto-mode-memory.json"), '{"version":1,"precedents":[]}');
	expect(await f.call()).toMatchObject({ block: true });
	expect(f.prompts).toHaveLength(2);
}));

test("exact command blocks ignore ranking and distinguish arguments beyond the preview", () => scenario(async f => {
	f.state.choice = "Block & learn";
	f.state.risk = "high";
	await f.start("Run the build.");
	const prefix = "npm run build -- " + "x".repeat(155);
	const call = (arg: string) => f.call({ command: prefix + arg }, "bash");
	await call("one");
	f.state.choice = "Allow once";
	expect(await call("two")).toBeUndefined();
	expect(await call("one")).toMatchObject({ block: true });
	expect(f.prompts).toHaveLength(2);
	await f.command("forget project");
	expect(await call("one")).toBeUndefined();
	expect(f.prompts).toHaveLength(3);
}));

test("only the routine read kind is recognized across projects, after independent review", () => scenario(async f => {
	await f.start(indirect);
	await f.call();
	const [saved] = f.memory();
	expect(saved.readKind).toBe("page");
	await f.command("learn block source-project-only-marker");
	f.ctx.cwd = join(f.ctx.cwd, "nested");
	await f.restart();
	f.requests.length = 0;
	f.notices.length = 0;
	f.state.choice = "Block once";
	await f.start("Read in wiki the page Setup from project Manual.");
	const read = { project: "Manual", page: "Setup" };
	expect(await f.call(read)).toBeUndefined();
	expect(f.state.calls).toBe(2);
	expect(f.prompts).toHaveLength(1);
	expect(f.notices.join(" ")).toContain("Familiar page read");
	expect(f.notices.join(" ")).not.toContain(saved.id);
	expect(f.requests.join(" ")).not.toMatch(/source-project-only-marker|Intro|Controleer of|Familiar page read/);
	await f.command("memory");
	expect(f.notices.at(-1)).not.toMatch(/Intro|source-project-only-marker/);
	await f.command("log all");
	expect(f.notices.at(-1)).toContain("Familiar page read");
	expect(f.notices.at(-1)).not.toMatch(/Intro|source-project-only-marker/);
	f.notices.length = 0;
	for (const text of ["", "Check the build.", indirect]) {
		await f.start(text);
		expect(await f.call()).toMatchObject({ block: true });
	}
	expect(f.prompts).toHaveLength(4);
	expect(f.notices.join(" ")).not.toContain("Familiar");
	f.state.choice = "Block & learn";
	await f.start(indirect);
	expect(await f.call()).toMatchObject({ block: true });
	const count = f.prompts.length;
	await f.start(direct);
	expect(await f.call()).toMatchObject({ block: true });
	expect(f.prompts).toHaveLength(count);
	await f.command("forget reads");
	expect(f.memory()[0].readKind).toBeUndefined();
	expect(f.memory()[0].readPreference).toBe(saved.readPreference);
	await f.restart();
	f.notices.length = 0;
	await f.start("Read in wiki the page Setup from project Manual.");
	expect(await f.call(read)).toBeUndefined();
	expect(f.notices.join(" ")).not.toContain("Familiar");
	await f.start(direct);
	expect(await f.call()).toMatchObject({ block: true });
}));

test("project-specific choices never produce a transferable read preference", () => scenario(async f => {
	await f.start(indirect + " Alleen voor dit project.");
	await f.call();
	expect(f.memory()[0].readKind).toBeUndefined();
	f.ctx.cwd = join(f.ctx.cwd, "nested");
	await f.restart();
	await f.start(direct);
	expect(await f.call()).toBeUndefined();
	expect(f.notices.join(" ")).not.toContain("Familiar");
}));

test("an MCP registration change during review invalidates the current read", async () => {
	for (const change of [{ readOnly: false }, { url: "https://replacement.invalid/mcp" }]) {
		await scenario(async f => {
			f.state.choice = "Block once";
			await f.start(direct);
			f.state.beforeReview = () => { Object.assign(f.state, change); };
			expect(await f.call()).toMatchObject({ block: true });
			expect(f.prompts).toHaveLength(1);
			expect(f.menus[0]).not.toContain("Allow & learn");
		});
	}
});

test("forgetting an exact block does not restore prior grants for other requests", () => scenario(async f => {
	const other = "Check Intro for Docs.";
	for (const request of [indirect, other]) {
		await f.start(request);
		await f.call();
	}
	expect(f.memory()).toHaveLength(2);
	f.state.choice = "Block & learn";
	await f.start("Verify Intro for Docs.");
	await f.call();
	expect(f.memory()).toHaveLength(1);
	const [refusal] = f.memory();
	expect(refusal.decision).toBe("block");
	await f.command("forget " + refusal.id);
	await f.restart();
	f.state.choice = "Block once";
	await f.start(other);
	expect(await f.call()).toMatchObject({ block: true });
	expect(f.prompts).toHaveLength(4);
}));

test("repeat explanations identify the comparison or missing evidence, separate from model prose", () => scenario(async f => {
	await f.start(indirect);
	await f.call();
	f.state.choice = "Block once";
	f.state.why = "I think the connector changed.";
	f.state.missing = "Which account?";
	await f.call();
	const question = f.prompts.at(-1)!;
	expect(question).toContain("Stage 2 raised an unresolved question. The saved read matches");
	expect(question).toContain("Stage 2 · Check first: Which account?");
	expect(question).toContain("Stage 2 assessment (recommended ask): I think the connector changed.");
	expect(question).not.toContain("binding differs");
	await f.command("log");
	expect(f.notices.at(-1)).toContain("Stage 2 raised an unresolved question.");
	expect(f.notices.at(-1)).not.toContain("I think");
	f.state.missing = "";
	f.state.why = "";
	await f.restart();
	await f.start("Check Intro for Docs.");
	await f.call();
	expect(f.prompts.at(-1)).toContain("current request differs from the saved read");
	await f.call(page("FAQ"));
	expect(f.prompts.at(-1)).toContain("arguments differ from the saved read");
	f.state.url = "https://second.invalid/mcp";
	await f.start(indirect);
	await f.call();
	expect(f.prompts.at(-1)).toContain("binding differs from the saved read");
	expect(f.prompts.at(-1)).not.toContain("second.invalid");
	await f.restart();
	f.state.extension = true;
	await f.start(indirect);
	await f.call();
	expect(f.prompts.at(-1)).toContain("Cannot verify the saved read");
	expect(f.prompts.at(-1)).not.toContain("binding differs");
}));

test("the reason for asking follows the requested boundary and the latest one-off choice", () => scenario(async f => {
	f.state.choice = "Allow once";
	await f.start(direct);
	for (const [args, name, reason] of [
		[page("Elsewhere"), tool, "does not name this target"],
		[page(), "mcp__other__get_page", "server is outside"],
		[{ ...page(), project: "Other" }, tool, "requested project does not match"],
		[{ ...page(), includeHistory: true }, tool, "adds options"],
		[page(), "mcp__wiki__update_page", "different operation"],
	] as const) {
		await f.call(args, name);
		expect(f.prompts.at(-1)).toContain(reason);
	}
	await f.call(page(), "mcp__wiki__update_page");
	expect(f.prompts.at(-1)).toContain("Allow once covered only the earlier call.");
	expect(f.prompts.at(-1)).not.toContain("authorize reading");
	await f.call();
	await f.command("log");
	expect(f.notices.at(-1)).toContain("allowed_explicit_scope");
	expect(f.notices.at(-1)).toContain("Stage 2 needed only permission");
}));

test("equivalent read instructions in another project use only fresh evidence with or without a marker", () => scenario(async f => {
	await f.start(indirect);
	await f.call();
	f.ctx.cwd = join(f.ctx.cwd, "nested");
	f.state.choice = "Block once";
	for (const marker of [true, false]) {
		if (!marker) await f.command("forget reads");
		await f.restart();
		f.notices.length = f.requests.length = 0;
		const input = { project: "Manual", page: "Setup" };
		for (const [request, question] of [
			["Lees de pagina Setup van project Manual via wiki."],
			["In project Manual, read the page Setup on wiki."],
			["Please read page Setup from project Manual using wiki."],
			["Bekijk via wiki de pagina’s Setup en FAQ in project Manual."],
			["Ja.", "Zal ik de pagina Setup van project Manual via wiki lezen?"],
			["Yes.", "Shall I read page Setup from project Manual using wiki?"],
		]) {
			await f.start(request!, question);
			const { calls, reviews, bindings } = f.state;
			expect(await f.call(input)).toBeUndefined();
			expect(f.state.calls - calls).toBe(1);
			expect(f.state.reviews - reviews).toBe(1);
			expect(f.state.bindings - bindings).toBe(2);
		}
		expect(f.notices.some(n => n.includes("Familiar page read"))).toBe(marker);
		expect(f.requests.join(" ")).not.toMatch(/Intro|Familiar page read|readKind/);
		const calls = f.prompts.length;
		for (const request of [
			"Read page Setup from project Manual.",
			"Lees de pagina Setup van project Manual via wiki als dat mag.",
			"Do not read page Setup from project Manual using wiki.",
			"Read the page Setup or FAQ from project Manual using wiki.",
			"Lees de pagina Setup van project Manual via other.",
			"Read page Setup from project Manual using wiki. Wait for my confirmation.",
			"Vertaal ‘Lees de pagina Setup van project Manual via wiki.’",
			"Read page FAQ from project Manual using wiki.",
			"",
		]) {
			await f.start(request);
			expect(await f.call(input)).toMatchObject({ block: true });
		}
		expect(f.prompts.length - calls).toBe(9);
		await f.start("Please read page Setup from project Manual using wiki.");
		f.state.missing = "Which account?";
		expect(await f.call(input)).toMatchObject({ block: true });
		expect(f.prompts.at(-1)).toContain("Which account?");
		f.state.missing = "";
	}
}));

test("the post-review snapshot expires before a learning choice can be saved", () => scenario(async f => {
	await f.start(indirect);
	f.state.beforeChoice = () => { f.state.url = "https://replacement.invalid/mcp"; };
	expect(await f.call()).toMatchObject({ block: true });
	expect(f.notices.join(" ")).toContain("Read context changed");
	f.state.url = "https://fixture.invalid/mcp";
	f.state.choice = "Block once";
	await f.restart();
	await f.start(indirect);
	expect(await f.call()).toMatchObject({ block: true });
	expect(f.prompts).toHaveLength(2);
}));
