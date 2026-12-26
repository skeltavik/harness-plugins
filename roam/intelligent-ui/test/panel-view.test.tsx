import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { fireEvent, waitFor } from "@testing-library/dom";
import { Panel, PanelView } from "../contract.ts";

const input = {
	title: "Dinner",
	source: 'Slider($n,"People",1,10,1,4)\nMetric("Each",120 / $n)\nBars("Price",["All","Each"],[120,120 / $n])',
	values: "{}",
};
it("calculates immediately, saves only on demand and shows history", async () => {
	const p = await componentPage({ as: "participant" });
	const id = await p.make(Panel, { name: "Dinner", input });
	p.show(id, PanelView);
	const slider = await p.screen.findByRole("slider", { name: "People" });
	const result = () => document.querySelector("output")?.textContent;
	assert.equal(result(), "30");
	fireEvent.change(slider, { target: { value: "5" } });
	await waitFor(() => assert.equal(result(), "24"));
	await p.user.click(await p.screen.findByRole("button", { name: "Save for everyone" }));
	const versions = await p.screen.findByRole("combobox", { name: "Version" });
	await waitFor(() => assert.ok(!versions.hasAttribute("disabled")));
	fireEvent.change(versions, { target: { value: "1" } });
	await waitFor(() => assert.equal(result(), "30"));
	await p.user.click(await p.screen.findByRole("button", { name: "Load latest" }));
	await waitFor(() => assert.equal(result(), "24"));
	await p.setRole("viewer");
	await waitFor(() => assert.equal(p.screen.queryByRole("button", { name: "Edit source" }), null));
	await p.user.click(await p.screen.findByRole("button", { name: "Ask Pi" }));
	await p.screen.findByRole("button", { name: "Copy request" });
	await p.setRole("none");
	await waitFor(() => assert.equal(document.querySelector("output"), null));
});
it("renders chart, coordinates and table at phone width, in Dutch and dark mode", async () => {
	const p = await componentPage({
		as: "viewer",
		colorScheme: "dark",
		expectErrors: "Host pi.things falls back to English for notGiven in Dutch. No other reports allowed.",
		viewport: { width: 360, height: 720, phone: true },
	});
	const id = await p.make(Panel, {
		input: {
			...input,
			source:
				input.source +
				'\nLine("Trend",["A","B"],[3,4])\nMap([["Gent",51.05,3.73],["Brugge",51.2,3.23]])\nTable(["Name","Value"],[["n",$n]])',
		},
	});
	p.show(id, PanelView);
	await p.screen.findByRole("table");
	p.setLanguage("nl");
	await p.screen.findByRole("button", { name: "Vraag Pi" });
	await p.user.click(await p.screen.findByRole("button", { name: "2. Brugge" }));
	await p.screen.findByText(/Brugge \(51.2/);
	const el = document.querySelector("[data-panel-version]")!;
	assert.ok(el.clientWidth > 0 && el.scrollWidth <= el.clientWidth + 1);
	assert.equal(p.screen.queryByRole("button", { name: "Bron bewerken" }), null);
	for (const report of p.errors)
		assert.deepEqual(report, {
			kind: "fallback",
			namespace: "pi.things",
			locale: "nl",
			key: "notGiven",
			used: undefined,
		});
});

import { sessionOf } from "@earendil-works/pi-roam/v1";
import { ROOT_MAIN } from "@earendil-works/pi-roam/v1/sessions";
import { useRegistry } from "@earendil-works/pi-roam/v1/web";
import { ComposerParts, ToolCards } from "@earendil-works/pi-roam/v1/web/transcript";

it("draws the registered inline card, updates across two readers, and inserts a reviewed draft", async () => {
	const p = await componentPage({ as: "participant" });
	const id = await p.make(Panel, { input });
	const session = sessionOf(p.team);
	let inserted = "";
	function TranscriptFixture() {
		const card = useRegistry(ToolCards)?.get("render_ui")?.value.card;
		const slot = useRegistry(ComposerParts)?.get("bram.intelligent-ui.draft")?.value;
		const Item = card?.item;
		if (!Item || slot?.slot !== "below") return null;
		const Bridge = slot.component;
		const call = { session, name: "render_ui", args: { kind: "object", value: {} }, status: "done" } as const;
		return (
			<>
				<Bridge
					where={{ workspace: p.team, session, conversation: ROOT_MAIN }}
					insert={(v) => {
						inserted += String(v);
					}}
					focus={() => {}}
				/>
				<Item call={{ ...call, details: { panel: id } }} />
				<Item call={{ ...call, subject: { panel: id } }} />
			</>
		);
	}
	p.render(<TranscriptFixture />);
	const sliders = await p.screen.findAllByRole("slider", { name: "People" });
	assert.equal(sliders.length, 2);
	fireEvent.change(sliders[0]!, { target: { value: "6" } });
	await p.user.click(await p.screen.findByRole("button", { name: "Save for everyone" }));
	await waitFor(() =>
		assert.deepEqual(
			Array.from(document.querySelectorAll("output"), (e) => e.textContent),
			["20", "20"],
		),
	);
	await waitFor(() => assert.equal(document.querySelectorAll('[data-panel-version="2"]').length, 2));
	await p.loaded();
	await p.user.click(p.screen.getAllByRole("button", { name: "Ask Pi" })[0]!);
	assert.equal(inserted, "");
	await p.user.click(await p.screen.findByRole("button", { name: "Insert into chat" }));
	assert.ok(inserted.includes(id) && inserted.includes('"$n":6'));
	p.render(null);
	await p.loaded();
	p.render(<TranscriptFixture />);
	await waitFor(() =>
		assert.deepEqual(
			Array.from(document.querySelectorAll("output"), (e) => e.textContent),
			["20", "20"],
		),
	);
});
