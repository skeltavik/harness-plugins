import {
	arr,
	bool,
	int,
	lit,
	nul,
	num,
	obj,
	oneOf,
	Session,
	SessionId,
	type Static,
	str,
	union,
} from "@earendil-works/pi-roam/v1";
import { TerminalId } from "@earendil-works/pi-roam/v1/terminals";
import { intelligentUiPlugin as plugin } from "./plugin.ts";
export const Provider = oneOf("cloudflare", "blender", "terminal");
export type Provider = Static<typeof Provider>;
const metric = union([nul(), num({ min: 0 })]);
export const CloudData = obj({
	kind: lit("cloudflare"),
	at: str({ max: 64 }),
	since: str({ max: 64 }),
	limit: bool(),
	workers: arr(
		obj({
			name: str({ max: 150 }),
			modified: str({ max: 64 }),
			requests: metric,
			errors: metric,
			subrequests: metric,
			cpu: metric,
		}),
		{ max: 100 },
	),
});
export type CloudData = Static<typeof CloudData>;
export const SceneData = obj({
	kind: lit("blender"),
	at: str({ max: 64 }),
	scene: str({ max: 400 }),
	objects: arr(str({ max: 500 }), { max: 50 }),
	png: str({ max: 900000 }),
});
export type SceneData = Static<typeof SceneData>;
export const TerminalData = obj({
	kind: lit("terminal"),
	at: str({ max: 64 }),
	windows: arr(
		obj({
			terminal: TerminalId,
			window: int({ min: 1 }),
			running: bool(),
			name: str({ max: 64 }),
			exit: union([nul(), int()]),
		}),
		{ max: 64 },
	),
});
export type TerminalData = Static<typeof TerminalData>;
export const Snapshot = union([CloudData, SceneData, TerminalData]);
export type Snapshot = Static<typeof Snapshot>;
export const SnapshotKey = int({ min: 1 });
export const Connected = plugin.remote("connected", {
	version: 1,
	params: { session: SessionId, key: SnapshotKey },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: { snapshot: union([nul(), obj({ snapshot: Snapshot, revision: int({ min: 1 }) })]) },
	ticks: { read: { gives: ["snapshot"] } },
});
