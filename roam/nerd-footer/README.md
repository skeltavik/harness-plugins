# Nerd Footer for Pi Roam

Install the repository root as the plugin source, not this directory. In **Your settings → Nerd Footer**, choose which features to show. The model and thinking controls and the context and cache detail panels stay available.

Enable only one plugin that replaces the composer footer at a time. Disable Nerd Footer to restore the built-in footer.

- **Thinking** colors reflect the selected level.
- **Context** shows the percentage used and window size. The bar turns amber above 70% and red above 90%.
- **Cache** shows the latest request's hit rate with a bolt, green at 70% and above.
- **Compact layout** (on by default) hides lower-priority labels: the goal wording and parentheses, the context window size next to the percentage, and tighter spacing between account limits. Turn it off for the full labels.
- The model picker shows a built-in provider's mark instead of its parenthesized name when one matches.
- **Goal status** (on by default) shows the [Goal](../goal/) flag beside the thinking level, with elapsed time or token usage. On narrow screens the flag opens the full details. Hiding it does not pause a goal.
- **Git** (off by default) shows the branch and a `*` for uncommitted changes. Hover for a file preview or click to open Changes. It checks Roam's Changes API when idle, on return to the tab and after turns.
- **MCP** (off by default) shows connected/total when all statuses are available. Open the popover for individual statuses. A hollow dot and `mcp.json` mean Roam reports only a name, not a connection status. Repeated file names appear once; a matching managed server takes precedence.

## Account limits and saved resets

For the Pi owner, **Account limits instead of cost** is on by default for built-in, unmodified OpenAI Codex and OpenCode Go accounts. An OpenCode Go entry in Roam's `models.json` that only declares its literal `apiKey` counts as unmodified; custom addresses, headers, models or variable/command keys are ignored. Hover, click or tap to see remaining and used amounts and any reset times. Orange means ≤25% left, red ≤10%. A dash means unavailable, not zero. Turn the option off to keep the cost display and stop automatic checks.

A visible composer checks about once a minute, also on tab return and around reset times. The worker uses Roam's request authorization for a provider the session can use. It contacts only the corresponding first-party service (`chatgpt.com` or `opencode.ai`), without redirects. It does not read TUI login files. Authorization stays in the worker; the owner-only view receives normalized usage and, when available, a saved reset offer. The server keeps a short-lived in-memory snapshot and tracks redemption attempts to avoid duplicate submissions.

**Reset usage** appears only for available saved Codex resets. Confirming consumes one eligible reset, earliest expiry first. This cannot be undone and does not buy credits. The worker rechecks the selected reset before submitting it; the provider decides eligibility. After an attempt, check the refreshed usage before retrying an unconfirmed reset. These first-party endpoints may change.

## Compatibility

Tested with the Pi Roam 1.10 and 1.11 SDKs. Check the nested `ComposerFooterView` props and `data-figure`/`data-figure-value` markup after host upgrades. Uses Roam's language with English fallback. The icons are bundled; no local font installation is required. See [glyph notices and licenses](NOTICE.md).

From the repository root with Roam dependencies installed, run the isolated tests with `node --test roam/test/nerd-footer.test.ts`. They do not contact providers.

### Session diagnostics
The speed icon opens a read-only local snapshot for session members. Tool sizes are UTF-8 bytes for main-agent name/description/parameters, not provider tokens. Arbitrary names are grouped. Prompt sections are counted, not rendered a second time. Timings are independent, possibly overlapping samples (nearest-rank p50/p95), capped at 256 per contributor and reset at worker restart. Counts in history samples are pages; queue samples count remaining non-plugin jobs. Unknown prices and missing usage are not savings or a total budget. Personal recall, plugin jobs, payloads and tool outputs are excluded. Export downloads the same aggregates as versioned JSON. Set HARNESS_METRICS=off before worker launch to disable collection and reporting.
