import { INPUT_ENTRY, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { type ConversationId, type EntryRecord, LiveDoc, type Tx } from "@earendil-works/pi-roam/v1/worker";

// run.inputs holds submission IDs, not entry IDs. Resolve every placed submission
// on Durable's transaction line before trusting even the first one's identity.
export async function humanRun(tx: Tx, id: ConversationId) {
  const run = (await tx.doc(LiveDoc, id)).run;
  if (!run?.first || !run.inputs.length) return;
  let person;
  const entries: EntryRecord[] = [];
  for (const key of run.inputs) {
    const item = await tx.submission(key);
    if (item?.type !== "input" || item.status !== "placed" || item.conversationId !== id) return;
    const entry = await tx.entry(item.entry);
    if (entry?.kind !== INPUT_ENTRY || entry.conversationId !== id) return;
    const author = inputAuthor(entry);
    if (author?.kind !== "person" || (person && author.person !== person.person)) return;
    person = { person: author.person, name: author.name };
    entries.push(entry);
  }
  if (!person || entries[0].id !== run.first) return;
  return { first: run.first, task: run.taskId, rounds: run.turns, author: person, entries };
}
