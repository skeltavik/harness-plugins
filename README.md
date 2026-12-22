# Harness plugins

**Small extensions for Pi.**

See model and quota information in your terminal, or pick up the conversation with an editable follow-up.

## Pick a plugin

| If you want to… | Plugin |
| --- | --- |
| See the active model, Git status, context usage, and more in a theme-aware footer | [Nerd Footer](pi/nerd-footer/README.md) |
| Insert a suggested follow-up without sending it | [Next Prompt](pi/next-prompt/README.md) |
| Build a local, reviewed knowledge library | [Auto-Learn](pi/auto-learn/README.md) |
| Compact long Codex conversations using OpenAI checkpoints | [Codex Compact](pi/codex-compact/) |
| Load skill instructions on demand from a compact index | [Dynamic Context](pi/dynamic-context/) |
| Run remote commands and edit files over the existing Proton Pass connection | [Pi SSH](pi/pi-ssh/) (Linux and macOS) |
| Generate and store logins, save secrets and use scoped SSH keys in Proton Pass | [Proton Pass](pi/proton-pass/) (Linux and macOS) |
| Enter passwords locally for sudo, encrypted archives or fixed CLI presets | [Secure Input](pi/secure-input/) (Linux) |
| Keep shell commands, Pi tools and agent tasks running after closing Pi | [Async Workloads](pi/async-workloads/) (Linux, optional) |
| Review tool calls against your request before they run | [Pi Guardian](pi/pi-guardian/README.md) (optional) |
| Give Pi a `web_search` tool backed by Codex | [Codex Web Search](pi/codex-web-search/) |

## Pi Roam

[Dynamic Context](roam/dynamic-context/) is available as a native Roam plugin. From the repository root, run `pi-roam plugin install "$PWD"` and apply the change on the Plugins page. Point Roam at the whole checkout, not the `pi/` or `roam/` subfolder. Only the plugins listed in `chord.plugins` load in Roam. The Pi TUI catalog below is separate.

## Pi

**Install the catalog** to get Nerd Footer, Next Prompt, Auto-Learn (off by default), Codex Compact, [Codex Web Search](#codex-web-search), Dynamic Context, Secure Input (Linux), [Proton Pass](pi/proton-pass/) and [Pi SSH](pi/pi-ssh/) (Linux and macOS, requires local setup). Use `pi config` to choose which extensions load. Async Workloads and Pi Guardian install separately.

```sh
pi install git:github.com/skeltavik/harness-plugins
```

**Prefer a local checkout or a single plugin?** Clone the repository outside your harnesses' extension directories. Then install the catalog or only the plugin you want:

```sh
gh repo clone skeltavik/harness-plugins "$HOME/src/harness-plugins"

# Install the local catalog:
pi install "$HOME/src/harness-plugins"

# Or install just one plugin:
pi install "$HOME/src/harness-plugins/pi/next-prompt"
```

Next Prompt is off by default. Use `/next-prompt on` to try after each reply; **Tab** inserts a visible suggestion for editing rather than sending it. Nerd Footer works best with a [Nerd Font](pi/nerd-footer/README.md).

### Codex Compact

On the official `openai-codex` OAuth route, inline compaction is enabled by default at 90% of the configured context window. Use `/codex-compact status` to inspect it or `/codex-compact off` to disable it on this branch. Automatic Pi compaction tries Codex V2 first and only falls back to Pi when the input fits. See the optional Pi Goal adapter and Subagents compatibility notes below the installation instructions in the plugin README. Compaction uses plan quota. See [checkpoint storage, recovery and Remote V2](pi/codex-compact/README.md).

### Pi Guardian

Guardian is opt-in. From the repository checkout, run `pi install ./pi/pi-guardian`. See [model setup and safety limits](pi/pi-guardian/README.md) before enabling it.

### Codex Web Search

The catalog includes Codex Web Search. Remove any standalone copy before updating. To install only this plugin, run `pi install ./pi/codex-web-search` from the repository checkout. Sign in inside Pi with `/login openai-codex`.

The extension sends the public search query to OpenAI, even when your chat uses a local model. It uses your Codex OAuth login and the official standalone alpha search endpoint, and searches may count toward your Codex quota. By default it sends only the query and tool parameters; recent conversation text is sent only with explicit `PI_CODEX_WEB_SEARCH_CONTEXT=true` opt-in. See [configuration, result bounds and privacy](pi/codex-web-search/README.md).

On Omarchy, add `"-extensions/omarchy/extensions/web-search.ts"` to the top-level `extensions` in your Pi user settings to avoid a second `web_search` tool. To keep Omarchy’s search instead, disable Codex Web Search in `pi config`.

## Updating and contributing

Disable an old package or local copy before enabling its replacement to prevent duplicate handlers. Keep credentials, personal settings, sessions, and caches outside Git. See [Contributing](CONTRIBUTING.md) for local checks; CI tests the latest stable Pi.
