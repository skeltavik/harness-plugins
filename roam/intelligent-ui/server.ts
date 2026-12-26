import { defineFacet, invalid } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { type Content, History, Panel } from "./contract.ts";
import { compile, inputs } from "./language.ts";
import { intelligentUiPlugin as plugin } from "./plugin.ts";

const Versions = plugin.thingValue(Panel, "versions", { version: 1, schema: History, empty: [] });
function validate(content: Content): Content {
	try {
		const program = compile(content.source);
		if (!content.title.trim()) throw new Error("Missing title");
		return { ...content, values: JSON.stringify(inputs(program, content.values)) };
	} catch (error) {
		throw invalid("args", error instanceof Error ? error.message : "Invalid panel");
	}
}
export default defineFacet((host) => {
	thingServer(host, Panel, {
		values: [Versions],
		making: async ({ thing, input }, ctx) => {
			await Versions.start(thing, [{ rev: 1, content: validate(input) }], ctx);
		},
		implement: ({ thing, self }) => {
			const versions = Versions.at(self, thing);
			return {
				history: () => versions.value,
				current: async () => {
					const current = versions.value.value.at(-1);
					if (!current) throw invalid("args", "Panel unavailable");
					return current;
				},
				save: ({ base, content }, ctx) => {
					const clean = validate(content);
					return versions.update((history) => {
						if (history.at(-1)?.rev !== base)
							throw invalid("args", "A newer version exists. Read the panel again.");
						history.push({ rev: base + 1, content: clean });
						if (history.length > 20) history.shift();
						return history;
					}, ctx);
				},
			};
		},
	});
});
