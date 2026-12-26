import { durablePoints, projection, type Checkpoints } from "../shared/projection.ts";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import type { Sink } from "../shared/metrics.ts";
import type { Context } from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY, inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { defineEntry, type ConversationId, type EntryId, type EntryRecord, type HookApi } from "@earendil-works/pi-roam/v1/worker";
import type { Boundary } from "../shared/legacy.ts";
import { compact } from "./plugin.ts";

export type Settings = {
  enabled: boolean; cap?: number; reset?: EntryId; head?: EntryId; kept?: EntryId;
};

type Change = { action: "on" | "off" | "reset" } | { action: "threshold"; tokens: number | "auto" };
export const CompactEntry = defineEntry<Change>(compact.id("action"));

function action(e: EntryRecord, through: number): ((s: Settings) => Settings) | undefined {
  const id = e.id;
  if (e.kind === "pi.compaction") return s => ({ ...s, head: id, kept: e.head });
  const control = CompactEntry.is(e) ? e.data : e.id <= through ? legacy(e) : undefined;
  if (!control) return;
  if (control.action === "threshold") return s => ({ ...s, cap: control.tokens === "auto" ? undefined : control.tokens });
  return s => ({ ...s, reset: id, enabled: control.action === "reset" ? s.enabled : control.action === "on" });
}

// Only migrate persistent choices; never requeue a maintenance request.
export function legacy(e: EntryRecord): Change | undefined {
  if (e.kind !== INPUT_ENTRY || inputAuthor(e)?.kind !== "person") return;
  const m = e.model?.[0];
  if (m?.role !== "user" || typeof m.content === "string") return;
  const text = saidParts(m.content, e).flatMap(p => p.type === "text" ? [p.text] : []).join("").trim();
  const cmd = /^\/codex-compact\s+([\s\S]*)$/.exec(text)?.[1]?.trim();
  if (cmd === "off" || cmd === "on" || cmd === "reset") return { action: cmd };
  if (cmd === "threshold auto") return { action: "threshold", tokens: "auto" };
  const n = Number(/^threshold\s+(\d+)$/.exec(cmd ?? "")?.[1]);
  if (Number.isSafeInteger(n) && n >= 1024) return { action: "threshold", tokens: n };
}

export function compactPoints(open:()=>OpenHarness|undefined) {
  return durablePoints<Settings>(compact.id("policy-v1"),open,
    ({enabled,cap,reset,head,kept})=>({enabled,cap,reset,head,kept}),
    async raw=>{
      const s=raw as Settings;
      if (!s || typeof s.enabled!=="boolean" ||
          [s.cap,s.reset,s.head,s.kept].some(n=>n!==undefined && (!Number.isSafeInteger(n)||n<0))) return;
      return s;
    });
}

// Never persist transient maintenance requests, provider credentials or payloads.
export function controls(boundary?: Boundary, points?:Checkpoints<Settings>, sink?:Sink) {
  type Update={reset?:EntryId; apply?:(s:Settings)=>Settings};
  const read=projection<Settings,Update>({
    initial:()=>({enabled:true}),points,sink,operation:"compact.history",
    decode:(row,through)=>{
      if (row.kind==="pi.reset") return {reset:row.id};
      const apply=action(row,through);
      return apply ? {apply} : undefined;
    },
    stop:e=>e.reset!==undefined, important:()=>true,
    reduce:(s,e)=>e.apply ? e.apply(s) : {enabled:true,reset:e.reset},
  });
  return async (id:ConversationId,api:Pick<HookApi,"entries">,ctx:Context) =>
    read(id,api,await boundary?.(id,ctx)??0,ctx);
}
