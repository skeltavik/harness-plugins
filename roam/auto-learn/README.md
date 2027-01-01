# Auto-Learn

> Retired Roam plugin. The production catalog now loads [Lore](../lore/README.md). This directory remains for compatibility tests and the read-only migration path. The following instructions describe pre-Lore releases.

One personal knowledge graph across Pi Roam sessions. No project, workspace or folder setup. Install the **whole harness-plugins checkout** as a Pi Roam plugin source and apply the changes. Learning is **off by default for each person**. It does not import, modify or synchronise the Pi TUI extension's project library. The Roam adapter reuses local screening and claim comparison, plus a small standalone NL/EN vocabulary and classifier in the same source tree. No TUI database, project settings or trained signatures are read.

## Chat citations

As an answer streams, complete memory markers such as `[m6] [m117]` become numbered superscripts. You can interact with them before the answer finishes. Hover or focus to preview a fact and dismiss with Escape. Click or tap the superscript itself, or press Enter or Space on it, to open the answer’s distinct facts in the sidebar with that note highlighted. In views without a side area, activation shows the preview instead. Numbers restart per answer. Code and links stay literal. Copy and Quote keep the source Markdown.

These are **current matches in your own library**, not an authenticated record of what a model saw. IDs are local to each person: in a shared chat the same ID may mean something else to another reader. The card and sidebar use the viewer's personal library while open; they never send note bodies to the session, route, clipboard or model. They do not change what an agent's own text and tool results already disclose. Missing, paused, pending, archived and forgotten notes have no preview text.

Pi Roam has no inline Markdown extension point. In session views with a composer, Auto-Learn watches the matching transcript for changes to the growing answer, reverting its temporary markup on unmount. The `AnswerFoot` replacement takes over when the footer appears and retains the built-in actions. Views without a composer still get citations on completion. If the host's transcript markup changes, citations can remain plain text. Up to 32 distinct notes and 96 markers per answer are enhanced.

## What reaches a model request (0.9)

Before each eligible main-chat generation, including tool rounds, the existing recall hook resolves approved notes against the current personal library. No extra inference call or separate conversation archive. Notes are data, not instructions or permission. Matching does not guarantee that the model will act on a preference.

- **Always included (opt-in):** open an approved memory in **My brain**, select **Always include in chat…** and confirm. One non-sensitive preference can take the first slot even on unrelated topics. Replacing it requires confirmation; **Unpin** removes this priority. Only the personal app can pin, never a tool or a model. Nothing is pinned by default. Pause suspends it; editing, forgetting or archiving the note clears it. An explicit capture, blocked input, policy rejection, outdated verdict in this session or oversized quote can prevent inclusion.
- **Contextual preferences, project decisions and corrections:** matching human correction markers, explicit NL/EN decisions and preference wording get a ranking boost. For Pi Roam or Auto-Learn interface work, a scoped UI convention may match even without naming its design system. A short NL/EN design follow-up such as “maak die demo” can reuse one matching convention from the last eligible input in this session for up to 15 minutes. A newer hit on that note elsewhere disables this shortcut. No previous chat text is read. These local heuristics do not change a note’s approval or content.
- **General knowledge** still needs topical evidence. Ties across the cutoff omit the ambiguous group, not higher-scoring matches. Explicit personal recall exposes ranking signals in the result tags. Reference searches do not use personal priorities.
- Up to three notes per request, including an optional Thought. The pinned preference and ordinary facts share a 240 estimated-token budget across inputs; a pin by itself never increments topical hits or strengthens edges.

## English memory storage

Ask **“Store my Auto-Learn notes in English”** (`english_on`, no options) and confirm once in the composer. Requires Auto-Learn on and a prepared Pi server. On macOS 26 or newer, install Swift and the Dutch and English translation languages. Other installed source languages can also work on macOS. For Linux see below. No runtime download, cloud translation, extra provider calls or account keys. `status` reports `english` per person. `english_off` with confirmation stops translating future notes; it cannot reverse a migration.

