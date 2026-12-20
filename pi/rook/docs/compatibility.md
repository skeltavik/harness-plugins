# Migration inventory

This is a compatibility checklist, **not** a recommendation to remove any existing installation. The replacement is selected only by the migration branch's root package. The user requested agent calls rather than slash aliases. Old command names below identify behavior to compare, not steps to perform.

## Sources

The six external versions below are from package manifests; capabilities are from their packaged READMEs. All six declare MIT. Only public behavior and interchange formats are compared. Rook does not load their code, agent directories, prompts, permission grants or background runners. A published capability does not establish that a specific user used it.

Repository modules are identified by their source directories at baseline `7d250418d7212b9c96ef99b9e41a12f2055ac830`. Their standalone tests still run. The root extension composes Guardian, Nerd Footer, Next Prompt, Auto-Learn and optional Codex Web Search internally. Codex Compact supplies protocol helpers only. See the [acceptance matrix](acceptance.md) for the corresponding checks. Unversioned personal Daybreak and Dynamic Context extensions are not installed as test inputs.

| External package | Agent path and checked behavior | Not interchangeable |
| --- | --- | --- |
| `pi-goal` 0.1.7 | `rook` goal, status, pause, resume, stop; authorized task evidence replaces goal completion. Migration tests restore objective and token use; incident tests check request counts. | No old create/get/update aliases, prompt-writing skill, erase operation, separate statusbar switch or automatic foreground continuation. Stop preserves evidence. |
| `@juicesharp/rpiv-todo` 2.16.0 | `todo` list/add; `rook` add/accept/reject/import. Preserves imported order, dependency edges and recorded status. Reopens on disk with dependency and evidence checks. | Not a drop-in update/delete/clear API. No localized collapsible overlay, Ctrl+Shift+T or overlay settings. Projects can explicitly link across sessions. |
| `@juicesharp/rpiv-ask-user-question` 2.16.0 | `ask_user_question`: 1–4 questions, 2–4 described choices, optional inline previews, multi-select and custom text. Workflow tests exercise cancellation without partial submission; no UI means wait rather than infer. | Sequential Pi dialogs, not a tabbed review panel. No separate notes editor, Ctrl+] collapse or Markdown side pane. Native RPC/ACP rendering not verified. |
| `pi-context-view` 0.9.0 | `rook` context, status, workers and footer settings expose diagnostics; tests distinguish values reported by the provider from measured history. | No injection browser, zoomable usage map or map configuration. Not a complete cost ledger. |
| `pi-web-search` 1.7.0 | A single opt-in `web_search` from the repository's Codex implementation. Search approval tested before authentication. | No automatic provider selection, URL context tool or fallback to another credential. No live verification. |
| `pi-subagents` 0.90.0 | See below. | No compatibility loader or background process. |

## Specialist and workflow inventory

| Previous contract | Rook behavior | Boundary |
| --- | --- | --- |
| scout, reviewer, oracle | `review` starts two isolated readers: correctness and test coverage. `run` can inspect an explicitly selected source set. | No repository discovery or arbitrary role/model profiles. `read_source` exposes the first 12,000 characters per snapshot, not an unrestricted filesystem. |
| researcher, evidence-auditor | Parent can request approved research separately, then select evidence for review. | Children cannot search the web or borrow parent credentials. There is no automated fact-auditing workflow. |
| worker | `propose` stages a single-file replacement in a detached worktree. `diff`, `integrate` and `discard` are separate calls. | No shell or independent merge. The parent must inspect uncertain Git outcomes. |
| delegate, council, saved chains and review loops | A task can depend on accepted prerequisites. One job or one reviewer pair per explicit action. | No recursive, detached, scripted or model-based council runs. No automatic review loop, intercom, watchdog or model profile imports. |
| fleet, async wait, steer, transcripts | `workers` lists receipts; `report` reads a bounded result. Pause and stop propagate cancellation. | No live child transcript, steering, resuming a detached child or fleet shortcuts. |
| activation and authorization | One typed `rook` tool. Work requires approval, shared budgets and a workspace lease; no delegated shell. | Numeric defaults and lifetime semantics differ from the legacy spawn cap. No `subagents_enable` or `subagent` registration. |

Evidence: `tests/workers.test.mjs`, `tests/reconciliation.test.mjs`, `tests/agent.test.mjs` and `tests/stress/crash.mjs`. These tests check resource isolation, review barriers, cancellation, budgets and selected crash windows. They do not execute external specialists.

## Settings and cutover checks

1. In a separate profile ask the agent to read `modules`, then `settings` for guardian, footer, suggestions and memory. Disabled components return unavailable. A module switch is session-only and cannot override Pi's tool allowlist. It is not consent for memory capture, predictions or external research.
2. Compare the output before applying individual changes. Never bulk-import an old profile or permissions. Legacy knowledge dry-run is approval-gated and reports only row disposition. The hot fixture checks ready vs foreign rows, zero staging, unmodified export, and refusal of both Auto-Learn directory overrides.
3. Before retiring a legacy feature, check the missing surfaces above against the actual workflow in a separate approved trial. Keep the old profile for rollback. Never load two schedulers on one conversation.
