# Nerd Footer for Pi Roam

**Remove the standalone Nerd Footer (`roam-quotas`) from Pi Roam's plugin sources and apply that change before enabling this repository's copy.** Both use `bram.quotas` to keep existing preferences. Use only one replacement for `ComposerFooterView`; Roam does not compose replacements. Disable this plugin to return to the built-in footer.

Install the repository root as the plugin source, not this directory. In **Your settings → Nerd Footer**, choose which features to show. The model and thinking controls and the context and cache detail panels stay available.

- **Thinking** colors reflect the selected level.
- **Context** shows the percentage used and window size. The bar turns amber above 70% and red above 90%.
- **Cache** shows the latest request's hit rate with a bolt, green at 70% and above.
- **Compact layout** hides lower-priority labels at narrow widths.
- **Git** (off by default) shows the branch and a `*` for uncommitted changes. Hover for a file preview or click to open Changes. It checks Roam's Changes API when idle, on return to the tab and after turns.
- **MCP** (off by default) shows connected/total for visible managed servers. File-backed server names appear separately because Roam does not report their connection status.

## Account limits and saved resets

For the Pi owner, **Account limits instead of cost** is on by default for built-in, unmodified OpenAI Codex and OpenCode Go accounts. Hover, click or tap to see remaining and used amounts and any reset times. Orange means ≤25% left, red ≤10%. A dash means unavailable, not zero. Turn the option off to keep the cost display and stop automatic checks.

A visible composer checks about once a minute, also on tab return and around reset times. The worker uses Roam's request authorization for a provider the session can use. It contacts only the corresponding first-party service (`chatgpt.com` or `opencode.ai`), without redirects. It does not read TUI login files. Authorization stays in the worker; the owner-only view receives normalized usage and, when available, a saved reset offer. The server keeps a short-lived in-memory snapshot and tracks redemption attempts to avoid duplicate submissions.

**Reset usage** appears only for available saved Codex resets. Confirming consumes one eligible reset, earliest expiry first. This cannot be undone and does not buy credits. The worker rechecks the selected reset before submitting it; the provider decides eligibility. After an attempt, check the refreshed usage before retrying an unconfirmed reset. These first-party endpoints may change.

## Compatibility

Tested with the Pi Roam 1.10 and 1.11 SDKs. Check the nested `ComposerFooterView` props and `data-figure`/`data-figure-value` markup after host upgrades. Uses Roam's language with English fallback. The icons are bundled; no local font installation is required. See [glyph notices and licenses](NOTICE.md).

From the repository root with Roam dependencies installed, run the isolated tests with `node --test roam/test/nerd-footer.test.ts`. They do not contact providers.
