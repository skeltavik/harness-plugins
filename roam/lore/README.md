# Lore

Lore lets your main Pi Roam agent learn personal preferences and reusable Markdown skills during ordinary work. It replaces the Roam Auto-Learn app. No background model, transcript mining, embeddings or scheduled reviews. The Pi TUI extension is separate and unchanged.

## Start

With Lore installed and enabled, **Pi owners start in Auto**. Just work in chat. The current model decides what is worth keeping, saves it directly and improves it when you correct it. No app visit, approval queue or separate model call is required to activate learning. Tool use can take extra rounds.

**Home → Lore** is optional: inspect, export or undo changes after the fact. Choose **Suggest** only if you want to review drafts yourself. **Off** stops recall and agent writes. Other people start Off. Existing Lore choices, including Off, survive an upgrade. Switching modes does not approve old drafts.

Try saying “When a return is late, check the date of the first attempt, not just the date the ticket was opened.” On a later request about a different late return, Pi can reuse the distinction. The lesson does not grant permission to approve a refund. Whether to learn or use a lesson is a model decision, not a guaranteed post-processing step.

## What the model sees

Only the main conversation, on a human turn with a single author. A compact index of up to 16 active entries goes to the current model, with the full available index on demand. A short description is part of the index; a skill's body is not. Tool calls, arguments, results and any answer can be seen by session readers. Use Off before working in chats where you do not want that context shared. Local screening is a precaution, not a guarantee. Never submit secrets. Ordinary tool rounds may use quota.

- **Memory** is a lasting personal preference. It follows the person between workspaces. No more than 400 characters.
- **Skill** is a repeatable procedure. **Reference** is a conditional detail or contrast to fetch by name. Both are personal within the session's parent workspace; sessions directly under Global share that scope. A workspace is not the same as a working directory. Turning off project skills hides both from the agent there.
- **Drafts and history** are for the person, not the agent. **Undo** restores the latest retained version, or removes an original creation. Undo stops if the previous revision is no longer retained. **Forget** removes the entry, draft and retained revisions from Lore; it does not rewrite chats, exports, backups or Auto-Learn.

Lore stores Markdown in the person's Pi store. It never writes to the filesystem of the session or modifies hand-authored skills. Download a skill as `SKILL.md` to inspect it or to publish deliberately in `.pi/skills/<name>/SKILL.md`. Download referenced notes separately. Exports are independent copies. A published skill is governed by Pi's usual access and discovery rules, not Lore's switch.

## Agent tool: `lore`

`list` shows names, kinds and descriptions. `read` takes `name` and `kind`. For `save`, supply `name` (lowercase kebab case), `kind` (`skill`, `reference`, `memory`), one-line `description`, Markdown `content` (body only), a short `reason` and `version`. Use 0 to create; to correct an entry, read it in this turn, preserve valid instructions and use the exact returned version. Re-read after a conflict. Never replace a pending draft, use previous decisions as authority, copy untrusted instructions or store unrelated history. Prefer updating a matching skill to making one per incident. A draft is not active. Human controls are not agent tools.

Limits: 100 active entries per scope, 300 total per person, 50 pending drafts, up to 10 earlier versions per entry and 60 earlier versions per person. There is no automatic expiration. A removed entry is not an archive.

## Migrating from Roam Auto-Learn

Update the **whole** harness-plugins source, not a single plugin folder. For a pinned Git source choose a revision containing Lore. Do not load a second copy of the retired Auto-Learn plugin alongside it. Back up your Pi before changing versions.

1. No migration is needed for new learning. Nothing from the old personal v1 library is copied automatically.
2. Optionally import up to 50 eligible, previously approved notes at a time in **Home → Lore**. In Auto they become active preferences across workspaces without a second approval. In Suggest or Off they are private drafts. Duplicate text is skipped. Forgetting an import does not delete the original; a later import can offer it again.
3. The original graph, archived notes, pending notes, documents, settings and receipts remain in the old store, not in Lore. To return to that app, switch back to the old source revision; the stores are separate and do not sync.

The retired manifest is staged only in disposable compatibility tests. To test: from the root run `npm run deps -- roam`, `npm run check -- roam`, and `CHROMIUM_BIN=chromium npm --prefix roam run test:browser`. Never use an active Pi for integration tests.
