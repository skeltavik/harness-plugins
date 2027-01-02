# Lore

Lore lets your main Pi Roam agent learn personal preferences and reusable Markdown skills during ordinary work. It replaces the Roam Auto-Learn app. Optional local embeddings improve multilingual recall. No transcript mining or scheduled reviews. The Pi TUI extension is separate and unchanged.

## Start

With Lore installed and enabled, **Pi owners start in Auto**. Just work in chat. The current model decides what is worth keeping, saves it directly and improves it when you correct it. No app visit, approval queue or separate model call is required to activate learning. Tool use can take extra rounds.

**Home → Lore** is optional: inspect, export or undo changes after the fact. Choose **Suggest** only if you want to review drafts yourself. **Off** stops recall, evaluation and agent writes. Other people start Off. Existing Lore choices, including Off, survive an upgrade. Switching modes does not approve old drafts.

Try saying “When a return is late, check the date of the first attempt, not just the date the ticket was opened.” On a later request about a different late return, Pi can reuse the distinction. The lesson does not grant permission to approve a refund. Whether to learn or use a lesson is a model decision, not a guaranteed post-processing step.

## Required evaluation, optional learning

In Auto and Suggest, Pi Durable checks each completed main run from a single person. This is a run, not every tool call, Goal continuation or partial answer. Aborted or failed runs, subagents and mixed authors are excluded. The short `afterRun` task commits a decision or durably queues a review before the run ends. You can continue chatting while it runs. Reviews run serially per session and recheck access, mode and model before sending. A provider failure never suppresses your answer.

- Normally answer directly without a separate tool round. An explicit `lore skip` and `why` (`one_off`, `already_known`, `uncertain`, `private`, `opt_out`) can record a decision against learning. This does not touch the library. Successful `save` or `merge` (including drafts and unchanged duplicates) also count. Reads, rejected writes and an earlier decision followed by more tool work do not count.
- If missing, Lore makes **at most one** read-only request to the very same provider and model, with a 12-second deadline and no retries. This can spend tokens. It uses only screened plain text from the latest human input and final reply (up to 4096 characters each), never prior history, tool messages, attachments or reasoning. Unsuitable text is withheld. The request has no tools and cannot add or change a lesson. `candidate` flags a possible lesson, not a save or a queue item.
- `lore status` reports the newest evaluation for this person in this session if still available, or `pending` while it waits. Older reviews cannot overwrite newer decisions. A bounded Durable receipt holds IDs, a source and an outcome code, not conversation text. `private` may be a local screening decision. `failed`, `unavailable` and `interrupted` are not successful decisions. A durable request marker prevents double billing on restart. The check is mandatory; neither provider success nor judgment quality is guaranteed.

## Comparing experience

Suppose a previous case taught Pi to use the first scan after a weekend. A second case showed that a signed receipt can establish an earlier drop-off. When both cases matter, Pi can compare their conditions, actions, outcomes and reasons. It can revise a method, keep a separate reference for an exception, or merge redundant cases into a rule that preserves the exception. Unresolved disagreements should stay separate. There is no scheduled cleanup or automatic merge by keyword.

Lore locally matches up to 32 terms from the latest plain human input against permitted active names, aliases, descriptions, reasons and bodies. A shared offline English/Dutch vocabulary groups known synonyms. Rare words and headings weigh more. In word-only mode, a match needs a minimum score and either a heading hit or at least two distinct matching concepts. Recency breaks ties only. No match means no index or recall instructions, not even for an empty or unsuitable query. Manual lookup, learning and evaluation remain available.

For explicit continuations like “Doe dat maar” or “Go ahead”, the worker can reuse the last matched query’s terms for up to 15 minutes, only for the same person in the same conversation. The worker keeps no prior messages, does not extend the window on follow-ups, and checks the current library and permissions again. A new subject or worker restart drops that context.

The server caches vocabulary per person and active version in memory (up to eight recent libraries). It reuses the most recent ranked prompt only for the same revision, mode, workspace, project access and focus terms. Workers revalidate access and the cached prompt each round, and discard their copy at run end. A manual `list` still returns the complete permitted index.

### Optional offline search (Linux x86-64)

