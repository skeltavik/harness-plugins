# Auto-Learn (foundation / draft)

A local-first learning extension for Pi. The knowledge core does not import any host SDK; the Pi adapter is in `src/index.ts`. No OMP installation or hard-coded OMP directory is required. No network sync. Embeddings are optional, local by default, and require separate consent for remote HTTPS.

## Install / opt in

Node 24+ and Git are required. Disable any existing v2 extension before enabling this package. Install the package with `pi install ./pi/auto-learn`, or enable it through the root catalog. It starts off. Use `/autolearn on` to enable proposal mode. In each project, choose a writer with `/autolearn model provider/model` (fixed) or `/autolearn model session` (follow Pi's active chat model). Select a separate Pi classifier with `/autolearn classifier provider/model`. Existing profile-wide provider selections require a fresh opt-in from each project. No provider is selected automatically.

**Session writer is opt-in per project.** Every active chat model, including future selections in other sessions in this project, may receive screened conversation excerpts and incur charges. Use a fixed writer if you do not want that. With no active model, capture skips rather than falling back. Switching models cancels a pending session capture; it cannot retract content already sent. Skill grants remain tied to the concrete provider/model, not the `session` alias. Switching back restores access to unchanged, previously approved files. This setting does not change the classifier or memory helpers. Use `/autolearn health` to see the resolved writer and `/autolearn model off` to deselect it.

The project writer receives screened transcript excerpts. Managed skill attachments are off by default. Use `/autolearn writer-skills allow <name>` to share a skill's current files with the selected writer in the current project. Relevant approved files are also sent to that project's classifier for screening. Grants bind to the project directory, writer and file contents, including references. Changed files require a new grant. Use `/autolearn writer-skills list` to inspect the selected writer's grants, and `/autolearn writer-skills revoke <name>` to clear that skill's grants for every writer in this project. A grant covers attachments added by Auto-Learn. Screened transcript excerpts may include content already discussed in the session.

By default, the store lives in the Pi agent directory under `autolearn/` with skills under `autolearn/managed-skills/`. Override the locations with `AUTOLEARN_HOME` and `AUTOLEARN_SKILLS_DIR`. A shared root must have a shared state directory and only one compatible writer protocol. Add the absolute managed-skills root to the host's skill discovery settings explicitly. Auto-Learn checks same-name skills against Pi's loaded index, including configured skill paths and installed packages. Use Pi's `/reload` after changing the host's skill configuration.

## Safety and commands

Skill edits and new facts require review. Review shows the real unified diff and reruns both gates; an unavailable classifier blocks application and content staging. Proposals appear in the project directory where they were staged. Use `/autolearn review legacy` to discard older skill proposals that lack a recorded project, then restage the change from the original project if needed. Reviewed skills live in the shared managed library. Facts stay scoped to the project directory where they were recorded. Pending metadata (hashes and counters, not raw transcripts) survives restarts. A successful turn or a new subject is not proof of verification. The local Git audit is separate from the knowledge directory, with no remote, and a SQLite operation journal reconciles interrupted writes. Git/SQLite are not one atomic filesystem transaction; readers may observe a multi-file change in progress. Do not run external writers concurrently.

Commands: `on`, `off`, `propose`, `passive`, `model`, `classifier`, `writer-skills`, `min`, `now`, `review`, `history`, `undo`, `list`, `delete`, `facts`, `health`. The legacy `auto` command selects propose, not unattended writes. Model-issued updates and deletions require a current skill grant. Use `recall_facts` to read scoped, reviewed, unexpired facts. Behavioral proposals cannot be applied automatically. Use `--no-autolearn` to disable the session.

## Learning which fact to retrieve

With Auto-Learn enabled, correct the assistant in normal conversation. The session model interprets the follow-up in the user's language. For example, after a wrong routing answer, “Those invoices actually go to the overflow queue” can teach which reviewed fact belongs with the original question. If the user says project memory was irrelevant, the model can teach the lookup to return no fact. A change of subject supplies no feedback.

For a new project fact the model asks the user to confirm the proposed wording in chat. The project classifier screens that wording before it is shown and again before it is saved. The plugin binds confirmation to the immediately preceding answer displaying that fact. Saving the reviewed fact and fitting an eligible training example share a database transaction. Corrections about reusable procedures can trigger the configured proposal writer and retain the existing skill review process.

### When the model misses a correction

In the terminal, enable `/autolearn memory suggest on` for the current project (default off; disable with `/autolearn memory suggest off`). This requires proposal mode. After a completed follow-up where the model did not act on feedback, Auto-Learn can offer **Skip** or **Link fact**. Review the original question and the existing fact together. Linking adds a retrieval example, not a new fact or a skill. Cancel, skip and timeout leave memory unchanged. No extra model call is made.

This is a literal match, not a judgment of intent. Among up to eight reviewed candidates, exactly one must have at least three distinct word tokens and appear in full, in order, within the follow-up. Some quoted text and questions are filtered, but a denial or unrelated statement could still match. Only link the fact if it answers the original question. Paraphrases can be missed. Unsolicited suggestions skip already labeled questions. Explicit judged corrections can still dispute an earlier association, invalidating its vote rather than overwriting it.

### Compare earlier questions directly (optional, stores text)

For paraphrases across languages, run these in the Pi terminal in the project
where the reviewed facts belong:

```text
/autolearn on
/autolearn memory compare on
/autolearn memory judge on
/autolearn memory status
```

**Read the comparison consent prompt first.** Comparison is off by default.
Unlike digest-only semantic lookup, it stores the last 24 eligible **labeled
questions as plaintext** in the local SQLite database. Only future feedback
after approval is eligible. No transcript is backfilled. Use this only if
these questions may be retained and sent together to the selected session
provider. The optional judge is separate; omit it for manual or session-tool
links. No embedding service, Guardian installation or writer is needed for
comparison. This does not auto-approve new facts or skills.

- In proposal mode, on a local miss, the selected model can receive the
  current message and earlier questions from this project, including unrelated
  topics. The comparison request contains no answers, fact IDs or labels.
  The normal session can still receive a matched fact. Comparison is bound to
  the project, model, API and configured base URL. Eligible questions must be
  single-line, screened, at most 400 characters and fit the signature bounds.
- One comparison request (one possible retry for malformed output within
  25 seconds) asks which questions require the same answer. This may cost
  money and delay an interactive turn. At least three distinct matches must
  agree. A matching abstention, dispute or competing label vetoes the result.
  The project support threshold applies; above 24 no comparison is possible.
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

In a terminal, run `/autolearn memory guardian on`. Review the model names and the embedding endpoint, then choose **Approve for project**. Run `/autolearn on` for proposal mode if needed. Guardian itself can stay disabled. Auto-Learn copies selectors only, not Guardian's rules, decisions, or history. It never writes to Guardian. The opt-in is scoped to the current directory and does not change the proposal writer or the screening classifier for new facts and skills.

- `/autolearn memory guardian status` shows the approved pair; `/autolearn memory guardian off` removes both. Run the import again to pick up later changes.
- `/autolearn memory decision provider/model` selects a Pi classifier independently. It takes precedence over the chat judge for links to reviewed facts. It may receive the question, short prior answer, correction and matching fact. By default a score of at least 0.90 is required. Failure does not fall through to a different judge.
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
| support | 3 | Distinct unanimous examples for semantic recall, integer 3 to 256 |

This does not change model permissions, proposal screening, or calibration of the independent word-order lookup.

### Optional model-assisted recall

With proposal mode enabled (`/autolearn on`), opt in separately for the current project and active session model:

- `/autolearn memory semantic on` makes an extra request for each eligible interactive turn. An incomplete or malformed normalization may be retried once within the same 25-second budget. The judge never retries, and an explicit `null` decision ends the lookup. The model normalizes just the user text into a subject and requested property, or abstains. It can supply up to four equivalent pairs. When a question is subsequently labeled, only keyed digests of the pairs and model are attached to its training example. A pair must match in full. Overlapping aliases never multiply a question’s vote; conflicts across any matching aliases veto retrieval. Digest-only recall does not store raw intent text or questions. By default a lookup needs three distinct matching examples with one unanimous active fact, no contrary exact label, and no existing retrieval result or calibrated abstention. The original prompt and exact same-query `recall_facts` calls share the result. There is no transcript backfill. If a verified correction for the same exact question is repeated, it can fill in a missing digest without adding a vote or changing an existing digest.
- `/autolearn memory judge on` uses a separate request to the same model for a full literal match as described above. It receives the previous question, short assistant answer, follow-up, and matching reviewed fact. Only an explicit positive decision can link that fact without a dialog. This takes precedence over suggestions and also checks session-model association attempts. It never approves new facts or skills. A failed or ambiguous judgment skips the link.

Both are off by default. Replace `on` with `off` to disable each feature. Check the bound models with `/autolearn status`. Switching models does not transfer consent. Requests use the existing session provider, not the writer; no tools, skill files, or full conversation are attached. They may cost money and add latency (25-second timeout per request). The model can still misinterpret intent or lose qualifiers. Use `/autolearn memory reset` to clear the project's examples and their digests.

After each label, Auto-Learn tests three similarity thresholds on held-out examples. A rule can influence both prompt recall and the `recall_facts` tool. Every decision must survive deletion of each individual topical term. Conflicting evidence returns the lookup to ordinary full-text search. `/autolearn memory status` shows the selected threshold, the number of supported held-out predictions, and `projectIntents` (positive training examples with and without a semantic digest, across all models). The latter measures coverage, not agreement on any one lookup. `/autolearn memory reset` clears the project's teaching examples and restores ordinary retrieval.

Earlier draft examples stored without word order require fresh examples for calibration. The local database retains up to 256 keyed question signatures per project and the corresponding fact IDs or abstention labels. Pi handles conversation history as usual. A previously disabled project keeps its feedback opt-out until Auto-Learn is enabled there again. Fitting the retrieval model runs locally. Matching feedback to an existing reviewed fact uses the active session model unless an approved decision classifier takes precedence. [Research, experiments and limits](research/recall.md) · [Cross-domain live evaluation](research/generalization.md)

## Migration and remaining work

This draft intentionally does not import v2 JSON proposals/undo or existing libraries automatically. Back up the old files and disable the old extension; review and migrate deliberately. The initial local audit only tracks new operations, not the entire pre-existing library. A later PR must finish legacy history import, complete read-only corpus/contradiction detection, causal tool attribution and verification, progressive split UI, true two-phase candidate replay, approval-aware auto mode, stronger host integration and privacy review. The foundation is not a drop-in replacement for all v2 commands. Do not merge until compatibility and security tests pass.

## Checks

`bun install --cwd pi/auto-learn --frozen-lockfile --ignore-scripts`

`npm run check -- pi/auto-learn`

Native Node tests run offline with disposable directories, synthetic fixtures, no real model calls.

`bun run --cwd pi/auto-learn eval` runs each fixture task twice with and without the facts supplied by the production Pi adapter. It reports task success, corrections and repeated corrections. Separate capture trials score correct, unexpected and missed proposals. CI asserts the expected results, including controls for expired and other-project facts. The outcomes measure the retrieval and proposal paths with a scripted reader and writer. A separate [paired live-model pilot](research/live-feedback.md) measures whether conversational corrections change later answers and whether ordinary follow-ups change project memory.
