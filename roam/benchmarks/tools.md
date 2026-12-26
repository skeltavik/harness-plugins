# Direct inventory and compatibility

The default profile preserves all names and parameters. HARNESS_TOOL_PROFILE=compact opts an isolated worker into reduced descriptions and memory tools only while Code Mode is held and enabled. Do not rely on environment flags for granting access; the session and tool checks remain authoritative.

| Tool | Scope | Caller / special behavior |
|---|---|---|
| load_skill, web_search | inherited | model only, no nested route |
| todo | inherited | sequential, replay safe |
| ask_user_question | main | sequential interactive, replay safe |
| auto_learn | main | sequential; confirmations remain direct |
| goal, codex_compact | main | sequential; keep direct controls |
| async_workload | main | job lifecycle, no recursive jobs |
| show_screenshot | main | replay safe, inline receipt |
| render_ui, show_connected_ui | main | replay unsafe, preserve streaming / receipts |
| proton_pass | main | unchanged owner interaction; never scheduled |

No changes to callers, replay, tool grant checks or foreground transactions. The benchmark reports the actual catalog rather than a static token estimate.

## Rollout and rollback

Compatible is the default. In compact mode, keep using auto_learn for status, enable/pause, note changes and inspection, search, language, sweeps, Dreaming and Thoughts switches, and defense_set. For other actions, look up api('skeltavik__memory') and use skeltavik__memory__ACTION with the same applicable fields, omitting action. Example: auto_learn({action:"list",limit:5}) becomes tools.skeltavik__memory__list({limit:5}). Consent remains on the direct tool. Background callers may not schedule either route. Disabling Code Mode restores the full direct schema. Remove HARNESS_TOOL_PROFILE to revert on next worker launch.

## Optimization results

[Before/after measurements and reproduction](optimization.md) compare the following Foundation release to the optimized code. The byte counts below are historical.

## Foundation release evidence

Disposable hosts, Node 26.15.1, Bun 1.4.4, SDK 1.12.0. No paid provider evaluation. Run from roam with
`node --import @earendil-works/pi-roam/v1/testing/register benchmarks/measure.mjs --full`
and repeat with HARNESS_TOOL_PROFILE=compact. At 0, 1 and 3 scripted tool rounds the compatible direct catalog is 19,565 bytes vs 13,421 compact (19,363 original); the fixed total including sections drops 5,831 bytes from baseline. Tool selection quality and provider tokens are not inferred. At 10,000 old + 33 new rows, simulated restart took 2 pages rather than 314 for each reader; at 100,000 + 33, 2 pages, 34 rows and no writes. This measures history scanning, not cold storage latency or the separate objective anchor lookup.

| Scenario | Checked outcome / evidence |
| --- | --- |
| Ordinary restart | goal.test: 256 existing rows, two ordinary responses, no goal. |
| Goal and compaction | goal.test: five tools including one error; four answer receipts before pause and one after resume. Native compaction, restart, exact replay and completion. |
| Dreaming | auto-learn-dream.test: conflicting evidence gives zero recalls, manual edit and approval gives one. Incomplete translation stays pending. Live translation requires an explicitly enabled disposable Mac. |
| Code Mode | profile.test: direct write, nested read, both background routes refused, live disable, one compatible tool, same note. |
| Optional inference | auto-title.test: two controlled concurrent calls, both late results discarded. Separate scripted host and composer tests cover normal chat. |
| Jobs | async-workloads-lifecycle.test: two independent controlled workers; one cancellation, one completion and one wake, no model cost. |
| Upgrade | codex-compact.test: legacy controls, restart, bypass checkpoints and re-enable with same budget and policy. projection.test covers lost writes and missing cursor; goal.test rejects stale write. |
| Installation | Disposable Pi archive smoke tests; minimal, no-memory and full Roam catalogs. Auto-Learn requires Async Workloads; no silent standalone fallback. |

Use HARNESS_CHECKPOINTS=off to bypass persistent projections, HARNESS_METRICS=off to suppress diagnostics, and guard off on deliberate Goal resume. No automatic resume. No all-request budget: tool receipts and optional model usage remain separate. Benchmarks use main-agent catalogs; subagent isolation is tested separately. The Linux-only Pi Async Workloads suite must be checked on Ubuntu, not by weakening its platform checks on macOS.