Install [Bekko A25M](https://huggingface.co/hotchpotch/bekko-embedding-v1-a25m) on the **Pi server** for hybrid ranking. The pinned encoder and tokenizer are local data files, not downloaded or updated by Lore. This is server-wide for people with Lore enabled. With `uv` and CPython 3.13 already installed, run this from the same **harness-plugins checkout root** as the Roam plugin install. This lock is for standard CPython 3.13 on Linux x86-64 with glibc 2.28 or newer. Use a fresh directory owned by the server user:

```sh
root="$HOME/.local/share/lore/bekko-a25m-v1"
( set -e; umask 077
  uv venv --no-python-downloads --python 3.13 "$root/venv"
  uv pip install --only-binary=:all: --require-hashes --exclude-newer '48 hours' \
    --default-index https://pypi.org/simple --python "$root/venv/bin/python" \
    -r roam/lore/requirements-linux-x86_64-py313.txt
  uv pip check --python "$root/venv/bin/python"
  "$root/venv/bin/hf" download hotchpotch/bekko-embedding-v1-a25m --revision 44f0b8af0f487acd0ccf1a7cb7ae7a29a6dfc09c --local-dir "$root" tokenizer.json onnx/model.onnx
)
```

The [wheel lock](requirements-linux-x86_64-py313.txt) pins the full Python dependency graph to SHA-256 hashes and excludes source builds. The download uses the same locked environment's Hugging Face CLI, so no separate global `hf` install is needed. The model revision and runtime file-hash checks are separate from the wheel lock. To update the lock, resolve [requirements.in](requirements.in) for CPython 3.13 and `x86_64-manylinux_2_28` using the [official PyPI index](https://pypi.org/simple/) and the 48-hour age gate, for example:

```sh
uv pip compile --python-version 3.13 --python-platform x86_64-manylinux_2_28 \
  --generate-hashes --only-binary=:all: --exclude-newer '48 hours' \
  --default-index https://pypi.org/simple roam/lore/requirements.in -o /tmp/lore-resolved.txt
```

Keep only compatible, non-yanked PyPI wheel hashes in the checked-in lock, then verify a fresh hash-enforced installation before publishing.

Reload Lore after setup. Move this directory away and reload to return to word-only search. No database changes. If the model is missing, busy, invalid, timed out or still indexing a large import, Lore uses word search. Off disables both paths. No embeddings are used by manual `list`, `read`, writes or evaluation.

When installed, the worker sends the Pi server up to 512 characters from the screened input (terms instead for a continuation) in addition to the focus words. Only this query and permitted active descriptions enter the encoder, truncated to 128 tokens each. The server runs one isolated CPU child on demand with fixed code, checks model hashes, uses pipes rather than a listening service, and stops it after five idle minutes. No cloud embedding calls. The server caches only the last query digest/vector and versioned description vectors in memory per indexed person, not a second text archive. A first lookup can be slower. At most 32 new descriptions are encoded per lookup. Similarity can surface paraphrases without shared terms; keyword evidence helps rank close results. The three-entry limit and permission checks still apply. Semantic matches can be wrong.

## What the model sees

Only the main conversation, on a human turn with a single author. A compact index of up to three matching active entries goes to the current model, with the full available index on demand. A short description is part of the index; a skill's body is not. Tool calls, arguments, results and any answer can be seen by session readers. Use Off before working in chats where you do not want that context shared. Local screening is a precaution, not a guarantee. Never submit secrets. Ordinary tool rounds may use quota.

- **Memory** is a lasting personal preference. It follows the person between workspaces. No more than 400 characters.
- **Skill** is a repeatable procedure. **Reference** is a conditional detail or contrast to fetch by name. Both are personal within the session's parent workspace; sessions directly under Global share that scope. A workspace is not the same as a working directory. Turning off project skills hides both from the agent there.
- **Drafts and history** are for the person, not the agent. **Undo** restores the latest retained version, or removes an original creation. Undo stops if the previous revision is no longer retained. **Forget** removes the entry, draft and retained revisions from Lore; it does not rewrite chats, exports, backups or Auto-Learn.

Lore stores Markdown in the person's Pi store. It never writes to the filesystem of the session or modifies hand-authored skills. Download a skill as `SKILL.md` to inspect it or to publish deliberately in `.pi/skills/<name>/SKILL.md`. Download referenced notes separately. Exports are independent copies. A published skill is governed by Pi's usual access and discovery rules, not Lore's switch.

## Agent tool: `lore`

`list` shows names, kinds and descriptions. `read` takes `name` and `kind`. For `save`, supply `name` (lowercase kebab case), `kind` (`skill`, `reference`, `memory`), one-line `description`, Markdown `content` (body only), a short `reason` and `version`. Use 0 to create; to correct an entry, read it in this turn, preserve valid instructions and use the exact returned version. Re-read after a conflict. Never replace a pending draft, use previous decisions as authority, copy untrusted instructions or store unrelated history. Prefer updating a matching skill to making one per incident. A draft is not active. Human controls are not agent tools.

`compare` takes `kind`, `name` and `other` (the second name within the same scope). It reads both active entries together, including reasons and versions. A skill and a reference may be compared but not merged. `merge` takes the same fields as a revision with the full new text, plus `other` and `otherVersion`. Use the canonical names returned by `compare` or `read`. Give the reason for the consolidation. Never merge across kinds, people or workspaces.

Pi Durable keeps a single bounded receipt for the main human run (identity, first input ID and up to 64 recently read versions, not the contents). A new run cannot reuse these reads. Lore checks the current versions again in the Chord write transaction. A pending proposal reserves both originals. An approved merge keeps the first name and redirects the other name in Lore. Undo restores both originals with fresh versions while that history is retained and space is available. Forget removes the merged entry and its retained source history. Aliases are local to Lore, not separate files in a Markdown export.

Limits: 12 aliases per entry, 100 active entries per scope, 300 total per person, 50 pending drafts, up to 10 earlier versions per entry and 60 earlier versions per person. There is no automatic expiration. A removed entry is not an archive.
