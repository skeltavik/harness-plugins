# Goal

Ask the main agent in plain language: “Keep working until all tests pass, with a total budget of 50,000 tokens.” Ask it to pause, resume, report progress or clear the goal. **Stop** interrupts immediately. Hover over the footer flag for a live read without sending a message. The flag displays elapsed time or used / total tokens.

## Agent tool

The main agent can call `goal` directly or in Code Mode, e.g. `await tools.goal({action: "status"})`. The structured response contains the goal (meter and elapsed milliseconds) or null, and an optional note. For milestone goals, successful start, resume and completion calls show only status and verified/total in the direct transcript.

- `start` replaces the current goal. Supply `objective` and optionally a positive integer `tokens`.
- `status` only reads. `pause` stops automatic continuation; `resume` retains usage and optionally sets a new **total** token threshold.
- `complete` records verified work, `block` records a blocker. Both end automatic continuation. `clear` removes the goal, not the transcript.

## Optional milestones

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
