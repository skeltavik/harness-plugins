# Rook — one harness for Pi

**Status:** implementation plan, not an installation. **Product:** Rook. **Working directory:** `~/Projects/rook-harness`. **Initial target:** macOS, Pi 1.10.0, Node 26, `openai-codex/gpt-6.3-astra`. Other providers retain a text-based recovery path without Codex checkpoints.

## 1. Decision and scope

Build Rook as one installable Pi package with one entry point, one configuration, one scheduler and one context pipeline. Internal modules are independently testable but do not register themselves as separate Pi extensions. Pi owns authentication, provider transport, the base agent loop, standard tools, session trees and TUI primitives. Rook owns autonomous follow-ups, task state, context policy, delegation and recovery. No Pi fork, custom model client or separate daemon in v1.

**First release:** a safe solo run with a goal, a task, a real Pi compaction boundary and a demonstrated stop when recovery fails. Workers and a dashboard are not prerequisites. **End state:** a project can resume after a crash or in a new session with evidence for each task, without depending on an ever-growing conversation.

**Key limitation:** one extension does not imply full control of Pi. Rook can decide whether *Rook* schedules more work. Pi may still process tools, queued messages or recovery requests independently. Test what can be stopped before transmission. If the extension API cannot enforce the required limits, put a thin Pi SDK host around the same kernel. Do not patch private Pi methods or assume throwing from an extension hook prevents transmission.

## 2. Architecture

```text
Pi ↔ src/pi/adapter.ts                     sole owner of Pi hooks
           │ events ↓   ↑ decisions
     src/kernel/                            state, budgets, scheduling, recovery
       ├── work/                            goals, tasks, evidence, progress
       ├── context/                         projection, sizing, handoff, compaction
       │     └── providers/codex/           optional inline and V2 adapter
       ├── workers/                         Pi SDK sessions, worktrees, results
       ├── policy/                          Guardian, permissions, approvals
       ├── knowledge/                       memory, skills, research
       ├── storage/                         SQLite, artifacts, migrations
       └── ui/                              commands, questions, status, diagnostics
```

- The kernel implements `decide(state, event) → {state, actions}`. Test it without Pi, a network or a real clock. The adapter executes actions. Individual modules cannot directly call `pi.sendMessage`, `ctx.compact` or launch workers.
- Give each action a unique ID scoped to project, session, branch, run and step. Repeated events must not schedule duplicate continuations, workers or integrations. Inspect an interrupted write with an unknown outcome before retrying it.
- **Decision priority:** user stop → permissions and budgets → failure and recovery → new user input → task evidence → scheduling. A notification or dashboard cannot start a turn. Treat worker output as data, not a user instruction.
- A project run can span multiple Pi conversations. A fork gets independent branch state, no automatic continuation and no inherited write lease.

### Pi lifecycle contract

| Pi event | Rook action | Forbidden behavior |
|---|---|---|
| `session_start`, switch, tree, reload | Load scope and versions, reconcile outstanding actions, show interrupted work as paused | Automatically resume an old goal |
| `before_agent_start`, `context_with_system` | Apply versioned tool selection, skills, system updates and notice formatting | Silently rewrite the original session |
| `before_provider_request` | Measure provider input, apply verified checkpoints, distinguish foreground and maintenance calls | Treat unbounded full-history replay as a safe fallback |
| `provider_stream_event`, `turn_end` | Record stream completion, usage, stop reason, tool results and checkpoint candidate; preserve prior boundary entries | Count incomplete output as success |
| `session_before_compact` | Choose one recovery path; respect Pi’s cut, edits and tool pairs | Start recursive compaction |
| `session_compact`, `session_compact_failed` | Confirm a persisted boundary or record failure and block autonomous continuation | Treat a prepared but uncommitted summary as success |
| `agent_end` | Observe only; Pi may still recover | Queue another goal prompt |
| `agent_before_settle` | After Pi recovery, propose at most one Rook continuation if state, stop reason, budget, progress and queue allow it | Displace pending user input or loop after failure |
| `agent_settled` | Record aborts and update leases and UI; test aborts that skip `agent_before_settle` | Restart work |

### Context and compaction

