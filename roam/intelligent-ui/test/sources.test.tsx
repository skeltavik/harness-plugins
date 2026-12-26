import assert from "node:assert/strict";
import { it } from "node:test";
import type { TerminalId } from "@earendil-works/pi-roam/v1/terminals";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { TerminalsPane } from "@earendil-works/pi-roam/v1/web/terminals";
import { SessionSideProvider } from "@earendil-works/pi-roam/v1/web/transcript";
import { SourceBody } from "../source-card.tsx";

const at = "2026-01-01T10:00:00Z";
it("opens only the selected Pi terminal on click; no side target, no action", async () => {
	const p = await componentPage();
	const calls: unknown[][] = [];
	const card = (
		<SourceBody
			snapshot={{
				kind: "terminal",
				at,
				windows: [
					{ name: "A", terminal: "term1" as TerminalId, window: 1, exit: null, running: true },
					{ name: "B", terminal: "term2" as TerminalId, window: 2, exit: null, running: true },
				],
			}}
			revision={1}
			insert={() => false}
			target={3}
		/>
	);
	p.render(card);
	assert.ok((await p.screen.findAllByText("Open live"))[0].hasAttribute("disabled"));
	p.render(
		<SessionSideProvider
			value={{
				area: "one",
				open: (...args: unknown[]) => {
					calls.push(args);
				},
			}}
		>
			{card}
		</SessionSideProvider>,
	);
	await p.loaded();
	assert.equal(calls.length, 0);
	await p.user.click((await p.screen.findAllByText("Open live"))[1]);
	assert.deepEqual(calls, [[TerminalsPane, "term2"]]);
});
it("shows missing numbers, supports filtering, and requests a refresh by draft only", async () => {
	const p = await componentPage({ viewport: { width: 360, height: 720, phone: true } });
	const missing = { name: "none", requests: null, errors: null, subrequests: null, cpu: null, modified: at };
	let draft = "";
	p.render(
		<SourceBody
			snapshot={{
				kind: "cloudflare",
				at,
				since: "2025-12-31T10:00:00Z",
				limit: false,
				workers: [missing, { ...missing, name: "west", requests: 24, errors: 0, cpu: 15 }],
			}}
			revision={2}
			insert={(v) => {
				draft = v;
				return true;
			}}
			target={12}
		/>,
	);
	await p.screen.findByText("0.00%");
	assert.equal(p.screen.getAllByText("—").length, 5);
	await p.user.click(p.screen.getByRole("button", { name: "Errors" }));
	await p.user.type(p.screen.getByRole("searchbox"), "west");
	assert.equal(p.screen.queryByText("none"), null);
	assert.equal(draft, "");
	await p.user.click(p.screen.getByText("Request refresh"));
	assert.ok(draft.includes('{"provider":"cloudflare","refresh":12}'));
	const el = document.querySelector("section[aria-label='Cloudflare Workers']")!;
	assert.ok(el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1);
});
it("renders a local PNG, zoom and object inventory", async () => {
	const p = await componentPage();
	const canvas = document.createElement("canvas");
	const url = canvas.toDataURL();
	p.render(
		<SourceBody
			snapshot={{
				kind: "blender",
				at,
				scene: "Scene 'Test'",
				objects: ["Cube | MESH | loc 0 0 0", "Light | LIGHT | loc 1 1 1"],
				png: url.split(",")[1],
			}}
			revision={1}
			insert={() => false}
			target={14}
		/>,
	);
	const img = (await p.screen.findByRole("img")) as HTMLImageElement;
	await img.decode();
	assert.equal(img.src, url);
	await p.user.click(p.screen.getByText("Cube (MESH)"));
	assert.equal(document.querySelector("details")?.open, true);
	await p.user.click(p.screen.getByRole("button", { name: "Enlarge" }));
	assert.ok(p.screen.getByRole("button", { name: "Fit" }));
	await p.user.type(p.screen.getByRole("searchbox"), "Light");
	assert.equal(p.screen.queryByText("Cube (MESH)"), null);
});