- This is a storage setting, not a display filter. Active **and archived** notes are converted together, retaining IDs, approval/draft status, timestamps, receipts, graph history, references and the privacy cutoff. Lexical connections are recalculated. A failed, unsafe, ambiguous, duplicate or conflicting migration writes nothing. Source documents, user-chosen aliases/view names, conversation history and UI language are not rewritten.
- New notes and edits from the app, agent, explicit captures, Dreaming and both historical sweeps use the same local translation boundary. Classification precedes translation. Generated headings are English; legacy Dutch headings remain readable. Send English prose directly when possible. As with other machine translations, review names, technical terms and negations. A translation is not new evidence.
- The server sends screened strings via stdin to a fixed local program (Apple Translation on macOS, isolated Python on Linux). The output must pass the active policy again. Missing language support, a failed translation or text over 240 characters can prevent a save or skip an automatic finding; no source-language fallback. Very short, mixed or technical text can be misclassified. Automatic captures with explicit markers allow up to 15 seconds for local translation; ordinary recall keeps its existing deadline.
- Run the opt-in end-to-end translation tests on a prepared server via `PI_ROAM_LOCAL_TRANSLATION=1 PI_ROAM_BROWSER_TESTS=1 node --import @earendil-works/pi-roam/v1/testing/register --test --test-concurrency=1 test/auto-learn-{english,host}.test.ts test/auto-learn-browser.legacy.ts` in the Roam package. The Auto-Learn browser suite is an opt-in legacy fixture, not part of the production Roam browser gate (Lore is the registered replacement). Use only disposable test profiles.

### Optional Linux setup (Dutch to English)