1. Track last provider usage, Pi’s projected token estimate, expected output allowance, raw history size and post-checkpoint size separately. Show source and age. A provider using WebSocket continuation may transmit less than the full request payload.
2. Bound new large tool results before they accumulate in model context. Where supported, save originals in local storage with type, size, provenance and access controls. Return previews and selective `read_artifact` access. Never rewrite historical JSONL records. Test what Pi still persists.
3. Use one pure projection function for skills, hidden tools, system updates and worker notices. Verify the provider-rendered prefix against what the foreground request actually used. Record projection version, model, provider, non-secret account scope, branch, digest and boundary. Do not duplicate another extension’s private transformation logic in a second code path.
4. Compute legacy v1 prefix hashes incrementally, preserving JSON array delimiters and item encoding. Bound individual items before serialization. Measure CPU and peak memory: incremental hashing fixes the string limit, not unbounded history. Create a **real Pi boundary** with a readable handoff and recent tool pairs before the session becomes too large.
5. Start with bounded text handoffs covering the goal, constraints, decisions, files, tests, open tasks and next action. Add optional Codex inline and Remote V2 support for the supported OAuth route later. Inline checkpoints accelerate replay; they do not replace durable text boundaries. Keep manual `/compact` available.
6. On prefix mismatch, account change or incomplete output, never replay an unverified checkpoint. Use the last valid text boundary or summarize bounded chunks. Reserve room for system instructions, tools, output and safety margin. If no safe path exists, pause with a reason and a next step. Allow Pi’s native summarizer only when its input also fits.
7. **Initial test values, not production defaults:** request maintenance at 75% of the effective window or 64 MiB of projected JSON, whichever comes first. Do not start another autonomous step if fewer than 8,192 output tokens plus a safety margin remain. Adjust by model and test large tool batches. Promise a hard pre-send limit only after the transport test passes.

### Autonomy and recovery

- States: `idle → running → verifying → completed`, with `waiting_user`, `waiting_workers`, `compacting`, `recovering`, `paused`, `blocked` and `cancelled` as alternate states. `paused` and `blocked` require explicit resumption after checks. `/rook stop` also cancels Rook-owned background work.
- On `length` or overflow, let Pi perform its bounded recovery. Never add a parallel Rook retry. Pause on failed compaction, repeated truncation or deterministic `Bad Request`. Never continue automatically after `aborted`. Defer transient transport failures to Pi’s retry policy first.
- Track attempts, elapsed time and repeated failures even when reported token usage is zero. Start with a limit of three autonomous follow-ups without measurable progress. Evidence can include a new test result, relevant diff or completed dependency, not just generated text. Every autonomous run has explicit time, action and worker limits. User budgets cover parent and children together.
- Persist the full objective once. Send only the current task, changes and missing evidence on subsequent steps. A goal completes only after all required checks pass or the user explicitly accepts an exception.

### State ownership and persistence

| Data | Source of truth | Recovery rule |
|---|---|---|
| Conversation, edits, branches, compaction boundaries | Pi session | Never migrate in place; reference session and entry IDs |
| Project, goal, tasks, dependencies, evidence | SQLite in the selected Rook profile | Transactions, schema versions and tested migrations |
| Runs, pending actions, workers, leases, budgets | SQLite with one writer per project | Reconcile against Pi and the workspace after a crash; pause unknown outcomes |
| Large outputs, patches, test reports | Private per-project artifact store | Checksums, retention and quotas; never remove active references |
| Settings and diagnostics | Versioned configuration and rotating logs | No prompts, credentials, checkpoint content or raw tool outputs in logs |

Pi and SQLite do not share a transaction. Record intent, execute, then confirm with the actual Pi entry ID. Test crashes between all three steps. Keep private local state outside the repository. Restore a database only with a compatible schema version. Never copy OAuth credentials into Rook.

## 3. Delivery sequence and acceptance gates

Each row is a separately reviewable change. Do not enable autonomous writes before permission and recovery tests pass.

