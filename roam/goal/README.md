# Goal & Todos

One plugin, two independent tools. Track work without starting a goal. When both are in use, open the footer flag to see the live checklist alongside the objective, milestones and usage. Completing tasks never verifies a milestone or starts, resumes or finishes a goal. Clearing one does not clear the other.

**Upgrading:** Update the repository source, not individual folders. The single switch is now **Goal & Todos** (`bram.goal`). If Goal was off, enable it to use checklists. The old `skeltavik.todos` plugin is no longer needed. Existing goal history and per-conversation lists use their original storage keys; no import is needed.

## Checklist

The agent tracks multi-step work directly with the native `todo` tool. The live checklist appears above the message field. Click **Todos (done/total)** to collapse or expand it. Completed tasks are struck through; the current task stays visible when collapsed. Long lists scroll independently. The panel disappears when cleared.

Call it directly or from Code Mode with `await tools.todo({})`. The tool reads the current list with no arguments. Pass `items` to replace it with an ordered list of up to 80 entries (`text`, up to 240 characters, and `status`: `pending`, `in_progress`, or `completed`). An empty `items` array clears the list. For status changes on existing tasks, pass `updates` with just the affected items (not a full replacement); use the exact, unique text returned by the checklist. All changes in one call are atomic. The direct transcript shows only the changed items and completed/total counts, while the structured result still contains the full list. Unknown or duplicate names are rejected without changing the list. For example:

```js
await tools.todo({updates: [{text: "Run tests", status: "completed"},
  {text: "Verify result", status: "in_progress"}]})
```

Roam stores one Durable document per conversation. It survives compaction and worker restarts. A fork or subagent starts empty. Installing the [repository root](../../README.md#pi-roam) does not import CLI lists.

## Goal

Ask the main agent in plain language: “Keep working until all tests pass, with a total budget of 50,000 tokens.” Ask it to pause, resume, report progress or clear the goal. **Stop** interrupts immediately. Hover over the footer flag for a live read without sending a message. The flag displays elapsed time or used / total tokens.

### Agent tool

The main agent can call `goal` directly or in Code Mode, e.g. `await tools.goal({action: "status"})`. The structured response contains the goal (meter and elapsed milliseconds) or null, and an optional note. For milestone goals, successful start, resume and completion calls show only status and verified/total in the direct transcript.

- `start` replaces the current goal. Supply `objective` and optionally a positive integer `tokens`.
- `status` only reads. `pause` stops automatic continuation; `resume` retains usage and optionally sets a new **total** token threshold.
- `complete` records verified work, `block` records a blocker. Both end automatic continuation. `clear` removes the goal, not the transcript.

### Optional milestones

“Keep working until the release is verified. Use milestones for the build, tests and smoke check, with 50,000 tokens total.”

```js
await tools.goal({action: "start", objective: "Verify the release", tokens: 50000,
  milestones: ["Build succeeds", "Tests pass", "Smoke check passes"]})
// After verifying the build:
await tools.goal({action: "complete", milestone: 1})
```

Only `start` takes a flat, ordered list of 1–20 short labels (up to 120 characters each). Use Todos for detailed steps. Keep the overall acceptance criteria in the objective. After verifying each milestone, call `complete` with its **one-based** number. This advances one step; the last call certifies the whole objective too. Missing, stale or out-of-order numbers do not advance. For these goals a legacy `Goal: complete` text marker pauses rather than skipping verification. Block, pause and resume retain progress and usage. Start replaces both.

The footer shows verified/total. Open the flag for the list and reported main-answer tokens per milestone (differences between completion readings, not separate budgets). Only the current number, total and label are added to the reminder and meter, not the whole list. The original start call remains in conversation history. No extra planning model, continuation loop or polling. Goals without milestones still use plain `complete`.

## Runtime

Starting or resuming requires a person-initiated run in the main conversation. The agent should do so only when asked. New person messages interrupt autonomous work; asking for a report is still a new message. A stopped or interrupted run never restarts on its own.

Durable's beforeRequest and onYield hooks remind the agent and continue the active goal. Completion is an agent report, not independent verification. Final answers ending in `Goal: complete` or `Goal: blocked` also stop the loop for compatibility. **By default there is no token or round limit, even across consecutive answers without tool calls.** This can incur ongoing costs.

An explicitly chosen budget is a **soft limit on automatic continuation**, not a spending cap. The meter counts recorded main-assistant usage while active, including cache tokens, not separate subagent, compaction, or auxiliary requests. Ongoing requests and tool rounds can exceed it. No model calls are made for the meter.

State is reconstructed from typed control entries in the conversation log. Pre-upgrade person commands are read only up to the persisted migration boundary. New slash text has no special meaning. A cold read searches back to the most recent start, clear or context reset. Compaction alone does not clear a goal.

## Development

Install the [repository root](../../README.md#pi-roam) as the plugin source. If you already installed `bram.goal` from a standalone folder, use only one source to avoid duplicate registrations. See [Contributing](../../CONTRIBUTING.md#pi-roam) for the checks. The tests use isolated Roam workers with a scripted provider.

### Optional progress guard

Set `guard` on start/resume: `off` (default for new goals), `warn` or `pause`. Warning after two identical final answers or three matching single-tool errors; pause at three answers or five failed attempts. Six answers without fresh results are only a warning. A normal successful result resets the streak; changing a checklist alone is not progress. The tool boundary is after **all** tools of a round settle, never halfway through a call. A pending question or running job is not polled. This heuristic does not determine correctness or stop every loop. Resume resets the streak but retains spend; explicitly resume with guard off to stop monitoring.

Goal and Compact keep separate disposable conversation projections. A first read may scan history. Controls and checkpoints after 128 entries bound subsequent work. Set HARNESS_CHECKPOINTS=off (or HARNESS_PROJECTIONS=off) before worker startup to bypass persistent projections. Nothing schedules work at startup.

### Usage coverage
The optional token budget counts reported main assistant entries while active. Tool result receipts are separate; an absent receipt is not a measured zero. The meter shows overshoot and missing reports. There is no reservation or hard spending cap. The SDK's session usage includes children and maintenance but does not bind each attempt to a Goal. Do not add it to the meter. No all-request enforcement, currency estimate or inference from concurrent tasks.
