# Auto-Learn v3 (foundation / draft)

A local-first learning extension for Pi. The knowledge core does not import any host SDK; the Pi adapter is in `src/index.ts`. No OMP installation or hard-coded OMP directory is required. No network sync or external embedding provider.

## Install / opt in

Node 24+ and Git are required. Disable any existing v2 extension before enabling this package. Install the package with `pi install ./pi/auto-learn`, or enable it through the root catalog. It starts off. Use `/autolearn on` to enable proposal mode, then explicitly select `/autolearn model provider/model` and `/autolearn classifier provider/model` (the latter must be a Pi classifier). The selected providers may receive screened transcript excerpts and complete candidate files; deterministic screening is not a guarantee of confidentiality. No provider is selected automatically.

By default, the store lives in the Pi agent directory under `autolearn/` with skills under `autolearn/managed-skills/`. Override the locations with `AUTOLEARN_HOME` and `AUTOLEARN_SKILLS_DIR`. A shared root must have a shared state directory and only one compatible writer protocol. Add the absolute managed-skills root to the host's skill discovery settings explicitly. The extension never rewrites those settings or authored skills.

## Safety and commands

All model-generated mutations are proposals. Review shows the real unified diff and reruns both gates; an unavailable classifier blocks application and content staging. Proposals appear in the project directory where they were staged. Use `/autolearn review legacy` to discard older skill proposals that lack a recorded project, then restage the change from the original project if needed. Reviewed skills live in the shared managed library. Facts stay scoped to the project directory where they were recorded. Pending metadata (hashes and counters, not raw transcripts) survives restarts. A successful turn or a new subject is not proof of verification. The local Git audit is separate from the knowledge directory, with no remote, and a SQLite operation journal reconciles interrupted writes. Git/SQLite are not one atomic filesystem transaction; readers may observe a multi-file change in progress. Do not run external writers concurrently.

Commands: `on`, `off`, `propose`, `passive`, `model`, `classifier`, `min`, `now`, `review`, `history`, `undo`, `list`, `delete`, `facts`, `health`. The legacy `auto` command selects propose, not unattended writes. `manage_skill` accepts structured edits; `recall_facts` reads scoped, reviewed, unexpired facts. Behavioral proposals cannot be applied automatically. Use `--no-autolearn` to disable the session.

## Migration and remaining work

This draft intentionally does not import v2 JSON proposals/undo or existing libraries automatically. Back up the old files and disable the old extension; review and migrate deliberately. The initial local audit only tracks new operations, not the entire pre-existing library. A later PR must finish legacy history import, complete read-only corpus/contradiction detection, causal tool attribution and verification, progressive split UI, true two-phase candidate replay, embeddings as opt-in, approval-aware auto mode, stronger host integration and privacy review. The foundation is not a drop-in replacement for all v2 commands. Do not merge until compatibility and security tests pass.

## Checks

`bun install --cwd pi/auto-learn --frozen-lockfile --ignore-scripts`

`npm run check -- pi/auto-learn`

Native Node tests run offline with disposable directories, synthetic fixtures, no real model calls.