| Step | Deliverable | Acceptance gate |
|---|---|---|
| R01 — Test environment | Clean temporary `--agent-dir`, empty test workspace, explicit resource list, local fake provider and event recorder. Record Pi and plugin versions. | No active profile, real credentials, outbound network or auto-loaded project extensions. One command reproduces the failure scenario with synthetic data. |
| R02 — Pi contract | Trace success, tool batches, errors, `length`, Escape, queues, reload and compaction. Test pre-send cancellation and safe context boundaries. | Count actual requests at the fake provider. Record the decision: extension alone or thin SDK host. Keep autonomy disabled if reliable stopping is unavailable. |
| R03 — Kernel and safe stop | Reducer, action IDs, SQLite, `/rook status`, `/rook pause`, `/rook resume`, `/rook stop`, basic configuration and Guardian policy. | Duplicate events cannot duplicate work. Escape, reload and crash do not silently resume. Nested tool permissions are enforced. |
| R04 — Context foundation | Dynamic Context, shared projection, sizing, artifacts, bounded text summaries and a real Pi boundary. | The next request becomes smaller, including after reload without the Codex adapter. No uncontrolled request when fallback exceeds budget. |
| R05 — Solo autonomy | One goal, task graph, evidence, progress checks, budgets and recovery. A basic interactive question can block a run. | A goal with two dependent tasks survives compaction and restart. Failed checks prevent completion. The incident in §5 produces zero Rook follow-ups after terminal failure. |
| R06 — Codex adapter | Incremental v1 digest, inline replay, V2, text handoff and version compatibility. Independently switchable. | Existing regressions plus large prefixes, changed tools and worker notices pass. Reject wrong prefix, branch or model. R05 still works with the adapter off. |
| R07 — Read-only workers | One Pi SDK session per worker, separate context, deadlines and restricted tools. Begin with two parallel readers and no recursive delegation. | Results return exactly once as structured evidence. No context leakage. Pause, cancellation, timeout and crash cannot trigger uncontrolled continuation. |
| R08 — Writing workers | Separate Git worktrees, pinned base commits, file claims, patch review, verification and explicit integration. | Conflicting patches never merge automatically. No main workspace changes without approval. Use read-only mode outside Git or when permissions cannot be enforced. |
| R09 — User workflows | Full questions, memory, skills, research, suggestions, footer, worker overview and diagnostics. | Each feature passes its §4 compatibility check and can be disabled without breaking scheduling or recovery. |
| R10 — Cutover | Import preview, profile comparison, soak test, rollback rehearsal, documentation and pinned versions. | A 24-hour synthetic run shows bounded active context and no duplicate tasks. A second isolated profile can restore the previous setup. Live tests require permission. |

**Releases:** R01–R05 = safe solo alpha. R06–R07 = beta with Codex and read-only workers. R08–R10 = daily-use candidate. R06 and R07 can be reviewed independently after R05. R08 requires both and the policy tests. Estimate delivery time after R02; Pi’s actual control boundaries are the largest unknown.

## 4. Component migration map

| Current component | Rook module | Migration and verification |
|---|---|---|
| `pi-goal` | `work/goals` | Reimplement. Import objective and budget as paused, without old continuation prompts. Test proof of completion and explicit resume. |
| `rpiv-todo` | `work/tasks` | Reimplement. Preserve ordering, status and dependencies. No orphaned tasks after restart. |
| `pi-subagents` | `workers` | Reimplement with the Pi SDK. Test delegation, cancellation, results, shared budgets and worktree conflicts. Inventory specialist features before retiring the plugin. |
| `rpiv-ask-user-question` | `ui/questions` | Reimplement single and multiple choice, free text, preview and cancellation. Without a TUI, enter `waiting_user`; never infer an answer. |
| `dynamic-context.ts` | `context/loadout` | Migrate existing selection logic. Test hidden declarations, skill indexing and nested tool permissions separately. |
| `codex-compact` | `context` + `providers/codex` | Retain protocol knowledge and tests; redesign storage and lifecycle. Read legacy checkpoints only after verification. |
| `pi-context-view`, Nerd Footer | `ui/status` | One data source for operator and scheduler. Show last valid usage, estimates, sizes, boundary, workers and pause reason. |
| Pi Guardian | `policy` | Migrate decision rules and regressions before enabling writes. Child permissions cannot exceed parent permissions. Missing approval means no execution. |
| Auto-Learn | `knowledge/memory` | Start with read-only preview of existing knowledge. Learning is opt-in. Preserve approval, provenance and project isolation. |
| Next Prompt | `ui/suggestions` | Suggestions are editable and never send themselves. No suggestion requests during recovery. |
| `pi-web-search` and custom Codex Web Search | `knowledge/research` | One `web_search` tool. Select one permitted backend per profile. No external query without policy approval. Never register both alternatives. |
| `daybreak.ts` | `providers/codex` | Optional explicit provider setting. Verify support; do not change input, checkpoints or access rights. |

