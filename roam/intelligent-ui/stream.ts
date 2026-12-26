import type { ConversationView, LiveState } from "@earendil-works/pi-roam/v1/web";
import { compile, type Program } from "./language.ts";

export type PartialAnswer = { id: string; title: string; source: string };
export function streaming(view: unknown): PartialAnswer | undefined {
	const live = (view as ConversationView | null)?.docs?.["pi.live"] as LiveState | undefined;
	const generation = live?.generation;
	if (!generation?.message || generation.retry || (live?.runFailure && !live.run)) return;
	const part = generation.message.content.at(-1);
	if (part?.type !== "toolCall" || part.name !== "render_ui") return;
	const a = part.arguments;
	if (!a) return;
	const source = typeof a.source === "string" ? a.source : typeof a.append === "string" ? a.append : "";
	if (source.length > 24000) return;
	return { id: part.id, title: typeof a.title === "string" ? a.title.slice(0, 150) : "", source };
}
// Keep everything complete. The final string can be incomplete at any UTF-16 boundary.
// Never manufacture a value for an unfinished expression.
export function preview(source: string): Program | undefined {
	if (source.length > 24000) return;
	const last = source.lastIndexOf("\n");
	const line = source.slice(last + 1).trim();
	const before = source.slice(0, last + 1);
	if (line.endsWith(")")) {
		try {
			return compile(source);
		} catch {
			/* possibly an unfinished nested call */
		}
	}
	const partial = /^(Heading|Text)\(\s*"((?:[^"\\]|\\.)*)"?\s*$/.exec(line);
	if (partial) {
		try {
			return compile(`${before}${partial[1]}("${partial[2]}")`);
		} catch {
			/* not yet a full escape */
		}
	}
	if (before.trim()) {
		try {
			return compile(before);
		} catch {
			return;
		}
	}
	return;
}
