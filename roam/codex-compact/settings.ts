import type { Context } from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY, inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import { defineEntry, type ConversationId, type Cursor, type EntryId, type EntryRecord, type HookApi } from "@earendil-works/pi-roam/v1/worker";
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

// Cache just settings and ids, never the source messages. Controls survive native compaction.
export function controls(boundary?: Boundary) {
  let cache: { conversation: ConversationId; last: EntryId; settings: Settings } | undefined;
  return async (conversation: ConversationId, api: Pick<HookApi, "entries">, ctx: Context) => {
    const through = await boundary?.(conversation, ctx) ?? 0;
    const old = cache?.conversation === conversation ? cache : undefined;
    let last: EntryId | undefined, cursor: Cursor | undefined;
    let base: Settings = { enabled: true };
    const changes: NonNullable<ReturnType<typeof action>>[] = [];
    pages: while (true) {
      const page = await api.entries({ order: "descending", ...(old ? { minEntryId: old.last } : {}) }, 32, cursor, ctx);
      for (const e of page.items) {
        if (e.conversationId !== conversation) break pages;
        last ??= e.id;
        if (e.id === old?.last) { base = old.settings; break pages; }
        if (e.kind === "pi.reset") { base.reset = e.id; break pages; }
        const update = action(e, through);
        if (update) changes.push(update);
      }
      cursor = page.next;
      if (!cursor) break;
    }
    const settings = changes.reverse().reduce((s, f) => f(s), base);
    if (last && (!cache || cache.conversation !== conversation || last >= cache.last)) {
      cache = { conversation, last, settings };
    }
    return settings;
  };
}