Preserve familiar tool names where possible. Offer `/goal`, `/context` and `/codex-compact` aliases only when the old owner is absent. Detect duplicate registrations and explain the conflict in `/rook doctor`. Do not claim parity until the commands, tools, shortcuts and data formats actually in use are checked off for each plugin. Reimplement third-party behavior from public contracts and observed behavior; check licenses before reusing code.

## 5. Required regression tests

- **December 20 incident:** keep the historical failure simulator separate from the closed-loop Rook test. After a successful turn, return `incomplete.max_output_tokens`, fail recovery and make the rest of the historical sequence available: 249 empty responses in total, then 564 `Bad Request` responses. Rook must not consume the sequence. Assert zero Rook continuations after terminal failure, no additional goal prompt, one visible pause reason and correct state after restart. Also test a direct `Bad Request` without prior truncation.
- **Large input:** generate repeated image blocks exceeding 536,870,888 JSON code units without building the entire fixture as a single string. Measure peak memory and elapsed time. No `Invalid string length` and no transmission of unbounded raw history. Run small fixtures per change and the oversized fixture in a separate stress suite.
- **Projection:** test hidden tools, mid-run tool changes, nine worker notices, edits, split turns, multiple checkpoints and tool-call/result pairs. Optional local reference test on a read-only copy of session `01a28dcf…`: reproduce all 38 legacy v1 prefix hashes; reject an intentionally changed prefix. No real session in Git or CI.
- **Recovery:** simulate invalid V2, empty handoff, oversized summaries, disk exhaustion, network loss, duplicate completion and crashes around each storage boundary. After restart, no duplicate task or silent write.
- **Autonomy:** new user input during compaction, Escape during worker launch, stalled tasks, zero usage, expired leases and concurrent sessions. A worker failure must not automatically repeat the parent task.
- **Security:** cover nested tools, shell access, external research, cross-project data and worker messages requesting extra privileges. A Git worktree is not a sandbox. No unattended write-capable shell unless its permissions are demonstrably bounded.

## 6. Cutover and rollback

1. **Baseline:** treat `~/.pi/agent` and existing plugin checkouts as read-only sources. They are not at the same commit. Record the source, version and tests for each migrated module. No `git reset`, update or installation in the current profile.
2. **Isolated profile:** load only Rook in a clean workspace with controlled project resources. Start with synthetic conversations and a fake provider. Keep real accounts out of tests. Check available disk space before generating large fixtures.
3. **Trial:** compare old and new behavior using the same recorded events, never two active schedulers in one session. Compare steps, context size, permissions, estimated costs and recovery. Live provider trials are opt-in, bounded and use harmless test data.
4. **Import:** preview goals, tasks, settings and knowledge. Import only selected records. Start a new conversation with a brief readable handoff; old sessions remain intact. Do not automatically import unconfirmed actions, running workers or provider secrets.
5. **Switch:** launch through a separate profile first. Keep previous packages installed. On regression, pause Rook, stop workers, preserve unmerged patches, switch back to the prior profile and resume only after verification. Rehearse this before the first production run.

## 7. First work package

Start with **R01 + R02**, not by copying every plugin. Deliver `src/pi/adapter.ts`, `tests/fake-provider/`, `tests/lifecycle/`, `tests/fixtures/incident-20-dec/` and `docs/adr/001-pi-boundary.md`. Demonstrate a normal turn, successful recovery, failed recovery and Escape. For each, report event order, requests that actually reached the fake provider and who initiated each continuation. Use those measurements to decide whether the SDK host is necessary.
