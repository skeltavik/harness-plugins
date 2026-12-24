import type { Context } from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY, inputAuthor, saidParts } from "@earendil-works/pi-roam/v1/harness";
import type { ConversationId, Cursor, EntryId, EntryRecord, HookApi } from "@earendil-works/pi-roam/v1/worker";

export type Settings = {
  enabled: boolean; cap?: number; reset?: EntryId; head?: EntryId; kept?: EntryId;
  command?: { id: EntryId; value: string }; person?: EntryId;
};
export const help = "/codex-compact status | on | off | threshold <auto|tokens, min 1024> | v2 | reset";

export function change(s: Settings, id: EntryId, value: string): Settings {
  const cmd = value.trim() || "status";
  const command = { id, value: cmd };
  if (cmd === "off" || cmd === "on" || cmd === "reset") {
    return { ...s, enabled: cmd === "reset" ? s.enabled : cmd === "on", command, reset: id };
  }
  if (cmd === "status" || cmd === "v2") return { ...s, command };
  if (cmd === "threshold auto") return { ...s, command, cap: undefined };
  const n = Number(/^threshold\s+(\d+)$/.exec(cmd)?.[1]);
  if (Number.isSafeInteger(n) && n >= 1024) return { ...s, command, cap: n };
  return { ...s, command: { id, value: "invalid" } };
}

function action(e: EntryRecord): ((s: Settings) => Settings) | undefined {
  const id = e.id;
  if (e.kind === "pi.compaction") return s => ({ ...s, head: id, kept: e.head });
  if (e.kind !== INPUT_ENTRY || inputAuthor(e)?.kind !== "person") return;
  const m = e.model?.[0];
  if (m?.role !== "user" || typeof m.content === "string") return;
  const text = saidParts(m.content, e).flatMap(p => p.type === "text" ? [p.text] : []).join("").trim();
  const match = /^\/codex-compact(?:\s+([\s\S]*))?$/.exec(text);
  if (!match) return s => ({ ...s, command: undefined, person: id });
  const cmd = match[1] ?? "";
  return s => change(s, id, cmd);
}

// Cache just settings and ids, never the source messages. Controls survive native compaction.
export function controls() {
  let cache: { conversation: ConversationId; last: EntryId; settings: Settings } | undefined;
  return async (api: HookApi, ctx: Context) => {
    const conversation = api.conversationId;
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
        const update = action(e);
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
