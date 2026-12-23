# Auto-Learn

A local-first learning extension for Pi. The knowledge core does not import any host SDK; the Pi adapter is in `src/extension.ts` and loads through `src/index.ts`. No OMP installation or hard-coded OMP directory is required. No network sync. Embeddings are optional, local by default, and require separate consent for remote HTTPS.

## Install / opt in

Node 24+ and Git are required. Disable any existing v2 extension before enabling this package. Install the package with `pi install ./pi/auto-learn`, or enable it through the root catalog. Each project starts off. Use `/autolearn on` once to enable background feedback and proposal mode in the current project. Mode changes, including `off`, affect only this directory. Older profile-wide modes carry over only for projects with an explicit positive observation setting. Use `--no-autolearn` to disable a whole session. In each project, choose a writer with `/autolearn model provider/model` (fixed) or `/autolearn model session` (follow Pi's active chat model). Select a separate Pi classifier with `/autolearn classifier provider/model`. Existing profile-wide provider selections require a fresh opt-in from each project. No provider is selected automatically.

After updating, reload Pi's extensions to pick up the new code. Keep custom wrappers pointed at `src/index.ts`, not `src/extension.ts`: the entry point reloads the adapter and its JavaScript dependencies together. A reload closes the previous SQLite connection and reopens the existing store without resetting project settings or knowledge.

### Automatic project notes (opt-in)

In a project with background feedback and a safety classifier, use `/autolearn promotion on` or ask Pi to enable project notes. A local adapter can also pass a fifth argument to `autoLearn`: an array of absolute project directories to opt in by default. Local settings take precedence. No backfill. Ask Pi “Which automatic notes are active?”, “Forget the note about exports” or “Pause automatic notes”. The model can call `project_memory` to list, forget a single ID, pause, or resume after confirmation. `/autolearn promotion off` pauses use and creation, and `/autolearn memory reset` clears the notes along with existing hints and recall examples.

- A first message or a steering message can request workflow capture without an earlier completed exchange. Pi binds queued input only on delivery. Standalone workflow capture sends only the actual user message to the screened writer, never the optional tool value. Repeated requests in the same turn queue once.
- 📌 means an **unverified** observation is active. Short factual corrections use only the user's screened wording, never the model's paraphrase. A durable fact needs at least 0.90 confidence, with secret and unsafe scores at most 0.10. A writer or `manage_skill` proposal needs an additional classifier call (may incur costs) comparing the proposed description with the interactive user message and, for recurring replies, the original offer. Support must score at least 0.95 and both risks at most 0.05. Unsupported proposals do not auto-activate. Skill changes and promotion to the reviewed library still require manual review.
- Keep up to 64 local plaintext notes per project for retrieval for up to 30 days. At most three observations are shown as **data, never instructions or permissions**. Preferences can appear without matching terms. Facts use a keyed exact match or shared terms, not semantic equivalence, and yield to reviewed results and abstentions. Unrelated lexical matches are possible. Simple conflicting assignments or two answers to the same exact lookup withdraw the previous note; contradiction detection cannot resolve arbitrary prose.
- Notes are separate from recall training, permanent facts and managed skills. No manual approval is inferred. Expiry stops retrieval, not guaranteed erasure from disk or prior chat history. Review mode does not use or create automatic notes.

**Session writer is opt-in per project.** Every active chat model, including future selections in other sessions in this project, may receive screened conversation excerpts and incur charges. Use a fixed writer if you do not want that. With no active model, capture skips rather than falling back. Switching models cancels a pending session capture; it cannot retract content already sent. Skill grants remain tied to the concrete provider/model, not the `session` alias. Switching back restores access to unchanged, previously approved files. This setting does not change the classifier or memory helpers. Use `/autolearn health` to see the resolved writer and `/autolearn model off` to deselect it.

The project writer receives screened transcript excerpts. Managed skill attachments are off by default. Use `/autolearn writer-skills allow <name>` to share a skill's current files with the selected writer in the current project. Relevant approved files are also sent to that project's classifier for screening. Grants bind to the project directory, writer and file contents, including references. Changed files require a new grant. Use `/autolearn writer-skills list` to inspect the selected writer's grants, and `/autolearn writer-skills revoke <name>` to clear that skill's grants for every writer in this project. A grant covers attachments added by Auto-Learn. Screened transcript excerpts may include content already discussed in the session.

By default, the store lives in the Pi agent directory under `autolearn/` with skills under `autolearn/managed-skills/`. Override the locations with `AUTOLEARN_HOME` and `AUTOLEARN_SKILLS_DIR`. A shared root must have a shared state directory and only one compatible writer protocol. Add the absolute managed-skills root to the host's skill discovery settings explicitly. Auto-Learn checks same-name skills against Pi's loaded index, including configured skill paths and installed packages. Use Pi's `/reload` after changing the host's skill configuration.

## Proactive recall during tool use

Enable with `/autolearn on` and `/autolearn memory proactive on` in the project.
The default is off. Check `/autolearn memory status` or disable with
`/autolearn memory proactive off`. Changes apply to new interactive requests.

After a top-level read, edit or write, a local lookup uses the filename and
parent module. A failed operation (including bash) can trigger a lookup by
diagnostic code such as TS2345. Commands and raw output are never stored or
sent to a separate model by this feature. A single matching reviewed project
fact can appear alongside the tool result in the next model context. The
session provider sees that fact and its ID. The saved tool result is unchanged.
Ambiguous candidates, potentially truncated results, global facts, unreviewed
notes and learned abstentions produce no reminder. Existing review and comparison controls still apply.

Each interactive request allows 24 distinct lookups, three reminders and 600
characters of fact text. The last 64 shown IDs are suppressed on later requests
in the session. Use `/autolearn memory proactive feedback` to list IDs and
`/autolearn memory proactive feedback <id> used|known|outdated` to record a
session verdict. Outdated hides the current reminder on subsequent model calls.
Verdicts never edit stored knowledge. Inspect with `/autolearn facts` and
explicitly retire a stale fact with `/autolearn facts delete <id>`.

## Background feedback

In enabled projects, **feedback runs without a confirmation dialog by default**. Correct Pi in conversation and continue working. You do not need to approve each correction. Auto-Learn can still miss a correction or misunderstand it.

- An approved independent feedback classifier can recognize corrections without a session tool call. Otherwise the session model can flag a correction. For clear statements such as “Correctie: Nightly exports use queue seven.” the local fallback needs no tool call.
- A short standing reply to a single direct offer (for example, “Zal ik de tests draaien?” → “ja, altijd”, or “Should I run the tests?” → “yes, always”) can trigger a **behavior proposal**. Plain “yes” is not a standing preference. With background feedback and no independent feedback classifier, a narrow Dutch/English fallback works without a tool call. A configured independent classifier must still select workflow. The project safety classifier screens the previous user message, offer and reply before the project writer sees them, without later tool activity or skill attachments. Only a screened behavior proposal can result from this path. It does not grant future permission or change instructions.
- A correction can link a question to an existing reviewed fact. Automatic links never count as human confirmation or create manual word cues. A link can affect later recall but does not approve any instruction.
- For new answers, the project safety classifier must accept the user's own short statement as safe and self-contained. No classifier, no new hint. The last 64 hints per project are stored locally as plaintext answers with keyed question hashes. Only the same question can recall a hint, as **unverified data**, when reviewed memory has no result. Conflicting hints are withdrawn. Use `/autolearn memory reset` to clear hints and recall examples.
- Post-turn screening does not hold up Pi. A new input, model change, compaction, or shutdown can discard unfinished work. Skill changes and promotion to reviewed facts still require review. No new model provider is selected automatically.

After a new background memory is saved, Pi shows a brief notification: **💡** unverified hint, **🔗** new link to a reviewed fact, or **∅** learned not to match. Previews use the original answer or fact, never the question. Repeats, conflicts and skipped corrections stay quiet. Startup, status and `/autolearn review` count only pending facts and skill changes. Preference drafts that didn't become temporary notes stay inactive and require no review. You can inspect or discard them separately with `/autolearn review behavior`; they cannot be applied as instructions.

Use `/autolearn feedback review` only if you prefer the previous per-correction review flow. `/autolearn feedback background` restores this default. `/autolearn off` disables the project.

## Safety and commands

Skill edits and additions to the reviewed fact library require review. Review shows the real unified diff and reruns both gates; an unavailable classifier blocks application and content staging. Proposals appear in the project directory where they were staged. Use `/autolearn review legacy` to discard older skill proposals that lack a recorded project, then restage the change from the original project if needed. Reviewed skills live in the shared managed library. Facts stay scoped to the project directory where they were recorded. Pending metadata (hashes and counters, not raw transcripts) survives restarts. A successful turn or a new subject is not proof of verification. The local Git audit is separate from the knowledge directory, with no remote, and a SQLite operation journal reconciles interrupted writes. Git/SQLite are not one atomic filesystem transaction; readers may observe a multi-file change in progress. Do not run external writers concurrently.

Commands: `on`, `off`, `propose`, `passive`, `model`, `classifier`, `writer-skills`, `min`, `now`, `review`, `history`, `undo`, `list`, `delete`, `facts`, `health`. The legacy `auto` command selects propose, not unattended writes. Model-issued updates and deletions require a current skill grant. Use `recall_facts` to read scoped, reviewed, unexpired facts. Behavioral proposals cannot be applied automatically. Use `--no-autolearn` to disable the session.

## Evidence-driven continual learning (opt in)

**Experimental: automatic learning from conversational corrections.** Auto-Learn can miss a correction or link it to the wrong fact. Switch to feedback review mode if you want to check each proposed correction.

[Live OpenCode Go study, 14 December 2026](research/go-trial-2026-12-14.md). Independent feedback review missed three natural corrections. Manually supplied training links yielded three exact answers in a separate diagnostic. The [paired repeat and post-trial changes](research/go-trial-repeat-2026-12-14.md) document three inconclusive conflict reviews and one wrong semantic match. In the [last live run](research/go-trial-final-2026-12-14.md) two links were approved but could not start comparison. The subsequent [adaptive evidence evaluation](research/adaptive.md) used offline model fixtures. The optional live benchmark is pinned to Pi 1.10.0 and requires separate authorization. Offline tests use the package's frozen development dependencies.

The following commands require no changes to existing projects. Feedback and skill replay are independent. See [protocol, examples, limits and offline results](research/continual.md).

1. In proposal mode, use `/autolearn feedback provider/model` for a local classifier. A remote HTTPS classifier requires `/autolearn feedback provider/model remote`. Check the endpoint, disclosure and cost before approving. New grants allow one additional assessment of conflicting scores by the same classifier using the same three fields within a shared eight-second deadline. Older grants remain single-pass until explicitly renewed. Changing the selected API or endpoint invalidates the grant. For a registered classifier without a URL, a trusted Pi extension can pass a fourth argument to `autoLearn`, a map from exact `provider/model` to `{identity, remote}`. Change the non-secret identity whenever the transport or destination changes. Remote adapters require the same explicit flag and review. Use `feedback status` or `feedback off` under the same command. While active, this replaces session feedback actions and suggestions with a separate classification after the turn. Only review mode shows the **Skip**-first dialog. No session tool call is required. Existing recall and separately authorized comparison features retain their own settings.
2. Inspect recorded outcomes with `/autolearn experience` or `/autolearn experience <skill>`. Clear this project's ledger with `/autolearn experience reset`. Disabling the independent classifier restores session feedback. It does not erase labels, reviewed facts or proposals.
3. For an existing managed skill with one to six pending compatible updates, run `/autolearn climb <skill>` and paste a synthetic JSON suite in the editor. Confirming archives all listed proposals even if nothing wins. The reader runs offline. A winning diff still requires the configured project safety classifier and `/autolearn review`. Ordinary proposals outside this experiment keep the existing manual review path.
4. Inspect the latest project run with `/autolearn climb status`. Use `/autolearn rollback <skill>` and review the inverse diff to revert a current promotion. Managed skills remain shared across projects.

## Learning which fact to retrieve

With independent feedback off and Auto-Learn enabled, correct the assistant in normal conversation. The session model interprets the follow-up in the user's language. For example, after a wrong routing answer, “Those invoices actually go to the overflow queue” can teach which reviewed fact belongs with the original question. If the user says project memory was irrelevant, the model can teach the lookup to return no fact. A change of subject supplies no feedback.

In feedback review mode, for a new project fact the model asks the user to confirm the proposed wording in chat. The project classifier screens that wording before it is shown and again before it is saved. The plugin binds confirmation to the immediately preceding answer displaying that fact. Saving the reviewed fact and fitting an eligible training example share a database transaction. Corrections about reusable procedures can trigger the configured proposal writer and retain the existing skill review process.

### When the model misses a correction

For manual suggestions, choose `/autolearn feedback review` and enable `/autolearn memory suggest on` for the current project (default off; disable with `/autolearn memory suggest off`). This requires proposal mode. After a completed follow-up where the model did not act on feedback, Auto-Learn can offer **Skip** or **Link fact**. Review the original question and the existing fact together. Linking adds a retrieval example, not a new fact or a skill. Cancel, skip and timeout leave memory unchanged. No extra model call is made.

This is a literal match, not a judgment of intent. Among up to eight reviewed candidates, exactly one must have at least three distinct word tokens and appear in full, in order, within the follow-up. Some quoted text and questions are filtered, but a denial or unrelated statement could still match. Only link the fact if it answers the original question. Paraphrases can be missed. Suggestions normally skip labeled questions. With fresh adaptive comparison consent, a manual review can confirm a missing link record or flag a conflicting label. Explicit judged corrections can still dispute an earlier association, invalidating its vote rather than overwriting it.

### Local suggestions for rephrased questions

A manual link through the feedback or suggestion dialog also authorizes keyed word cues from that question and correction. The dialog shows the follow-up. Automatic judgments, declined dialogs and imported records do not supply these cues. On a later lookup with no stronger match, a repeated subject cue and a distinct cue from near the reviewed answer can surface that fact as a search result. This requires at least three different approved questions in the project. The usual support setting can increase the minimum. No language model, embedding request or saved question text is required. Use `/autolearn memory reset` to clear the project's examples and cues.

Semantic matching cannot retroactively reconstruct missing subject/property pairs. Enabling it now reports the number of earlier examples without a pair. With no tagged examples yet, a valid semantic lookup can still show a local search suggestion. An explicit abstention does not trigger this fallback. See [the paired session study and remaining misses](research/transfer.md).

### Compare earlier questions directly (optional, stores text)

For paraphrases across languages, run these in the Pi terminal in the project
where the reviewed facts belong:

```text
/autolearn on
/autolearn feedback review
/autolearn memory compare on
/autolearn memory suggest on
/autolearn memory status
```

**Read the comparison consent prompt first.** Comparison is off by default.
Unlike digest-only semantic lookup, it stores the last 24 eligible **labeled
questions as plaintext** in the local SQLite database. Only future feedback
after approval is eligible. No transcript is backfilled. Use this only if
these questions may be retained and sent together to the selected session
provider. The independent feedback classifier can offer **Link reviewed fact**
instead of the manual suggestion's **Link fact**. A configured automatic
judge takes precedence over manual suggestions. Use `/autolearn memory judge off`
and check `/autolearn memory decision off` if you want manual suggestions.
No embedding service, Guardian installation or writer is needed for comparison.

**One explicit link can suffice.** Approve comparison before asking the
question. Correct the answer using an existing reviewed fact, then inspect
the original question and the fact together. Confirm only a standing answer.
On a later local miss, the selected model can compare a new standalone
question with this one. This includes paraphrases in another language.
The terminal reports when a confirmed link was decisive.
`/autolearn memory status` shows `oneConfirmedLink` for the current model
and `comparisonSupport` for ordinary evidence.

Existing comparison grants and old links stay on their original rules.
Renewing comparison clears saved question text. A new review is required
to qualify a relationship. Fact approval alone, tool confirmations, automatic
judgments, imports and previous word cues cannot substitute for link review.
See [evidence and limitations](research/adaptive.md).

- In proposal mode, on a local miss, the selected model can receive the
  current message and earlier questions from this project, including unrelated
  topics. The comparison request contains no answers, fact IDs or labels.
  The normal session can still receive a matched fact. Comparison is bound to
  the project, model, API and configured base URL. Eligible questions must be
  single-line, screened, at most 400 characters and fit the signature bounds.
- One comparison request (one possible retry for malformed output within
  25 seconds) tests subject, requested property and scope separately.
  Each matching example must also pass a check for unstated assumptions.
  A combined yes/no vote alone is insufficient. This may cost
  money and delay an interactive turn. A single-link decision also requires
  separate verbatim subject and property spans from the current question.
  A matching abstention, dispute or competing label vetoes the result.
  Other examples need at least three consistent matches. Setting a fixed
  support above 24 disables comparisons because the window holds 24 rows.
  A model can still misclassify a question or ignore a supplied answer.
- While selected, comparison replaces digest normalization. Existing local
  results and calibrated abstentions take precedence. An attempted comparison
  does not fall through to embedding search. When there is not yet a comparison
  batch, separately approved embedding search remains available.
- `/autolearn memory compare off` revokes consent and deletes saved question
  rows for this project, leaving ordinary signatures in place. Re-enabling
  comparison clears earlier text as well. `/autolearn memory reset` clears
  all training examples, including comparison text; it does not revoke model
  settings. Turning Auto-Learn off suspends processing without deleting data.
  Deleting rows is not secure erasure of SQLite journals, backups, provider
  records or Pi history.

See the [comparison evaluation](research/comparison.md) for what was tested
and the differences between successful retrieval and a correct final answer.
A successful comparison supplies the reviewed value as answer data, not
instructions. The answer section may also include two short, screened
excerpts from the current question (subject and requested property).
These hints never add votes or change the support requirement.
A completed comparison without enough agreement reports no
verified answer, not that the answer is unknowable from other sources.
Model failures and unavailable batches do not produce a verified miss.
See the [paired answer evaluation](research/answer-handoff.md) for gains on
unknown-answer handling and remaining misses on positive questions.
The [strict live evaluation](research/strict-chain.md) checks each step
separately, including the final answer and any exact fallback requested.

### Reuse Pi Guardian models

In a terminal, run `/autolearn memory guardian on`. Review the model names and the embedding endpoint, then choose **Approve for project**. Run `/autolearn on` for proposal mode if needed. Guardian itself can stay disabled. If Guardian uses a custom embedding adapter, configure the Auto-Learn model and transport independently. A trusted host extension can pass a map of provider IDs to `autoLearn(pi, agentDir, adapters)`. Each adapter supplies a stable non-secret identity, a remote flag and an `embed(model, texts, signal)` method returning ordered vectors. Change the identity when the destination or implementation changes. Approval binds the identity and locality to this project. Auto-Learn copies selectors only, not Guardian's rules, decisions, or history. It never writes to Guardian. The opt-in is scoped to the current directory and does not change the proposal writer or the screening classifier for new facts and skills.

- `/autolearn memory guardian status` shows the approved pair; `/autolearn memory guardian off` removes both. Run the import again to pick up later changes.
- `/autolearn memory decision provider/model` selects a Pi classifier independently. Approval binds the model, API and destination. After a change or an upgrade from an unbound decision grant, repeat this command to authorize that destination. It takes precedence over the chat judge for links to reviewed facts. It may receive the question, short prior answer, correction and matching fact. By default a score of at least 0.90 is required. Failure does not fall through to a different judge.
- `/autolearn memory embedding provider/model` selects a Pi-registered provider with an OpenAI-compatible embedding endpoint. The URL comes from its configured base URL, never a built-in port or model name. Use `off` instead of either selector to remove that selection. Independently enabled chat features retain their own settings.
- Import requires an explicit Guardian classifier, not `auto`. The embedding selector is used only when Guardian's similarity backend is `embeddings`. An automatic embedding selector uses the explicit Pi host embedding model. For a legacy unqualified model name, the configured embedding provider must be registered with Pi.
- Loopback HTTP(S) is allowed after terminal approval. For a remote endpoint use `/autolearn memory embedding provider/model remote` or `/autolearn memory guardian on remote` and review the exact HTTPS URL in the terminal. **This sends questions and reviewed facts to that provider.** Redirects, plain remote HTTP, and changes of endpoint without new approval are rejected.

With **both** helpers approved, a miss on an eligible interactive prompt can trigger direct fact search. The approved embedding service embeds the question and up to eight recent reviewed facts. By default, at most three candidates with cosine similarity ≥0.45 go to the decision provider. Only one direct answer scoring ≥0.90 with every alternative below 0.50 is used. This is a read-only search, not evidence for a new association. It cannot replace calibrated abstentions, override known labels, or create a memory. Vectors are discarded after the request. An offline endpoint leaves existing lookup paths available. Provider calls may incur charges; enabling local embeddings does **not** make the decision provider local.

### Project thresholds

Inspect with `/autolearn memory thresholds`, edit one value with e.g. `/autolearn memory thresholds answer 0.95`, and restore defaults with `/autolearn memory thresholds reset`. Lowering a cutoff may increase false matches or send more candidates to the classifier. These are conservative starting values, not calibrated probabilities across providers.

| Name | Default | Meaning |
|---|---:|---|
| similarity | 0.45 | Minimum cosine score to shortlist, 0 to 1 |
| answer | 0.90 | Minimum direct-answer score, above 0.5 up to 1 |
| alternative | 0.50 | Reject a second candidate at or above this score, above 0 and below answer |
| correction | 0.90 | Minimum classifier score to link a reviewed fact, above 0.5 up to 1 |
| support | 3 | Fixed support when explicitly set, integer 3 to 256 |

Explicitly setting `support`, even to 3, disables the single-confirmation route.
Older threshold records are treated as fixed because the originally edited
field is unknown. A thresholds reset restores **all** defaults. It does not
grant model access. The independent word-order model still calibrates locally. At retrieval time a fixed support setting also constrains its positive votes.

### Optional model-assisted recall

With proposal mode enabled (`/autolearn on`), opt in separately for the current project and active session model:

- `/autolearn memory semantic on` makes an extra request for each eligible interactive turn. An incomplete or malformed normalization may be retried once within the same 25-second budget. The judge never retries, and an explicit `null` decision ends the lookup. The model normalizes just the user text into a subject and requested property, or abstains. It can supply up to four equivalent pairs. When a question is subsequently labeled, only keyed digests of the pairs and model are attached to its training example. A pair must match in full. Overlapping aliases never multiply a question’s vote; conflicts across any matching aliases veto retrieval. Digest-only recall does not store raw intent text or questions. By default a lookup needs three distinct matching examples with one unanimous active fact, no contrary exact label, and no existing retrieval result or calibrated abstention. The original prompt and exact same-query `recall_facts` calls share the result. There is no transcript backfill. If a verified correction for the same exact question is repeated, it can fill in a missing digest without adding a vote or changing an existing digest.
- `/autolearn memory judge on` uses a separate request to the same model for a full literal match as described above. It receives the previous question, short assistant answer, follow-up, and matching reviewed fact. Only an explicit positive decision can link that fact without a dialog. This takes precedence over suggestions and also checks session-model association attempts. It never approves new facts or skills. A failed or ambiguous judgment skips the link.

Both are off by default. Replace `on` with `off` to disable each feature. Check the bound models with `/autolearn status`. Switching models does not transfer consent. Requests use the existing session provider, not the writer; no tools, skill files, or full conversation are attached. They may cost money and add latency (25-second timeout per request). The model can still misinterpret intent or lose qualifiers. Use `/autolearn memory reset` to clear the project's examples and their digests.

After each label, Auto-Learn tests three similarity thresholds on held-out examples. A rule can influence both prompt recall and the `recall_facts` tool. Every decision must survive deletion of each individual topical term. Conflicting evidence returns the lookup to ordinary full-text search. `/autolearn memory status` shows the selected threshold, the number of supported held-out predictions, and `projectIntents` (positive training examples with and without a semantic digest, across all models). The latter measures coverage, not agreement on any one lookup. `/autolearn memory reset` clears the project's teaching examples and restores ordinary retrieval.

Earlier draft examples stored without word order require fresh examples for calibration. The local database retains up to 256 keyed question signatures per project and the corresponding fact IDs or abstention labels. Pi handles conversation history as usual. A previously disabled project keeps its feedback opt-out until Auto-Learn is enabled there again. Fitting the retrieval model runs locally. Matching feedback to an existing reviewed fact uses the active session model unless an approved decision classifier takes precedence. [Research, experiments and limits](research/recall.md) · [Cross-domain live evaluation](research/generalization.md)

## Review a v2 export

Disable the previous extension. Keep the original and make a separate backup. Work in the destination project and supply an absolute, physical path to a regular UTF-8 JSON file. Nothing is imported at startup.

1. Run `/autolearn migrate dry-run /path/export.json`. This lists row numbers and dispositions locally without contacting models, staging content or modifying the export.
2. Select a project safety classifier, enable proposal mode and run `/autolearn migrate review /path/export.json`. Each eligible row starts with **Skip**. **Screen and stage** sends only the selected content to the named classifier. It creates a pending proposal after a clean result and a source recheck.
3. Use `/autolearn review` for the separate decision to apply. Inspect the complete diff or fact and its expiry. Facts stay in this project. Managed skills are shared. Applied skill changes use the existing journal and reviewed undo path.

The supported interchange shape is illustrated below. The importer accepts at most 128 rows and 512,000 bytes. It has been exercised on synthetic exports only.

```json
{
  "version": 2,
  "facts": [{"content": "Dispatch depot: Maple", "expires_at": null}],
  "proposals": [{"status": "pending", "proposal": {"action": "fact", "content": "Owner: Indigo"}}],
  "skills": [{"name": "packing", "description": "Pack samples", "body": "Check the label."}],
  "undo": [{"before": {"name": "routing", "description": "Route samples", "body": "Read the manifest."}}]
}
```

A recorded scope must match the current project. For an unscoped export, confirm the destination in the dialog. Fact strings, pending fact proposals, skill creation proposals and complete missing-skill snapshots are supported. Existing skills, expired facts, commands, destructive updates, credential patterns and unsupported records cannot be applied through migration. Undo snapshots are reviewed as new creations. Historical operation IDs, approvals, tool access and provider settings are never restored. Repeating an import cannot restage an item already staged from the same payload, even after discard.

Conflicting explicit claims such as `Depot: Maple` and `Depot is Cedar` are held for manual resolution. Use `/autolearn facts conflicts` for a read-only audit of existing active facts. Check `/autolearn facts` and correct the export copy or explicitly dismiss an obsolete fact before submitting its replacement. Contradictions within one export are held on both sides. The check covers simple assignments and a few English and Dutch predicates. Ambiguous prose, inferred contradictions and older skill libraries still need human review. The audit starts with new operations.

## Checks

`bun install --cwd pi/auto-learn --frozen-lockfile --ignore-scripts`

`npm run check -- pi/auto-learn`

Native Node tests run offline with disposable directories, synthetic fixtures, no real model calls.

`bun run --cwd pi/auto-learn eval` runs each fixture task twice with and without the facts supplied by the production Pi adapter. It reports task success, corrections and repeated corrections. Separate capture trials score correct, unexpected and missed proposals. CI asserts the expected results, including controls for expired and other-project facts. The outcomes measure the retrieval and proposal paths with a scripted reader and writer. A separate [paired live-model pilot](research/live-feedback.md) measures whether conversational corrections change later answers and whether ordinary follow-ups change project memory.
