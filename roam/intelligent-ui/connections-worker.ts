import { type Context, int, invalid, type JsonObject, obj, opt } from "@earendil-works/pi-roam/v1";
import { defineDocFamily, type ToolExecutionApi } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import { Provider, type Snapshot, SnapshotKey } from "./connected.ts";
import { intelligentUiPlugin as plugin } from "./plugin.ts";
import { analytics, blender, cloud, sceneInfo, terminals } from "./readers.ts";

type Document = { snapshot: Snapshot; revision: number };
export const Sources = defineDocFamily<Document, Document>({
	kind: plugin.id("connections"),
	version: 1,
	scope: "session",
	family: true,
	initial: (seed) => seed,
	checkpointWhen: () => true,
});
export async function collect(
	provider: Provider,
	api: Pick<ToolExecutionApi, "executeTool">,
	ctx: Context,
	mayWork: (machine: string) => boolean,
): Promise<Snapshot> {
	const run = async (namespace: string, method: string, args: JsonObject) => {
		const result = await api.executeTool(`${namespace}__${method}`, args, ctx, {
			key: method,
			namespace,
			progress: false,
		});
		if (result.isError || !result.structuredOutput) throw new Error("Source unavailable");
		return result.structuredOutput;
	};
	switch (provider) {
		case "cloudflare":
			return cloud(await run("mcp__cloudflare", "execute", { code: analytics }));
		case "blender": {
			const info = sceneInfo(
				await run("mcp__blender", "get_scene_info", { fields: ["location", "size", "details"], limit: 50 }),
			);
			return blender(info, await run("mcp__blender", "look", { mode: "viewport", shading: "solid", max_size: 480 }));
		}
		case "terminal":
			return terminals(await run("pi__terminals__tools", "list", {}), mayWork);
	}
}
export const connectedTool = (mayWork: (machine: string) => boolean) =>
	defineTool({
		name: "show_connected_ui",
		direct: true,
		scope: "main",
		replay: "unsafe",
		executionMode: "sequential",
		description:
			"Show a verified read-only panel in this session using existing permissions. cloudflare: deployed Worker names, 24h requests, errors and CPU p99 via MCP. blender: shares the actual viewport PNG and scene inventory via MCP. terminal: session window list and open-live buttons, no commands or stored output. Only use when sharing that source with session readers is intended. Omit refresh for a new card; pass a previous key as refresh only to update the same source on request. No arbitrary API calls.",
		parameters: obj({ provider: Provider, refresh: opt(SnapshotKey) }),
		structuredOutputSchema: obj({ key: SnapshotKey, provider: Provider, revision: int(), items: int() }),
		subject(_args, outcome) {
			const v = outcome?.details;
			return v && typeof v === "object" && !Array.isArray(v) ? v : {};
		},
		async execute({ provider, refresh }, api, ctx) {
			const key = refresh ?? api.taskId;
			const prior = await api.snapshot(Sources, String(key), ctx);
			if (refresh && prior?.snapshot.kind !== provider) throw invalid("args", "No matching panel in this session");
			let snapshot: Snapshot;
			try {
				snapshot = await collect(provider, api, ctx, mayWork);
			} catch {
				throw invalid(
					"args",
					provider === "blender"
						? "Cannot read Blender. Open Blender and connect the MCP add-on. The last preview is unchanged."
						: provider === "cloudflare"
							? "Cannot read Cloudflare Workers. Check the account and Workers and Analytics read permissions."
							: "Cannot list this session’s terminals. Check terminal tools and machine access.",
				);
			}
			const revision = (prior?.revision ?? 0) + 1;
			await api.commit(async (tx) => {
				const doc = await tx.doc(Sources, String(key), { snapshot, revision });
				if (prior) {
					if (doc.revision !== prior.revision) throw invalid("args", "Snapshot has changed; refresh again");
					doc.snapshot = snapshot;
					doc.revision = revision;
				}
			}, ctx);
			const receipt = {
				provider,
				key,
				revision,
				items:
					snapshot.kind === "cloudflare"
						? snapshot.workers.length
						: snapshot.kind === "blender"
							? snapshot.objects.length
							: snapshot.windows.length,
			};
			return { ...answered(receipt), details: receipt };
		},
	});