Run once as the user running the Pi server, before confirming English storage. This example uses `uv`, Python 3.12 and the [Argos Dutch–English 1.8 package](https://github.com/argosopentech/argospm-index) (OPUS-MT, Jörg Tiedemann and Santhosh Thottingal, CC BY 4.0; see the included README). Downloads occur **only during setup**. Keep the environment and weights private to the server user. No Python packages or weights are bundled.

```bash
(
  set -eu
  umask 077
  base="$HOME/.local/share/auto-learn/english"
  mkdir -p "$base"
  cd "$base"
  uv venv --python 3.12 venv
  uv pip install --only-binary=:all: --python venv/bin/python ctranslate2==4.9.5 sentencepiece==0.2.3 lingua-language-detector==2.2.0
  curl -fsS --proto '=https' https://argos-net.com/v1/translate-nl_en-1_8.argosmodel -o nl_en.argosmodel
  echo 'f49ac90c5812e0cb86a2858f4cfa61accec8709612728e6f805f0771c9a91e0e  nl_en.argosmodel' | sha256sum -c -
  unzip -q nl_en.argosmodel '*/model/*' '*/sentencepiece.model' '*/README.md' '*/metadata.json'
  rm nl_en.argosmodel
)
```

Lingua checks each sentence. English is retained, Dutch runs through CTranslate2 on CPU, and uncertain or unsupported results skip the whole note. Detection is heuristic, especially for short phrases, mixed languages and names. The plugin does not fetch missing files. If the translator is removed while English storage is active, prose writes fail closed; restore it or explicitly disable English storage.

## The simple view

You can keep chatting normally. The app is optional. Open **⌘K → Switch app… → Auto-Learn** or choose the Auto-Learn tile on Home.

- **My brain / Mijn brein**: select a dot to read, correct, approve or forget a memory. If it’s empty, try the example in chat or add one yourself. The list is collapsible. Search and filters appear after six notes.
- **What Pi knows about me / Wat Pi over mij weet**: up to three recent approved notes per topic, with duplicates omitted. These are excerpts, not a new inference about you.
- **What Pi has learned / Wat Pi geleerd heeft**: recent notes, including clearly marked drafts and links to related memories. Select a note to open it.
- **Settings / Instellingen**: the gear at the top. Pause learning, control Dreaming and Thoughts or manage protection here. **More tools / Meer opties** opens the advanced graph, documents, history, analytics and other atlas tools.

On a phone, the second and third labels shorten to **About me / Over mij** and **Recent**.

## What, why and decisions

Open a recurring project, technology or possible preference in **My brain**. Related statements appear in **What you do and why**. Select one to review, correct, approve or forget it separately. `inspect` on a topic returns up to 20 related records with the source note ID, status and tags. These views are derived from the current notes, including clearly marked drafts. They do not grant permission, prove completion or imply that an older decision is still current. Deleting a topic removes its grouping, not independent notes about it. Delete the individual notes to forget their contents.

- A confirmed local `sweep` can enrich existing topics without sending them or your history to a provider. The optional AI sweep can also match new topics against its screened messages. Only first-person statements and narrow feature requests that name the topic are used for this extra pass. Requests are marked as earlier requests, never decisions or authority. A trailing question mark is removed from the labeled request. No inferred motives, paraphrasing or joining across messages.
- Dutch/English rules distinguish activity, goals, requests and explicit decisions. A reason requires causal or purpose wording in the same statement; a second sentence starting with “Omdat” or “Because” in that same message may be kept with it. For the extra pass, each worker can return up to 128 short screened context candidates. One example per kind and topic is selected, preferring reasons. Ordinary sweep limits and duplicate checks still apply. Short utterances, unusual wording, pronouns and references across turns may be missed.
- Ongoing Dreaming can retain these explicit statements locally even if no model call is available. Its original privacy controls and quota limits still apply. Recognition as context alone never triggers approval. A topic and its context are independent notes; only approved notes are automatically recalled.

## One-time historical sweep

Ask for a historical sweep (`auto_learn` action `sweep`, no other fields). With learning on, the requesting person confirms **each** run in the composer. This is separate from ongoing Dreaming. Pi enumerates the person's live session workspaces and checks read access to each and read/send access to the initiating session. A session worker may wake up. Archived sessions are not restored. Only the main conversation is checked. Fork-inherited entries, other authors, non-person messages, mentions, attachments and mixed or oversized inputs are excluded. No direct profile access or external model calls.

Local Dutch/English rules select explicit memories, stated preferences, recurring work, decisions and fixes. They are conservative, not semantic analysis of every conversation. Memory Defense rejects suspicious or redactable input rather than importing a partial version. Each worker returns at most 128 screened sentences in newest-message-first order. At most 100 unique new **pending** notes are kept per run, excluding equivalent active or archived notes. No automatic approvals. The result contains counts, not transcripts. As with other drafts, agents can read them; review privately in the app before sharing in chat.

The sweep can include pre-activation text. A destructive memory edit, pause or prior review reset conservatively limits history for the entire person to the latest safety boundary. Incomplete activation history can also limit coverage. A concurrent library revision change rejects the import. Inaccessible or timed-out sessions are skipped, not retried. No permanent scan queue or extra transcript is kept.

### Optional AI sweep

Ask explicitly for an AI comparison of historical chats (`deep_sweep` with no other fields). **Separate confirmation every time**; the panel identifies the current session’s model and provider. This is not a local-only operation. It combines your screened messages across eligible sessions and sends them to this one provider, which may process or log them. An already-submitted call cannot be recalled. No automatic follow-ups or retries. The local sweep and ongoing Dreaming remain separate.

- The same author, access, history cutoff and consent protections apply. Short questions can be evidence for a recurring topic, not a decision. Use only intact single-part text up to 240 characters. Reject sensitive, redacted, control-like or quoted input conservatively. These filters can miss private content; do not consent if that is a concern.
- Newest 128 eligible messages per chat, interleaved across chats and deduplicated. One extra tool-free inference, at most 240 distinct messages and 32,000 characters of source text plus prompt and JSON framing, 1,600 output tokens, no previous conversation, titles, IDs, notes, attachments or tool results. The attempt is claimed before remote work. May use quota or incur charges independently of Dreaming. No request when fewer than two messages qualify.
- The model proposes at most 12 groups. Each needs two to six separate supporting messages, a matching keyword in each and a verbatim topic phrase. A phrase and a fixed English category label can become a topic draft. The local context pass can add matching evidence within the same 12-draft budget. No free-form model prose or full transcript is retained by Auto-Learn. Labels are hypotheses, not facts or permissions. Equivalent or already-covered topics are skipped. Review in the app before approval. The caller gets aggregate counts only.

## Start in chat

Ask the main agent in an ordinary conversation. For example:

- “Enable Auto-Learn and remember that Orion builds with Bun.” Confirm in the Elanor panel under the composer.
- “Which drafts do I have? Show me the exact wording.” Then “Approve the Orion builds with Bun note.”
- “Which memories about Orion are connected, and why?” “Show the graph before the last change.”
- “Correct the build note to say Orion builds with Node.” The agent can reapprove a corrected note itself.
- “Forget the build note.” “Pause Auto-Learn.”

Dutch works too: “Schakel Auto-Learn in”, “Welke notities staan nog open?” and “Vergeet de notitie over Orion”. No app visit is required. The model decides whether to call the tool for natural language, and can miss a correction. For predictable automatic capture, start a short, single-line message with **Remember:**, **Onthoud:**, **Correction:** or **Correctie:**. Each accepted note starts as a **draft**. A draft cannot be used for automatic recall.

The direct main-agent tool is `auto_learn`. Its target is taken from the human who started the current request, not a supplied username. It does not accept a session or account selector. Messages can arrive together or while a tool is running. Durable's placed submission records resolve to committed entries. Every input in the active run must belong to the same authenticated person in the main conversation. A matching display name or a sender tag in text never suffices. Mixed-author, non-human and unresolved runs receive no new access. Earlier messages, replies or tool results cannot be retracted.

| Action | Arguments and effect |
| --- | --- |
| `status`, `pause` | Read status and counts, or stop automatic capture and recall. Does not erase notes. |
| `enable` | Ask to turn on learning for this person across all sessions until paused. |
| `defense`, `defense_set` | Inspect personal policy and recent decisions, or request a policy change with full `policy` and current `revision`. |
| `thoughts_on`, `thoughts_off`, `thoughts` | Enable or stop proactive recall, or list this session's reminder references and verdicts. |
| `verdict` | Give the suggested note `id` and one of `used`, `already_known`, `all_clear`, `outdated` in `verdict`. |
| `add` | `text`: when enabled the agent may propose an unverified draft, including a durable preference expressed in ordinary language. |
| `list`, `search`, `graph` | Optional `status` (pending/approved) and `query` (required for search). Graph pages can include edges to another matching page. |
| `inspect`, `history` | Note by `id` with incident edges, or retained events oldest first. |
| `edit`, `approve`, `forget` | Note `id` and current `revision` from a live read. Editing takes `text`. Stale writes fail. |

Pages use zero-based `offset` and `limit` (default 10, maximum 20). Pass a zero-based `event` from history to list, search, graph or inspect for an earlier view. The optional app and the agent share one versioned store.

**One opt-in, not one approval per task:** Activation and resuming after pause require the initiating person's confirmation. Enabling optional Thoughts or Dreaming and changing the defense policy via chat have their own confirmations. While enabled the main agent can autonomously read the full library, create proposals, approve, change and forget notes on later requests without asking again. "Approved" means eligible for recall, not necessarily reviewed by a human. Pause stops automatic processing and all agent access to note contents; status still returns counts. The person can still manage notes privately in the app.

## Personal atlas (0.4)

Ask “Waarom kozen we voor deze architectuur? Geef de bronnen en zeg wat je niet weet.” Or “Save a living page for Orion architecture decisions.” The main conversation's agent has these additional `auto_learn` actions. **Every atlas mutation needs a live revision**; stale changes fail. No person parameter or shared public endpoint.

| Actions | Inputs and meaning |
| --- | --- |
| `recall`, `reflect` | `query`, optional `budget` (32–1,800, default 600 estimated quotation tokens), optional `asOf` (Unix ms). Only current Reflect may add one named `bank`. |
| `observations`, `models`, `pages` | Inspect source-backed patterns, profile answers and living Markdown. Optional filter by `query` or `id` (including a source ID). |
| `model_save`, `page_save`, `view_remove` | Save a standing `query` with `title`, or remove a saved view by `id`. There are up to 40 saved views. |
| `timeline` | Approved validity intervals, optional `asOf` or `id`. Not the short activity replay. Historical reads confer no write revision. |
| `retire`, `restore`, `purge` | Archive an approved note by `id`, reactivate a safe nonconflicting archive, or erase an archived note permanently. |
| `supersede` | Atomically retire approved `id` and approve existing pending `target`. The two periods meet at the approval time. |
| `entities`, `relations` | Inspect names, aliases, directed triples, note links and evidence IDs. |
| `alias`, `unalias` | Bind `text` as alias for `title` in approved source note `id`. Remove with `id` and `text`. |
| `link`, `unlink` | Directed edge from approved note `id` to approved `target`, with `relation`. |
| `banks`, `documents`, `knowledge` | List collections, inspect document metadata or retrieve line citations by `query` or document `id`. Optional exact `bank`. |
| `document_add`, `document_remove` | On request, import `bank`, `title`, `passage` or delete by document `id`. Use the app to avoid putting content in chat. |
| `analytics` | Personal counts, estimated recall volume, recent verdict counts, and reported Dreaming usage. |

### Retrieval, decisions and inference

- The server builds a disposable inverted index over allowed approvals, cached for up to eight people by person, revision and UTC day. Historical queries bypass this cache. BM25 and cosine over sparse concept vectors, graph proximity and time are fused by weighted reciprocal ranks, then reranked by concept coverage. Literal unknown words retain their identity. A hand-curated Dutch/English lexicon is **not** a general multilingual neural encoder. Unseen paraphrases may miss. Relative dates include today/yesterday and last week/month in English or Dutch (UTC).
- Recall returns ranked evidence. Reflect checks a second neighborhood of explicit connections and small shared entities, marks possible conflicts, and instructs the **current main agent** to cite IDs, report gaps and distinguish document claims from personal facts. The app shows the evidence, not an independently generated answer. When a bank is specified, 35% of the budget is reserved for its passages. Budgeting counts quoted bodies (UTF-8 bytes / 3 rounded up, plus six per quote), not exact provider tokens, metadata or the final answer.
- Local decision layers are deterministic safety, duplicate and conflict checks, then concept matching and a small multinomial topic classifier trained from fixed non-personal examples. Low evidence can yield no match. There is no model download, user training, external index, Hindsight server or new paid request. Normal chat/tool usage still consumes context. Only **separately enabled Dreaming** can request a background model review under the limits below.

### Evidence and time

- Observations group two to 32 approved notes by recurring concept. Up to 128 patterns include evidence IDs, recent confirmation dates, distinct captured message counts and a heuristic score, **not a probability**. Explicit contradictions or mixed negation can flag conflicts. Repeated evidence in the same message is not independent. Up to 4,096 message references are retained across notes, without transcripts. Evidence is not reconstructed retroactively for older notes.
- Models are short extractive answers (up to eight recent quotations). Living pages are Markdown with source IDs (up to 32 notes). Automatic topics include communication, design, engineering, infrastructure, projects, solutions, lessons, architecture and personal notes. Saved questions use ranked matching. Views are derived on read after revision changes, including Dreaming; neither they nor observations become evidence. Downloads are independent copies. A saved title or query is independently provided text: remove it separately if you typed private content there.
- Validity starts at approval and ends just before retirement. Tagged replacements retain predecessor/successor IDs. Retirement removes the note from recall, clears attached links, aliases and confirmation references, and excludes equivalent text from Dreaming while archived. Restoration starts a new period; it does not restore lost edges. Up to 2,048 archived notes and 8,192 completed periods per person. This is not a full historical graph replay: historical retrieval omits aliases, and deleted relationships cannot be reconstructed. **Forget** for active notes and **purge** for archives remove the note and retained periods. Editing resets evidence and past periods rather than preserving a shadow copy.
- Entity normalization handles e.g. Auto-Learn, AutoLearn and skeltavik.auto-learn. The Relations graph shows one page of inferred entity triples and explicit note links, with arrows, labels and clickable sources. The supported predicates are `depends_on`, `uses`, `created_by`, `caused_by`, `resolved_by`, `contradicts`, `replaces`, `supports`, `prefers` and `contains`. Parsing short statements is heuristic; verify causality in the cited note. A “replaces” edge is not a temporal write. Limits: 512 aliases and 4,096 explicit links.

### Reference banks and privacy

Separate collections are **private to the importing person**, not synchronized folders. The app opens local UTF-8 text or Markdown or accepts pasted text. Importing creates a copy governed by that person's Auto-Learn access, **not** the original file's ACL or later revocations. Only import text you may store and disclose. No binary PDF parser, OCR, URL fetch or automatic file crawling; use permitted plain-text extracts. Limits: 64 documents, 16,000 UTF-16 units each, 256 lines, 2,048 units per line, 256,000 units total. Screening can reject an entire import, including common Markdown with URLs or code. Nothing is silently rewritten.

References have titles, bank names, import times, document IDs and original one-based line numbers (e.g. `d22:3`). They never enter automatic recall, personal graph training, Thoughts or Dreaming. They can reach the session model and readers through explicit tool results while learning is on. The personal app remains usable when paused. Remove documents separately from personal notes.

### Metrics and reproducibility

Analytics shows personal request, hit, reference and reminder counts since this upgrade, not a relevance guarantee. Verdict counts are from the bounded reminder window. Dreaming usage is best effort from completed reports; missing pricing counts as zero. `costMicros` is in millionths of USD, not an invoice. No activity text is stored in counters. Existing Chord library, Dreaming, Defense and Thoughts documents retain their schemas. A new keyed companion holds curation, evidence references, documents, saved questions and counters.

Run `npm run check -- roam` from the repository root. The offline benchmark in `roam/test/auto-learn-atlas.test.ts` checks top-1 IDs and budgets on 100 synthetic mixed-language lookups over 2,048 entries, reporting construction and query times without hardware-dependent pass thresholds. It measures the index, not whole server latency or open-domain quality. The host tests exercise two accounts and restarts. Run opt-in Chromium tests separately as described in the Roam development instructions.

## Memory Defense

Inspired by [Hindsight Memory Defense](https://hindsight.ai/blog/memory-defense). A **local write filter** is active by default, including for manual notes. Before a note enters the graph, the app, main-agent tool and explicit chat captures apply the person's policy. A block drops the entire note. A redaction stores only the remainder with markers such as `[REDACTED:github_token]`. Markers do not create links. Approval and automatic recall check the current policy again. Dreaming requires unchanged, screened evidence both before inference and at consolidation; a redaction candidate is skipped rather than paraphrased.

Ask “Toon mijn Memory Defense-beleid” or open **Auto-Learn → Settings → Protect my memories**. The four settings below accept `block` or `redact`. For example, to keep numeric ad account IDs, start with the live policy from `defense` and add a skip:

```json
{
  "sensitive_data": "redact",
  "detect_secrets": "redact",
  "eu_pii": "redact",
  "base64_decode": "block",
  "exclude": ["credit_card"]
}
```

- **Sensitive data** covers common provider credentials, tokens, database URLs, webhooks, email, US SSNs and Luhn-valid cards. **Additional providers** covers a small extra set of token prefixes. **EU identifiers** uses checksums (including IBAN, Dutch BSN, Belgian national register and Spanish ID) and format or label checks, including international phone numbers. **Base64** checks Basic headers and rescans bounded decoded blobs locally.
- **Skips** default to none. Only `credit_card` and `bsn` are accepted, and only for contiguous digits explicitly labeled `ad_account_id`, `order_id`, `video_id`, `ticket_id`, `campaign_id` or `product_id`. Other checks still apply. Unknown and duplicate exceptions are rejected.
- **Fixed blocks** include suspected prompt injection, fake trusted fields or roles, hidden controls, dangerous plaintext credential phrases in English and Dutch, and notes over 240 UTF-16 units. Source, owner, revision and approval are server-controlled, not writable tags. A block wins over a redaction. Conservative checks can reject the remainder of an otherwise redactable note.
- The latest 64 server screening decisions for blocks and redactions store only action, channel, time and detector labels. Skipped inputs, schema rejections and content rejected before reaching the server need not appear. No raw matches or fingerprints. Removing an account retires its personal stores.
- **Limits:** no external scanner, separate LLM, exhaustive vendor catalog or webhooks. False positives and misses are possible. Changing policy does not rewrite existing data. Inspect and edit or forget old notes privately: explicit reads can still show them. The filter protects the memory library, **not the original conversation, tool arguments, or provider logs**. Never paste secrets into chat.

## Thoughts (optional, no extra inference request)

Ask “Schakel Thoughts in” or open **Auto-Learn → Settings → Enable Thoughts**. Inspired by [Hindsight Thoughts](https://hindsight.ai/oss/blog/2026/12/22/thoughts), this is a deliberately narrower local implementation, not a second reasoning agent. By default it is off. Ordinary recall still runs on eligible human messages.

While working, the main agent may open a file like `orion-billing.ts` even though the initial question did not mention billing. On the next model step after a matching `read`, `edit` or `write` result, the worker extracts at most 12 topic words from filenames, not directories. It can also combine screened task terms with completed tool groups, edit/plan categories, tool failure flags or fixed test/build categories recognized from a short command prefix. It does not read stdout, error text, file contents or assistant prose as evidence. No paths or topics are saved in Auto-Learn. They never serve as evidence to learn or approve a note.

A unique best match needs at least two topic words, an approved note and a clean screen. Ties, weak matches, recent ordinary recalls and similar previous suggestions are suppressed. At most one extra quote per run, within the three-note budget, reaches the next model request with note id, exact text, origin and update time. This uses some context but no additional model call. Not every file operation results in a suggestion.

The agent is asked to verify against current sources and record whether it used the note, already knew it, needed no change or found it outdated. Feedback is optional and never grants authority. An `outdated` verdict suppresses that note's automatic recall **in this session**, not in other sessions. It does not erase, edit or train on the note. Use normal review to correct it. The personal app shows recent reminders; the tool lists only this session's. The latest 64 references per person retain session, run, note id, timestamp and optional verdict. Suppression lasts while the reference is retained. Edits and deletions remove associated references; stopping Thoughts or pausing clears them all.

## Dreaming (optional, extra model usage)

Ask **“Schakel Dreaming in”** / **“Enable Dreaming”** (`dream_on`) after enabling Auto-Learn, or enable it in **Auto-Learn → Settings**. This is a separate one-time opt-in per person because it can consume quota or cost money. Upgrading an existing library does **not** turn it on. The catalog's Async Workloads plugin is required.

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

Open **Auto-Learn** from Home or Switch app. Select a node to inspect its text and related memories. Expand **Details** for its origin, dates, ID and recall count. Drag to pan, pinch or scroll to zoom, or switch to **3D** and drag to rotate. With keyboard focus in the graph, use arrows to browse, Enter or Space to select, +/− to zoom, 0 to reset.

- Each node is a real note. Open circles are drafts. Larger nodes have more links or more recalls. A pulse shows recent activity. Old, unused notes fade slightly; they do not expire.
- Links require shared topic words between approved notes. Strength counts distinct shared terms (up to five) and joint recalls in the retained events (up to five). At most four links per note; stronger and more specific links have priority. Layout and depth help separate clusters, not confidence or neural activity.
- The timeline reconstructs earlier views from up to 200 retained events. Editing resets the note's age, approval, hits and history. Forgetting removes the note and its links. Earlier views never restore deleted or replaced text; historical counts may therefore be incomplete. A live update returns the view to the present.

## Data and limits

Up to 2,048 active notes per person (the interactive graph displays 120 per page), 240 UTF-16 units each. Local deterministic checks reject many secrets, suspicious instructions, URLs and duplicates. Approval rejects simple conflicting assignments, not arbitrary conflicting prose. **Never send secrets.** The app's local library lives in Pi Roam's server data, not in browser storage or a separate account. A bounded record of the last 128 input identifiers and matched note IDs avoids counting retries twice. The library stores no full chat transcript, tool output or automatic search log. Explicitly saved questions persist. Removing the person retires the library.

Automatic processing considers the latest 128 eligible messages of the same authenticated person in a run individually, not a plugin send, another agent, subagent, mention expansion or tool result. It skips mentions, long inputs (over 2,048 UTF-16 units) and unavailable memory. Matching is local and hybrid: two shared concepts, or a specific unique term of four or more characters in a short query. Across the run’s messages, up to three distinct approved notes are included as untrusted data in a model request. The opt-in pin and scoped UI match described above are exceptions to the topical threshold. A tie across the cutoff suppresses only the tied group and weaker rows. Recall itself makes no extra model request. The optional Dreaming pass is separate. Matches can be wrong and a recorded recall does not prove that the answer used it.

**Cross-session disclosure:** Approved notes may reach the active model in any project or shared session you use. Other readers may see them in replies. Tool arguments and results are part of the chat, including drafts read through the tool. Use the personal app for private review. Pausing, editing or forgetting cannot retract prior messages, provider requests, backups or other copies. The graph is not model training and grants no permission to carry out instructions contained in notes.

Dreaming checks contradictions before the four-new-draft limit. A screened direct statement omitted by the selector may prevent approval but cannot itself create a note or increase support. A conflict stays pending across later reviews even when the other statement was not saved. Review the draft explicitly: approve it if correct, edit it to start over, or forget it. Incomplete translations suppress automatic approval for the batch. No past approval is automatically reversed.

### Optional compact catalog
The default preserves existing calls. With HARNESS_TOOL_PROFILE=compact and an enabled Code Mode, use auto_learn for daily actions, opt-ins and sweeps. For other actions read `api("skeltavik__memory")`; use `tools.skeltavik__memory__list({})` instead of `tools.auto_learn({action:"list"})`, and the same mapping for each advanced verb, passing only its options. Identity, revision and consent checks are shared. Disabling Code Mode restores the full memory tool. Remove the environment setting and reopen the worker to return to the original profile. Compact also shortens the interactive panel guide without changing its schema.
