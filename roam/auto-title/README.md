# Auto Title

In **Your settings → Preferences → Sessions → Auto Title**, choose **Session model**. This per-person preference is **off by default**. No command, open tab or extra account is required.

After the first successful reply in a new main conversation, Auto Title asks the same model for a short title in the opening message's language. It runs in the background. Opening old sessions, later replies and subagents don't trigger requests. A skipped or failed attempt leaves Roam's ordinary name in place.

## Privacy and limits

- Up to **one additional billable request** per eligible session. Only the opening author's opt-in counts; they need Read, Send and workspace Rename. No fallback model or retries.
- Only the first 1,000 characters of the author's own opening text after best-effort credential redaction go to the model. No chat digest, attachments, mention expansions, assistant output or tool results. Ordinary text can still contain sensitive information. The title is visible wherever the session name is shown.
- The worker must observe a name change to Roam's exact first-message name. A manual name, missing transition (e.g. worker restart), model change, timeout or invalid reply can skip naming. The server watches for renames and rechecks immediately before writing as the author. SDK 1.10–1.11 exposes neither a name-origin flag nor an atomic conditional rename. An identical manual rename is indistinguishable and a simultaneous change in the final check/write window can race.
- Install the whole repository: model budgets and redaction are shared with Next Prompt.
