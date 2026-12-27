# Efficiency

A Pi Roam plugin with two workspace switches and one personal preference. It does not change the provider, compaction policy, global tool scheduler or other plugins. No service, background jobs, added model requests, persistent result cache or draft log.

See [the reproducible comparison](../benchmarks/efficiency.md) for when to prefer a plain read, a custom filter or a scan.

## Use

Install the whole repository from its root with `pi-roam plugin install "$PWD"` and apply on the Plugins page. Keep the checkout in place. If already installed, update the source and apply the pending change. No TUI installation is needed.

- **Settings → Agent tools → Efficiency**: independently switch duplicate references and batch inspection on or off. Both start on. Override by workspace or hide the thing to remove both features. Normal tools continue to work.
- **Your settings → Preferences → Composer → Suggest a lighter model setting**: off by default. When enabled, a lightning button appears for supported short drafts in the idle main conversation. Inspect the proposal and cancel or confirm. A confirmed change affects this conversation **and the session default** until you change it back in the picker. It is not a one-message override. Wait for the picker to reflect the change before sending; choosing and sending are separate operations. No text is sent by this button.

### Context

In the copy sent to the model, a later identical body can reference the first verbatim copy in that request. For overlapping text, keep the first matching line and reference the exact repeated range by relative tool result and output line numbers (one-based, after any Code Mode timing header). Only whole matching lines from an unmodified result of the same tool qualify. New or changed lines remain. Never follows a reference to another reference. Appending results does not change earlier messages. Compaction, edits or a changed switch cause a fresh projection, never reuse of an old pointer.

Only successful `read`, `bash` and recognized Code Mode text inspections qualify. No stored message, call ID, image, failure, signed content, user instruction or model response is rewritten. It never suppresses a call. Native compaction and history use the original transcript. For workflows requiring literal repeated output at each call site, switch folding off.

Bounds: text bodies of at least 1024 UTF-16 units; at most 128 indexed bodies and 8192 line anchors per user/system segment. Partial matching considers bodies up to 65536 units and 2048 lines, and at most eight substitutions per body. A match needs at least three lines and about 512 repeated units beyond the anchor. Timing headers and continuation notices are not shared. The index is discarded after every request.

### Output and execution

In Code Mode discover `api("bram__efficiency__tools__scan")`, then for example:

```js
return await tools.bram__efficiency__tools__scan({
  files: [{ path: "/project/a.ts" }, { path: "/project/b.ts", offset: 51, limit: 200 }],
  find: "export function"
})
```

One to eight independent text ranges, at most three in flight per scan, in input order. Exact ranges share a read within this call only. This is not a consistent snapshot of changing files. Each goes through the agent's existing nested `read`, its environment, switches, gates and native limits. No shell, writes or automatic retries. A denied or missing file is not an empty match. An interrupted scan does not resume automatically.

Without `find`, preview the beginning and end. With it, look for a case-sensitive literal within **the returned read window** (at most 2000 lines per range), not the whole file. Results are numbered excerpts (up to 40 lines and 2400 UTF-16 units per row, before notes and serialization). Check `status`, `notes`, `scanned`, `matches` when filtering, omitted line count and clipped line count. Diagnostics are also bounded. Use ordinary `read` with offset/limit for authoritative text, continuation, images, mandatory instructions and exact edits. For one short file prefer `read`. For already batched or complex filtering, use normal Code Mode. No new direct tool schema.

### Model advice

Local, deterministic NL/EN patterns, not a quality model. Only bare arithmetic, inline translation and spelling requests qualify. No attachments or model calls. Existing conversations need a measured, small last request; heavy reasoning can drop from max or xhigh to high, or from high to medium, only when supported. A different model is considered only for a new conversation if no reasoning adjustment is offered. It must be offered by the same provider, have at least the original window, the same reasoning flag, support the chosen level and have lower positive input and output list prices without higher cache rates. The catalog cannot establish quality, actual billing or feature parity. Keep the current setting when in doubt. Only a person with Send and Configure can accept a suggestion.
