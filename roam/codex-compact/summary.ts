import { type Context, invalid } from "@earendil-works/pi-roam/v1";
import {
  CompactionEntry, type CompactionResult, CompactionTask, type Conversation, defineDocFamily,
  type EntryId, type EntryRecord, type HookApi, type TaskId,
} from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness } from "@earendil-works/pi-roam/v1/worker/harness";
import { fingerprint } from "../../pi/codex-compact/src/protocol.ts";
import { compact } from "./plugin.ts";
import { wrappedSummary } from "./remote.ts";

type Store = OpenHarness["durable"];
type Receipt = { tasks: number[] };
const Handoffs = defineDocFamily<Receipt, Receipt>({
  kind: compact.id("handoffs"), scope: "session", family: true, version: 1,
  initial: value => value, checkpointWhen: () => true,
});

// beforeCompact runs before Roam assigns a summary ID. Index candidate tasks
// by the exact handoff, without storing the text or the provider checkpoint.
export async function remember(store: Store, api: HookApi, kept: EntryId, summary: string, ctx: Context) {
  const key = fingerprint([api.conversationId, kept, wrappedSummary(summary)]).hash;
  await store.commit(async tx => {
    const row = await tx.doc(Handoffs, key, { tasks: [] });
    if (!row.tasks.includes(api.taskId)) row.tasks.push(api.taskId);
  }, ctx);
}

async function verified(store: Store, entry: EntryRecord, ctx: Context) {
  const message = entry.model?.[0];
  if (!entry.head || message?.role !== "user" || typeof message.content === "string" ||
      message.content.length !== 1 || message.content[0]?.type !== "text") return false;
  const key = fingerprint([entry.conversationId, entry.head, message.content[0].text]).hash;
  const receipt = await store.snapshot(Handoffs, key, ctx);
  for (const id of receipt?.tasks ?? []) {
    const task = await store.getTask(id as TaskId<CompactionResult>, ctx);
    if (task?.conversationId !== entry.conversationId || task.kind !== CompactionTask.definition.name ||
        task.state.status !== "terminal" || task.state.outcome.status !== "completed") continue;
    const { entryId, submissionId } = task.state.outcome.result;
    if (entryId === entry.id) return true;
    // Background compaction may queue a write that is later discarded as stale.
    if (submissionId === undefined) continue;
    const write = await (await store.submission(submissionId, ctx))?.status(ctx);
    if (write?.conversationId === entry.conversationId && write.type === "write" &&
        write.status === "done" && write.entry === entry.id) return true;
  }
  return false;
}

export async function summaryStatus(store: Store, source: Conversation, id: EntryId, ctx: Context) {
  const [entry] = (await source.entries({ minEntryId: id, maxEntryId: id }, 1, undefined, ctx)).items;
  if (!CompactionEntry.is(entry) || entry.id !== id || entry.conversationId !== source.id)
    throw invalid("args", "No such summary in the main conversation.");
  const summaryReason = entry.data.reason;
  const confirmed = summaryReason !== "manual" && await verified(store, entry, ctx);
  return { summaryId: id, summaryReason, summarySource: confirmed ? "codex-v2" : "unverified" } as const;
}
