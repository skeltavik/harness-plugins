import type { Context } from "@earendil-works/pi-roam/v1";
import { type ConversationId, defineDoc, LiveDoc } from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";

// Freeze the old parser's input range once, even across a worker restart. Never
// let newly typed slash text gain control semantics by becoming history later.
export function legacyBoundary(kind: string, open: () => OpenHarness | undefined) {
  const marker = defineDoc<{ through: number }>({
    kind, version: 1, scope: "conversation", history: "latest", fork: "initial",
    initial: () => ({ through: -1 }), checkpointWhen: () => true,
  });
  let cached: { id: ConversationId; through: number } | undefined;
  return async (id: ConversationId, ctx: Context) => {
    if (cached?.id === id) return cached.through;
    const store = open()?.durable;
    if (!store) throw new Error("Session is not ready");
    const through = await store.commit(async tx => {
      const row = await tx.doc(marker, id);
      if (row.through >= 0) return row.through;
      const first = (await tx.doc(LiveDoc, id)).run?.first;
      const last = await tx.latestEntryId(id);
      // An existing run with an answer already recorded predates this plugin's
      // first request hook. Preserve its armed goal on a live rollout.
      const prior = first && (await tx.scanEntries({ conversationId: id, minEntryId: first,
        order: "descending" }, 32)).items.some(e => e.kind === "pi.assistant");
      return row.through = first && !prior ? first - 1 : last ?? 0;
    }, ctx);
    cached = { id, through };
    return through;
  };
}

export type Boundary = ReturnType<typeof legacyBoundary>;
