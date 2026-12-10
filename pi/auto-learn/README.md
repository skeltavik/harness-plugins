# Auto-Learn (foundation / draft)

A local-first learning extension for Pi. The knowledge core does not import any host SDK; the Pi adapter is in `src/index.ts`. No OMP installation or hard-coded OMP directory is required. No network sync or external embedding provider.

## Install / opt in

Node 24+ and Git are required. Disable any existing v2 extension before enabling this package. Install the package with `pi install ./pi/auto-learn`, or enable it through the root catalog. It starts off. Use `/autolearn on` to enable proposal mode. In each project, explicitly select `/autolearn model provider/model` and `/autolearn classifier provider/model` (the latter must be a Pi classifier). Existing profile-wide provider selections require a fresh opt-in from each project. No provider is selected automatically.

The project writer receives screened transcript excerpts. Managed skill attachments are off by default. Use `/autolearn writer-skills allow <name>` to share a skill's current files with the selected writer in the current project. Relevant approved files are also sent to that project's classifier for screening. Grants bind to the project directory, writer and file contents, including references. Changed files require a new grant. Use `/autolearn writer-skills list` to inspect the selected writer's grants, and `/autolearn writer-skills revoke <name>` to clear that skill's grants for every writer in this project. A grant covers attachments added by Auto-Learn. Screened transcript excerpts may include content already discussed in the session.

By default, the store lives in the Pi agent directory under `autolearn/` with skills under `autolearn/managed-skills/`. Override the locations with `AUTOLEARN_HOME` and `AUTOLEARN_SKILLS_DIR`. A shared root must have a shared state directory and only one compatible writer protocol. Add the absolute managed-skills root to the host's skill discovery settings explicitly. Auto-Learn checks same-name skills against Pi's loaded index, including configured skill paths and installed packages. Use Pi's `/reload` after changing the host's skill configuration.

## Safety and commands

All model-generated mutations are proposals. Review shows the real unified diff and reruns both gates; an unavailable classifier blocks application and content staging. Proposals appear in the project directory where they were staged. Use `/autolearn review legacy` to discard older skill proposals that lack a recorded project, then restage the change from the original project if needed. Reviewed skills live in the shared managed library. Facts stay scoped to the project directory where they were recorded. Pending metadata (hashes and counters, not raw transcripts) survives restarts. A successful turn or a new subject is not proof of verification. The local Git audit is separate from the knowledge directory, with no remote, and a SQLite operation journal reconciles interrupted writes. Git/SQLite are not one atomic filesystem transaction; readers may observe a multi-file change in progress. Do not run external writers concurrently.

Commands: `on`, `off`, `propose`, `passive`, `model`, `classifier`, `writer-skills`, `min`, `now`, `review`, `history`, `undo`, `list`, `delete`, `facts`, `health`. The legacy `auto` command selects propose, not unattended writes. Model-issued updates and deletions require a current skill grant. Use `recall_facts` to read scoped, reviewed, unexpired facts. Behavioral proposals cannot be applied automatically. Use `--no-autolearn` to disable the session.

## Learning which fact to retrieve

Enable `/autolearn memory observe on` in a project to learn from ordinary interactive corrections. After a user prompt and a completed answer, replying with the exact text of a unique active reviewed fact associates the prompt with that fact. The optional prefix `= ` marks a correction explicitly in any language. Explicitly marked corrections can also trigger the configured proposal writer. Conflicting observed answers mark the association as disputed. An explicit teaching command takes precedence. Use `/autolearn memory observe off` to stop collecting examples.

Use `/autolearn facts` to see reviewed fact IDs. Teach a project-specific lookup with `/autolearn memory teach <fact-id> <example question>`. Use `none` as the label for questions where returning a fact would be misleading. Use distinct examples from actual tasks. Repeating the same wording contributes one vote.

After each label, Auto-Learn tests three similarity thresholds on held-out examples. A rule can influence both prompt recall and the `recall_facts` tool. Every decision must survive deletion of each individual topical term. Conflicting evidence returns the lookup to ordinary full-text search. `/autolearn memory status` shows the selected threshold and the number of supported held-out predictions. `/autolearn memory reset` clears the project's teaching examples and restores ordinary retrieval.

Earlier draft examples stored without word order require fresh examples for calibration. The local database retains up to 256 keyed question signatures per project and the corresponding fact IDs or abstention labels. Pi may keep the original slash command in its session history. Teaching affects local retrieval and requires no provider request. [Research, experiments and limits](research/recall.md)

## Migration and remaining work

This draft intentionally does not import v2 JSON proposals/undo or existing libraries automatically. Back up the old files and disable the old extension; review and migrate deliberately. The initial local audit only tracks new operations, not the entire pre-existing library. A later PR must finish legacy history import, complete read-only corpus/contradiction detection, causal tool attribution and verification, progressive split UI, true two-phase candidate replay, embeddings as opt-in, approval-aware auto mode, stronger host integration and privacy review. The foundation is not a drop-in replacement for all v2 commands. Do not merge until compatibility and security tests pass.

## Checks

`bun install --cwd pi/auto-learn --frozen-lockfile --ignore-scripts`

`npm run check -- pi/auto-learn`

Native Node tests run offline with disposable directories, synthetic fixtures, no real model calls.

`bun run --cwd pi/auto-learn eval` runs each fixture task twice with and without the facts supplied by the production Pi adapter. It reports task success, corrections and repeated corrections. Separate capture trials score correct, unexpected and missed proposals. CI asserts the expected results, including controls for expired and other-project facts. The outcomes measure the retrieval and proposal paths with a scripted reader and writer. Live model quality requires a separate evaluation.
