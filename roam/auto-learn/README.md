# Auto-Learn

One personal knowledge graph across Pi Roam sessions. No project, workspace or folder setup. Install the **whole harness-plugins checkout** as a Pi Roam plugin source and apply the changes. Learning is **off by default for each person**. It does not import, modify or synchronise the Pi TUI extension's project library. The Roam adapter reuses its local content screen and explicit-claim comparison, not its classifiers, embeddings, learned question signatures or skill writer.

## Start in chat

Ask the main agent in an ordinary conversation. For example:

- “Enable Auto-Learn and remember that Orion builds with Bun.” Confirm in the Elanor panel under the composer.
- “Which drafts do I have? Show me the exact wording.” Then “Approve the Orion builds with Bun note.”
- “Which memories about Orion are connected, and why?” “Show the graph before the last change.”
- “Correct the build note to say Orion builds with Node.” The agent can reapprove a corrected note itself.
- “Forget the build note.” “Pause Auto-Learn.”

Dutch works too: “Schakel Auto-Learn in”, “Welke notities staan nog open?” and “Vergeet de notitie over Orion”. No app visit is required. The model decides whether to call the tool for natural language, and can miss a correction. For predictable automatic capture, start a short, single-line message with **Remember:**, **Onthoud:**, **Correction:** or **Correctie:**. Each accepted note starts as a **draft**. A draft cannot be used for automatic recall.

The direct main-agent tool is `auto_learn`. Its target is taken from the human who started the current request, not a supplied username. It does not accept a session or account selector. It refuses non-human starts and runs with multiple inputs.

| Action | Arguments and effect |
| --- | --- |
| `status`, `pause` | Read status and counts, or stop automatic capture and recall. Does not erase notes. |
| `enable` | Ask to turn on learning for this person across all sessions until paused. |
| `add` | `text`: when enabled the agent may propose an unverified draft, including a durable preference expressed in ordinary language. |
| `list`, `search`, `graph` | Optional `status` (pending/approved) and `query` (required for search). Graph pages can include edges to another matching page. |
| `inspect`, `history` | Note by `id` with incident edges, or retained events oldest first. |
| `edit`, `approve`, `forget` | Note `id` and current `revision` from a live read. Editing takes `text`. Stale writes fail. |

Pages use zero-based `offset` and `limit` (default 10, maximum 20). Pass a zero-based `event` from history to list, search, graph or inspect for an earlier view. The optional app and the agent share one versioned store.

**One opt-in, not one approval per task:** Only activation or resuming after pause requires the initiating person's confirmation. While enabled the main agent can autonomously read the full library, create proposals, approve, change and forget notes on later requests without asking again. "Approved" means eligible for recall, not necessarily reviewed by a human. Pause stops automatic processing and all agent access to note contents; status still returns counts. The person can still manage notes privately in the app.

## Dreaming (optional, extra model usage)

Ask **“Schakel Dreaming in”** / **“Enable Dreaming”** (`dream_on`) after enabling Auto-Learn, or enable it in the Elanor app. This is a separate one-time opt-in per person because it can consume quota or cost money. Upgrading an existing library does **not** turn it on. The catalog's Async Workloads plugin is required.

- “Hoe staat het met Dreaming?” (`status`) reports the queue, next due time, runs, last result, quotas reserved over 24 hours and open conflicts, without note text. A reservation is an upper bound, not an invoice. Live reads such as `inspect` include evidence counts and origin in `dreaming.notes` for the notes returned. The app shows these in the inspector.
- “Verwerk de wachtrij nu” (`dream_now`) moves existing deadlines to now; it does not wait for results, bypass limits, reread old chats or enable learning. The agent's own conversation must finish before it can be reviewed.
- “Stop Dreaming” (`dream_off`) leaves ordinary learning active. Pausing Auto-Learn also disables Dreaming; re-enable each separately. Turning Dreaming off, pausing, editing or forgetting discards the person's outstanding review windows and invalidates in-flight results. Removing the person retires the review store. Already submitted requests cannot be recalled.

### How a review works

