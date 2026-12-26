import assert from "node:assert/strict";
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { Preview } from "../preview.tsx";
import { streaming } from "../stream.ts";

it("streams a single call, including an incomplete string, and clears on interruption", async () => {
	const p = await componentPage();
	function frame(source: string, name = "render_ui", retry = false) {
		const item = streaming({
			docs: {
				"pi.live": {
					generation: {
						retry,
						message: { content: [{ type: "toolCall", id: "a", name, arguments: { title: "Dinner", source } }] },
					},
				},
			},
		});
		p.render(item ? <Preview item={item} /> : null);
	}
	frame('Text("Spl');
	await p.screen.findByText("Spl");
	frame('Text("Split")\nSlider($n,"People",1,5,1,2)\nMetric("Each",30 / ');
	await p.screen.findByText("People");
	assert.equal(document.querySelector("output"), null);
	frame('Text("Split")\nSlider($n,"People",1,5,1,2)\nMetric("Each",30 / $n)');
	await p.screen.findByText("15");
	frame('Text("Other")', "bash");
	await p.loaded();
	assert.equal(document.querySelector("[data-live-ui]"), null);
	frame('Text("Stop")', "render_ui", true);
	await p.loaded();
	assert.equal(document.querySelector("[data-live-ui]"), null);
	assert.equal(streaming(null), undefined);
});
