# Codex Compact

Native [Pi Roam](../../README.md#pi-roam) plugin for the **main conversation and subagents** using Roam's built-in OpenAI Codex provider with a ChatGPT OAuth sign-in. Install the repository root. No TUI extension, separate login or Goal adapter is needed. Other providers and gateways use Roam as usual.

## Use

Enabled by default on the supported route. Ask the main agent in plain language to check the status, change a setting or request a checkpoint. It calls `codex_compact` directly or from Code Mode, e.g. `await tools.codex_compact({action: "status"})`.

- `status` reports availability, settings, effective threshold, checkpoint and queued request. It also checks the latest committed summary since the last conversation reset, if any. Pass `summaryId` with `status` to check a specific **Summary #** in this conversation.
- `threshold` takes `tokens`: an integer of at least 1,024 or `"auto"` for 90% of the current context window. A lower trigger can increase quota use.
- `v2` queues one checkpoint attempt for the next eligible provider request, possibly in the same turn. It needs a previous complete exchange. Check `nextV2` and the subsequent status; queuing is not a successful checkpoint.
- `off` and `on` disable or enable this plugin and detach cached checkpoints.
- `reset` detaches checkpoints, clears pending work and unpauses after a rejection without changing the configured threshold or enabling a disabled plugin.

Tool calls do not submit new person messages or pause a running goal. A new message from a person still interrupts Goal. Roam’s own manual compaction stays native.

## Subagents

Fresh and forked subagents follow the main conversation's on/off setting, threshold and reset. Each uses its own selected model and OAuth account, context window, checkpoint, summary boundary and failure state. Parallel agents never share checkpoints, even with identical prefixes. Maintenance counts against the selected account's quota and is recorded on the conversation that used it.

Only the main agent has the control tool. `status` and a queued `v2` apply to main alone. A subagent working on its first task may not yet have a complete exchange for a foreground checkpoint; Roam's automatic threshold and overflow cuts can still use V2 during that task. Manual compaction stays native.

## Checking a summary

Ask “Was Summary #3758 made by Codex Compact?” or call `await tools.codex_compact({action: "status", summaryId: 3758})`. The lookup uses local records, not a new model request.

- `summaryId` is the number on Roam’s Summary tab. `summaryReason` is `threshold`, `overflow` or `manual`.
- `summarySource: "codex-v2"` means the exact handoff and the completed task’s entry or settled background write match that ID. `"unverified"` means there is no such proof, **not** that native fallback is confirmed. This includes summaries from before version 0.3.0. Manual compaction skips this plugin.
- `last` and `checkpoint` still describe current worker activity, not the queried summary. A foreground checkpoint alone has no Summary ID. The verification record survives worker restarts and plugin resets; it stores only a fingerprint and task IDs, not summary text or checkpoints.

## What happens

Unlike the [TUI extension](../../pi/codex-compact/), Roam's generation hooks do not expose raw foreground provider events. This version uses Remote V2, **not inline context_management**. It does not replace the provider or intercept credentials.

- Before an eligible request, the worker estimates context using the previous response’s recorded usage and the newer text/image tail. At the threshold (or on a queued V2 request), one separate streamed request compacts the prefix before the latest user exchange. The new question and Goal reminder stay outside it. A checkpoint is reused only when the exact original prefix matches. No new complete prefix means no extra call.
- When Roam selects a range for automatic threshold or overflow compaction, the worker asks for a checkpoint of that range and then a readable handoff (two requests on success). Roam owns the cut, the retained messages and recovery. A matching summary can be exchanged for the checkpoint; the readable version works without the plugin. A failed V2 attempt falls back to native context or summarization, not a second agent loop. A changed route cancels the custom handoff. No action is automatically resubmitted by this plugin.
- Goal owns continuation, accounting and completion. Its state comes from the original entries, not the summary. This plugin adds no round limit, token budget or tool-use requirement. It never executes tools requested by a maintenance response.
- Checkpoints and pending V2 requests are worker-local. A worker restart loses these optimizations, not the original transcript or a committed summary. On/off and threshold choices are reconstructed from typed control entries. Previous person commands are migrated up to a persisted cutoff; new slash text is not parsed. Reset before switching ChatGPT accounts. No checkpoint is sent to the browser.

Compaction is lossy. Maintenance calls use plan quota; reported usage is recorded in Roam’s model ledger, not the Goal token meter. The context indicator can differ from actual wire usage. A custom threshold is an estimate, not a spending limit, and does not change Roam's own compaction policy.

## Checks

See [Contributing](../../CONTRIBUTING.md#pi-roam). The offline tests use scripted streams, disposable profiles and the shared checkpoint protocol. A live subscription is not needed.