1. **Collect references, not transcripts.** An observe-only end hook registers new, successfully answered main-conversation turns from one authenticated human. It skips mentions, questions, explicit memory commands and other ineligible content. Up to eight session windows per person, each with the latest twelve eligible inputs; old windows are evicted. The server persists entry IDs, time, session, conversation, sender, model choice, bounded receipts and outcome metadata, not copies of the input messages. Turns older than 24 hours are dropped at dispatch.
2. **Wait for quiet.** The server wakes after five quiet minutes, even with no browser open. It restores queued deadlines on restart. The worker rechecks that the session is idle and that the original author, timestamps, access, conversation and model still match. A busy session is deferred. Unavailable sessions or lost access can skip a batch. There is no replay of a claimed batch after interruption.
3. **Run one private callback in Jobs.** The session sees a generic Dreaming job, timing and status. No chat wake, arguments, excerpts, model answer, errors or private results go to job output. Use `async_workload` list/show/cancel with its ID to manage a live job. Cancelling one job does not turn off future reviews.
4. **Screen and select.** Up to three screened statements per turn, each at most 240 UTF-16 units. No assistant answers, tool calls, attachments, other sessions' excerpts or existing library are sent in the review prompt. Local filters are imperfect: never include secrets. At most one extra model request per batch, one reservation per 30 minutes and six per rolling 24 hours **per person across sessions**, with no automatic retries or provider substitution. The same session model, with no tools or chat continuation, can select only numbered evidence rows; it cannot invent text or direct edits. If the quota is exhausted, a live model is unavailable after restart, or the response is invalid, local rules can still extract direct Dutch/English preferences, decisions and stated fixes.
5. **Consolidate locally.** Merge duplicates and matching preference formulations against personal notes from any session. Add at most four drafts per batch. Only a new Dreaming draft with matching direct evidence from two distinct messages and no detected conflict can be automatically promoted by the background process. Other patterns and possible contradictions stay pending for agent or personal review. Conflict detection is conservative, lexical and imperfect. Existing notes are not silently replaced or erased. Ordinary agent management remains available.

Design references: [Letta memory & dreaming](https://docs.letta.com/configuration/memory), [Anthropic's components of agent memory](https://www.anthropic.com/research/components-of-agent-memory), and [Claude dreaming workflows](https://platform.claude.com/cookbook/managed-agents-cma-dreaming-with-a-dynamic-workflow). This implementation uses neither vendor's managed memory service.

## Explore the graph

Open **Auto-Learn** from Home or Switch app. Search or filter by status. Click a node to inspect its text, origin, dates, recall count, linked notes, shared terms and strength. Drag to pan, pinch or scroll to zoom, or switch to **3D** and drag to rotate. With keyboard focus in the graph, use arrows to browse, Enter or Space to select, +/− to zoom, 0 to reset.

- Each node is a real note. Open circles are drafts. Larger nodes have more links or more recalls. A pulse shows recent activity. Old, unused notes fade slightly; they do not expire.
- Links require shared topic words between approved notes. Strength counts distinct shared terms (up to five) and joint recalls in the retained events (up to five). At most four links per note; stronger and more specific links have priority. Layout and depth help separate clusters, not confidence or neural activity.
- The timeline reconstructs earlier views from up to 200 retained events. Editing resets the note's age, approval, hits and history. Forgetting removes the note and its links. Earlier views never restore deleted or replaced text; historical counts may therefore be incomplete. A live update returns the view to the present.

## Data and limits

Up to 200 notes per person, 240 UTF-16 units each. Local deterministic checks reject many secrets, suspicious instructions, URLs and duplicates. Approval rejects simple conflicting assignments, not arbitrary conflicting prose. **Never send secrets.** The app's local library lives in Pi Roam's server data, not in browser storage or a separate account. A bounded record of the last 128 input identifiers and matched note IDs avoids counting retries twice. The library stores no full chat transcript, tool output or raw questions. Removing the person retires the library.

Automatic processing uses the main conversation's single human input, not a plugin send, another agent, subagent, mention expansion or tool result. It skips mentions, long inputs (over 2,048 UTF-16 units) and unavailable memory. Matching is local and lexical: two shared topic terms, or a specific unique term of four or more characters in a short query. Up to three approved notes are included as untrusted data in a model request. A tie across the cutoff suppresses recall. Recall itself makes no extra model request. The optional Dreaming pass is separate. Matches can be wrong and a recorded recall does not prove that the answer used it.

**Cross-session disclosure:** Approved notes may reach the active model in any project or shared session you use. Other readers may see them in replies. Tool arguments and results are part of the chat, including drafts read through the tool. Use the personal app for private review. Pausing, editing or forgetting cannot retract prior messages, provider requests, backups or other copies. The graph is not model training and grants no permission to carry out instructions contained in notes.
