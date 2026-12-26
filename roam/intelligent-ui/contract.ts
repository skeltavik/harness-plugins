import {
	arr,
	editor,
	type IdOf,
	int,
	method,
	nul,
	obj,
	participant,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { intelligentUiPlugin as plugin } from "./plugin.ts";
export const PanelView = plugin.view("panel");
export const Content = obj({
	title: str({ min: 1, max: 150 }),
	source: str({ min: 1, max: 24000 }),
	values: str({ max: 4096 }),
});
export type Content = Static<typeof Content>;
export const Revision = obj({ rev: int({ min: 1 }), content: Content });
export type Revision = Static<typeof Revision>;
export const History = arr(Revision, { max: 20 });
export const Panel = plugin.thing("panel", {
	version: 1,
	make: { atLeast: editor },
	input: Content,
	state: { history: History },
	methods: {
		current: method(obj({}), Revision),
		save: method(obj({ base: int({ min: 1 }), content: Content }), nul()),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["history", "current"], atLeast: viewer },
		write: { label: messages.message("tickWrite"), gives: ["read", "save"], atLeast: participant },
	},
});
export type PanelId = IdOf<typeof Panel>;
export const PanelId = str<PanelId>({ min: 1, max: 120 });
