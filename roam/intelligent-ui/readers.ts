import { checkValue, type JsonValue } from "@earendil-works/pi-roam/v1";
import { CloudData, SceneData, TerminalData } from "./connected.ts";
// Never interpolate model or page input into a Cloudflare call.
export const analytics =
	'async()=>{const since=new Date(Date.now()-86400000).toISOString(),until=new Date().toISOString();const response=await cloudflare.request({method:"POST",path:"/graphql",body:{query:"query($account:String!,$since:Time!,$until:Time!){ viewer{accounts(filter:{accountTag:$account}){workersInvocationsAdaptive(limit:100,filter:{datetime_geq:$since,datetime_lt:$until}){dimensions{scriptName} sum{requests errors subrequests} quantiles{cpuTimeP50 cpuTimeP99}}}}}",variables:{account:accountId,since,until}}});const rows=response.data?.viewer?.accounts?.[0]?.workersInvocationsAdaptive;\nif(response.errors?.length||!Array.isArray(rows))throw new Error("Analytics not available");\nconst scripts=(await cloudflare.request({method:"GET",path:"/accounts/"+accountId+"/workers/scripts"})).result;\nreturn {since,until,limit:rows.length>=100||scripts.length>100,workers:scripts.slice(0,100).map(s=>{const r=rows.find(x=>x.dimensions.scriptName===s.id);return {name:s.id,modified:s.modified_on,requests:r?.sum.requests??null,errors:r?.sum.errors??null,subrequests:r?.sum.subrequests??null,cpu:r?.quantiles.cpuTimeP99??null}})}}';
function record(x: unknown): x is Record<string, unknown> {
	return !!x && typeof x === "object" && !Array.isArray(x);
}
function content(result: unknown) {
	if (!record(result) || result.isError || !Array.isArray(result.content)) throw new Error("Missing MCP content");
	return result.content.filter(record);
}
function text(result: unknown) {
	const x = content(result).find((p) => p.type === "text")?.text;
	if (typeof x !== "string" || !x.trim()) throw new Error("Missing MCP text");
	return x;
}
export function cloud(result: JsonValue): CloudData {
	const data: unknown = JSON.parse(text(result));
	if (
		!record(data) ||
		typeof data.until !== "string" ||
		typeof data.since !== "string" ||
		!Number.isFinite(Date.parse(data.until)) ||
		!Number.isFinite(Date.parse(data.since))
	)
		throw new Error("Invalid time range");
	const snapshot = { kind: "cloudflare", at: data.until, since: data.since, limit: data.limit, workers: data.workers };
	if (checkValue(CloudData, snapshot) !== undefined) throw new Error("Invalid Workers metrics");
	return snapshot as CloudData;
}
export function sceneInfo(result: JsonValue) {
	const lines = text(result)
		.split("\n")
		.map((x) => x.trim())
		.filter(Boolean);
	if (!lines[0]?.startsWith("Scene ")) throw new Error("Blender not connected");
	return {
		scene: lines[0].slice(0, 400),
		objects: lines
			.slice(1)
			.filter((x) => x.includes(" | ") && !x.startsWith("Showing "))
			.slice(0, 50)
			.map((x) => x.slice(0, 500)),
	};
}
export function blender(info: ReturnType<typeof sceneInfo>, image: JsonValue): SceneData {
	const png = content(image).find((x) => x.type === "image" && x.mimeType === "image/png")?.data;
	if (typeof png !== "string" || png.length > 900000 || !/^iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(png))
		throw new Error("Expected a bounded PNG");
	const header = Buffer.from(png.slice(0, 36), "base64");
	if (
		header.length < 24 ||
		header.toString("ascii", 12, 16) !== "IHDR" ||
		header.readUInt32BE(16) > 640 ||
		header.readUInt32BE(20) > 640
	)
		throw new Error("Bad preview dimensions");
	const snapshot = { kind: "blender", at: new Date().toISOString(), ...info, png };
	if (checkValue(SceneData, snapshot) !== undefined) throw new Error("Invalid scene");
	return snapshot as SceneData;
}
export function terminals(result: JsonValue, mayWork: (machine: string) => boolean): TerminalData {
	if (!record(result) || !Array.isArray(result.windows)) throw new Error("Terminal list unavailable");
	const windows = (result.windows as unknown[])
		.filter(record)
		.filter((x) => record(x.location) && typeof x.location.machine === "string" && mayWork(x.location.machine))
		.slice(0, 64)
		.map((x) => ({
			terminal: x.terminal,
			window: x.window,
			running: x.running,
			name: typeof x.name === "string" ? x.name.slice(0, 64) : "",
			exit: x.exitCode ?? null,
		}));
	const snapshot = { kind: "terminal", at: new Date().toISOString(), windows };
	if (checkValue(TerminalData, snapshot) !== undefined) throw new Error("Invalid terminals");
	return snapshot as TerminalData;
}
