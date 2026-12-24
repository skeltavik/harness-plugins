# Todos

The agent tracks multi-step work directly with the native `todo` tool. The live checklist appears above the message field. Click **Todos (done/total)** to collapse or expand it. Completed tasks are struck through; the current task stays visible when collapsed. Long lists scroll independently. The panel disappears when cleared.

Call it directly or from Code Mode with `await tools.todo({})`. The tool reads the current list with no arguments. Pass `items` to replace it with an ordered list of up to 80 entries (`text`, up to 240 characters, and `status`: `pending`, `in_progress`, or `completed`). An empty array clears the list.

Roam stores one Durable document per conversation. It survives compaction and worker restarts. A fork or subagent starts empty. Installing the [repository root](../../README.md#pi-roam) does not import CLI lists.
