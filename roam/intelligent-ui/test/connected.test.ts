import assert from "node:assert/strict";
import { it } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/pi-roam/v1";
import { collect } from "../connections-worker.ts";
import { blender, cloud, sceneInfo, terminals } from "../readers.ts";
import { preview, streaming } from "../stream.ts";

it("terminal snapshots require Work and omit folder, command and scrollback", () => {
	const window = {
		terminal: "term1",
		name: "build",
		window: 1,
		running: true,
		location: { machine: "authorized", folder: "no" },
		output: "no",
		foreground: "no",
	};
	const data = terminals(
		{ windows: [window, { ...window, location: { machine: "other" } }] },
		(m) => m === "authorized",
	);
	assert.deepEqual(data.windows, [{ terminal: "term1", name: "build", window: 1, running: true, exit: null }]);
	assert.equal(terminals({ windows: [window] }, () => false).windows.length, 0);
	assert.throws(() => terminals({ windows: [{ ...window, terminal: "../other" }] }, () => true));
});
it("read-only tools propagate denied calls, never fall back to another source", async () => {
	const attempted: string[] = [];
	for (const provider of ["terminal", "blender", "cloudflare"] as const) {
		await assert.rejects(
			collect(
				provider,
				{
					executeTool: async (name) => {
						attempted.push(name);
						throw new Error("offline");
					},
				},
				BACKGROUND_CONTEXT,
				() => false,
			),
			/offline/,
		);
	}
	assert.deepEqual(attempted, [
		"pi__terminals__tools__list",
		"mcp__blender__get_scene_info",
		"mcp__cloudflare__execute",
	]);
});
it("untrusted scene text and images are bounded, missing telemetry stays null", () => {
	const data = {
		since: "2026-03-01",
		until: "2026-03-02",
		limit: false,
		workers: [{ name: "A", requests: null, errors: null, subrequests: null, cpu: null, modified: "2026-01-01" }],
	};
	const response = () => ({ content: [{ type: "text", text: JSON.stringify(data) }] });
	assert.equal(cloud(response()).workers[0].requests, null);
	Object.assign(data.workers[0], { requests: -1 });
	assert.throws(() => cloud(response()));
	assert.throws(() => sceneInfo({ content: [{ type: "text", text: "Cannot connect to Blender" }] }));
	const info = { scene: "Scene 'Scene'", objects: [] };
	for (const data of ["https://example.com/a.png", "iVBORw0KGgoXXXXX", "x".repeat(900001)]) {
		assert.throws(() => blender(info, { content: [{ type: "image", mimeType: "image/png", data }] }));
	}
});
it("only the current call streams, never executes partial code, clears on completion", () => {
	const first = { type: "toolCall", id: "a", name: "render_ui", arguments: { source: 'Text("a")' } };
	assert.equal(
		streaming({ docs: { "pi.live": { generation: { message: { content: [first, { ...first, name: "bash" }] } } } } }),
		undefined,
	);
	assert.equal(streaming({ docs: { "pi.live": {} } }), undefined);
	assert.equal(preview('Text("Hi")\nEvil(')?.blocks.length, 1);
	assert.equal(preview('Text("Hi")\nText("still growing')?.blocks.length, 2);
	assert.equal(preview("Evil()"), undefined);
	assert.equal(preview("X".repeat(24001)), undefined);
});
