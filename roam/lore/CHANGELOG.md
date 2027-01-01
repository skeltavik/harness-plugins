# Changelog

## [1.6.0]

- Optionally combine local Bekko A25M embeddings with word search. Use screened queries and permitted descriptions, with per-person in-memory caching and a three-entry limit. No model download at runtime.
- Fall back to word search without the optional installation or when inference is unavailable. No change to stored lessons or review policy.

## [1.5.0]

- Send at most three relevant descriptions and no recall prompt on a miss. Keep full manual lists and independent turn reviews.
- Reuse the local Dutch/English vocabulary and support short, explicit continuations in the same conversation.

## [1.4.0]

- Queue mandatory evaluations in Pi Durable without blocking the next message. No standalone skip call required. Keep automatic writes in the main turn; reviews are read-only and can consume tokens.
- Shorten instructions, index only changed lessons, and reuse validated prompt results. Preserve access checks, ranking and full manual lists.

## [1.3.0]

- Check completed human runs in Auto and Suggest with Pi Durable. Finish with a successful write or explicitly skip with a reason. `lore status` reports the last outcome.
- If no decision was recorded, allow one screened, read-only evaluation by the same model. No follow-up chat, forced writes, repeat attempts after a restart or evaluation while Off.

## [1.2.0]

- Rank permitted lessons against the current human request. Suggest a relevant pair without adding either body to the prompt. The active model compares outcomes, improves the method or keeps exceptions separate.
- Add `compare` and reversible `merge` to the existing tool. Check both versions using Pi Durable read receipts and one Chord transaction. Old names still resolve. In Suggest, review both originals alongside the proposal.
- Upgrade the personal store on first access, preserving existing modes, active lessons, drafts and history. Back up before upgrading; the older version cannot open an upgraded document.

## [1.1.0]

- Start in Auto for Pi owners without a previous Lore choice. Learn and revise directly from the first chat, even if the app has never been opened. Other people start Off.
- Respect existing modes and pending drafts. Optional import in Auto activates previously approved, screened notes without per-note approvals. Old data stays untouched.

## [1.0.0]

- Replace Roam Auto-Learn with Lore: opt-in, model-led learning with a private review queue, scoped skills and references, Markdown exports and undo.
- Offer explicit copy of eligible Auto-Learn notes to drafts; leave the legacy library and Pi TUI unchanged.
