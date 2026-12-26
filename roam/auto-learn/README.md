# Auto-Learn

One personal knowledge graph across Pi Roam sessions. No project, workspace or folder setup. Install the **whole harness-plugins checkout** as a Pi Roam plugin source and apply the changes. Learning is **off by default for each person**. It does not import, modify or synchronise the Pi TUI extension's project library. The Roam adapter reuses its local content screen and explicit-claim comparison, not its classifiers, embeddings, learned question signatures or skill writer.

## Start in chat

Ask the main agent in an ordinary conversation. For example:

- “Enable Auto-Learn and remember that Orion builds with Bun.” Confirm in the Elanor panel under the composer.
- “Which drafts do I have? Show me the exact wording.” Then “Approve the Orion builds with Bun note.”
- “Which memories about Orion are connected, and why?” “Show the graph before the last change.”
- “Correct the build note to say Orion builds with Node.” Edits require approval again.
- “Forget the build note.” “Pause Auto-Learn.”

Dutch works too: “Schakel Auto-Learn in”, “Welke notities wachten op mijn goedkeuring?” and “Vergeet de notitie over Orion”. No app visit is required. The model decides whether to call the tool for natural language, and can miss a correction. For predictable automatic capture, start a short, single-line message with **Remember:**, **Onthoud:**, **Correction:** or **Correctie:**. Each accepted note starts as a **draft**. A draft cannot be used for automatic recall.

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

**Permission:** Enabling requires the requesting person's confirmation. Reading note contents through the tool and managing existing notes require an in-chat grant for this request, not every step. Enabling also grants that access for this request. A management grant does not let the agent turn learning on. Cancelling is not consent. Status, pause and proposing a draft while enabled do not require a separate grant. Ask for the exact text before approving; the management permission covers **all** review operations for the rest of the request, not just one note.

## Explore the graph

Open **Auto-Learn** from Home or Switch app. Search or filter by status. Click a node to inspect its text, origin, dates, recall count, linked notes, shared terms and strength. Drag to pan, pinch or scroll to zoom, or switch to **3D** and drag to rotate. With keyboard focus in the graph, use arrows to browse, Enter or Space to select, +/− to zoom, 0 to reset.

- Each node is a real note. Open circles are drafts. Larger nodes have more links or more recalls. A pulse shows recent activity. Old, unused notes fade slightly; they do not expire.
- Links require shared topic words between approved notes. Strength counts distinct shared terms (up to five) and joint recalls in the retained events (up to five). At most four links per note; stronger and more specific links have priority. Layout and depth help separate clusters, not confidence or neural activity.
- The timeline reconstructs earlier views from up to 200 retained events. Editing resets the note's age, approval, hits and history. Forgetting removes the note and its links. Earlier views never restore deleted or replaced text; historical counts may therefore be incomplete. A live update returns the view to the present.

## Data and limits

Up to 200 notes per person, 240 UTF-16 units each. Local deterministic checks reject many secrets, suspicious instructions, URLs and duplicates. Approval rejects simple conflicting assignments, not arbitrary conflicting prose. **Never send secrets.** The app's local library lives in Pi Roam's server data, not in browser storage or a separate account. A bounded record of the last 128 input identifiers and matched note IDs avoids counting retries twice. The library stores no full chat transcript, tool output or raw questions. Removing the person retires the library.

Automatic processing uses the main conversation's single human input, not a plugin send, another agent, subagent, mention expansion or tool result. It skips mentions, long inputs (over 2,048 UTF-16 units) and unavailable memory. Matching is local and lexical: two shared topic terms, or a specific unique term of four or more characters in a short query. Up to three approved notes are included as untrusted data in a model request. A tie across the cutoff suppresses recall. No extra inference service is called. Matches can be wrong and a recorded recall does not prove that the answer used it.

**Cross-session disclosure:** Approved notes may reach the active model in any project or shared session you use. Other readers may see them in replies. Tool arguments and results are part of the chat, including drafts read through the tool. Use the personal app for private review. Pausing, editing or forgetting cannot retract prior messages, provider requests, backups or other copies. The graph is not model training and grants no permission to carry out instructions contained in notes.
