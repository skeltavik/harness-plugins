# 002 — Adopt Pi Durable for isolated autonomous execution

The official package is **@earendil-works/pi-durable**, not the unrelated unscoped daemon. Pin 1.10.0; the API is experimental. This refines 001: keep the interactive Pi SDK adapter, but use a separate Durable harness for autonomous work rather than two loops driving one conversation.

Reproduce with `node --test tests/durable.test.mjs` after installing the locked dependencies. The four tests use real Durable scheduling, Chord and SQLite with an in-process fake model:

1. Submit, close, reopen and submit the same ID: same submission, no second generation.
2. Abort during generation: unanswered/aborted and one generation.
3. High usage followed by failing blocking compaction: one generation, one summary attempt, no next generation.
4. Exit a child process mid-generation, reopen and resume with retries disabled: unanswered, zero new calls.

These results apply to the pinned runtime and policies, not remote providers. A declined or empty compaction may still allow transmission. Guard input independently. Reopening, submitting and waiting have different scheduling implications: never submit or wait just to show status. Never mark a write replay-safe unless the external effect has its own idempotency mechanism.

Ownership: interactive Pi retains its own session tree. Durable is the only executor of autonomous conversations and children. Rook owns budgets, project approvals, evidence and operator commands. Reference durable submissions by stable ID; do not mirror their transcript into the Pi foreground or restart them from agent_end. Require explicit permission before reactivating interrupted work. Re-run the pilot before each version upgrade.
