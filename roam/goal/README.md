# Goal

Native Pi Roam plugin inspired by [pi-goal](https://www.npmjs.com/package/pi-goal). No CLI extension or external service required.

In the main conversation, type:

- `/goal Run the tests and fix the failing cases` — set or replace the goal and begin.
- `/goal --tokens 50k Review the migration` — optionally set a total token threshold. Supports `k` and `m` suffixes. The old `--budget` spelling still works.
- `/goal status` or `/goal` — request a summary. For a live read without sending a message, hover over or click the flag in the composer footer. Without a budget it shows elapsed time, excluding pauses between runs. With a budget it shows used / total tokens.
- `/goal pause` — pause when the input reaches the agent. Use **Stop** to interrupt immediately.
- `/goal resume` — explicitly re-arm an unfinished goal with the remaining budget.
- `/goal resume --tokens 750k` — set a new total threshold and re-arm. This does not reset usage.
- `/goal clear` — remove the tracked goal, not the transcript.

## Runtime

Only direct person messages in the session's main conversation can arm the loop. Each command is an ordinary input and can cost a model turn. Queued messages take precedence over automatic continuation. Other messages (including status) interrupt automatic work; resume explicitly. No scheduling while idle. Subagents have no loop of their own.

The worker uses Durable's beforeRequest and onYield hooks. It asks for evidence and a final line of `Goal: complete` or `Goal: blocked`. These are model reports, not an independent verification. An unmarked final answer may trigger another turn. **By default there is no token or round limit, even across consecutive answers without tool calls.** This can incur ongoing costs until you stop the run, the model reports completion or a blocker, or another interruption occurs. A failed or interrupted run never starts another one automatically.

An explicitly chosen budget is a **soft limit on automatic continuation**, not a spending cap. The meter counts recorded main-assistant usage while active, including cache tokens, not separate subagent, compaction, or auxiliary requests. Ongoing requests and tool rounds can exceed it. No model calls are made for the meter.

State is reconstructed from the conversation log, never from embedded sender text or tool outputs. A cold read searches back to the most recent start, clear or context reset. Compaction alone does not clear a goal.

## Development

Install the [repository root](../../README.md#pi-roam) as the plugin source. If you already installed `bram.goal` from a standalone folder, use only one source to avoid duplicate registrations. See [Contributing](../../CONTRIBUTING.md#pi-roam) for the checks. The tests use isolated Roam workers with a scripted provider.
