## [0.4.0]

- Enable automatic Remote V2 checkpoints and handoffs for Roam subagents. Isolate concurrent requests, failures and caches per conversation while sharing the main agent's settings.

## [0.3.0]

- Report the committed Roam Summary ID and trigger. Verify Remote V2 handoffs by ID across worker restarts, including background writes.

## [0.2.0]

- Manage Remote V2 with the native `codex_compact` tool. Preserve existing choices and remove slash commands.

## [0.1.0]

- Add native Remote V2 checkpoint replay and automatic handoffs to Roam, preserving Goal's independent continuation and completion handling.
