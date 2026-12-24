# Codex Compact

Native [Pi Roam](../../README.md#pi-roam) plugin for the **main conversation** using Roam's built-in OpenAI Codex provider with a ChatGPT OAuth sign-in. Install the repository root. No TUI extension, separate login or Goal adapter is needed. Other providers, gateways and subagents use Roam as usual.

## Use

Enabled by default on the supported route. Send a command as its own message:

- `/codex-compact status` (or just `/codex-compact`) reports the current mode, threshold, checkpoint and pending request.
- `/codex-compact threshold 150000` caps the automatic trigger. Minimum 1,024; a very small value can consume extra quota. `/codex-compact threshold auto` restores the default of 90% of the current context window.
- `/codex-compact v2` queues one checkpoint attempt for the next person message. Requires a previous answered exchange. It does not immediately send a maintenance request.
- `/codex-compact off` disables the plugin in this conversation. `/codex-compact on` enables it. Both detach cached checkpoints.
- `/codex-compact reset` detaches checkpoints, clears pending work and unpauses after a rejection, without changing your threshold or enabling a disabled plugin.

These are ordinary Roam messages: the model reports the status, which costs a turn. Set options **before** starting a goal. As with other new messages, sending a command during a goal can interrupt it; use `/goal resume`. Manual compaction stays native.

## What happens

Unlike the [TUI extension](../../pi/codex-compact/), Roam's generation hooks do not expose raw foreground provider events. This version uses Remote V2, **not inline context_management**. It does not replace the provider or intercept credentials.

- Before an eligible request, the worker estimates context using the previous response’s recorded usage and the newer text/image tail. At the threshold (or on a queued V2 request), one separate streamed request compacts the prefix before the latest user exchange. The new question and Goal reminder stay outside it. A checkpoint is reused only when the exact original prefix matches. No new complete prefix means no extra call.
- When Roam selects a range for automatic threshold or overflow compaction, the worker asks for a checkpoint of that range and then a readable handoff (two requests on success). Roam owns the cut, the retained messages and recovery. A matching summary can be exchanged for the checkpoint; the readable version works without the plugin. A failed V2 attempt falls back to native context or summarization, not a second agent loop. A changed route cancels the custom handoff. No action is automatically resubmitted by this plugin.
- Goal owns continuation, accounting and completion. Its state comes from the original entries, not the summary. This plugin adds no round limit, token budget or tool-use requirement. It never executes tools requested by a maintenance response.
- Checkpoints and pending V2 requests are worker-local. A worker restart loses these optimizations, not the original transcript or a committed summary. On/off and threshold commands are reconstructed from person inputs. Reset before switching ChatGPT accounts. No checkpoint is sent to the browser.

Compaction is lossy. Maintenance calls use plan quota; reported usage is recorded in Roam’s model ledger, not the Goal token meter. The context indicator can differ from actual wire usage. A custom threshold is an estimate, not a spending limit, and does not change Roam's own compaction policy.

## Checks

See [Contributing](../../CONTRIBUTING.md#pi-roam). The offline tests use scripted streams, disposable profiles and the shared checkpoint protocol. A live subscription is not needed.
