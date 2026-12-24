# Todos

Ask the agent to track its work as todos. The live checklist appears above the message field. Click **Todos (done/total)** to collapse or expand it. Completed tasks are struck through; the current task stays visible when collapsed. Long lists scroll independently. The panel disappears when cleared.

Sending `/todos` requests a status report in chat. This is a regular model turn, so it can interrupt a running Goal. Read the panel instead to avoid interrupting it.

The `todo` tool reads the current list with no arguments. Pass `items` to replace it with an ordered list of up to 80 entries (`text`, up to 240 characters, and `status`: `pending`, `in_progress`, or `completed`). An empty array clears the list.

Roam stores one Durable document per conversation. It survives compaction and worker restarts. A fork or subagent starts empty. Installing the [repository root](../../README.md#pi-roam) does not import CLI lists.
