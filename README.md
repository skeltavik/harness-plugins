# Harness plugins

**Extensions for Pi TUI and Pi Roam.**

See model and quota information in your terminal, or pick up the conversation with an editable follow-up.

## Pick a Pi TUI plugin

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

Install the **whole checkout**, not the individual folders. Roam loads the native plugins registered in `chord.plugins`; it does not load the Pi TUI extensions or need a terminal profile.

| Plugin | What it adds | Where to configure it |
| --- | --- | --- |
| [Efficiency](roam/efficiency/) | Reference duplicate results, inspect text ranges together and optionally suggest a lighter model setting | Settings → Agent tools; Your settings → Preferences → Composer |
| [Dynamic Context](roam/dynamic-context/) | A compact skill index and on-demand `load_skill` | Settings → Agent tools |
| [Nerd Footer](roam/nerd-footer/) | A composer footer with context, cache and provider limits, optional Git and MCP | Your settings → Nerd Footer |
| [Codex Web Search](roam/codex-web-search/) | A `web_search` tool for public queries using a personal Codex account | Settings → Agent tools |
| [Auto Title](roam/auto-title/) | A short session name after the first reply | Your settings → Preferences → Sessions (off by default) |
| [Lore](roam/lore/) | The agent compares experiences and consolidates personal memory, workspace skills and references. Undo and Markdown export included. Replaces Roam Auto-Learn; [optional import of approved notes](roam/lore/README.md#migrating-from-roam-auto-learn). | Automatic for Pi owners; optional controls in Home → Lore |
| [Next Prompt](roam/next-prompt/) | An editable follow-up suggestion, never sent automatically | Your settings → Preferences → Composer (off by default) |
| [Codex Compact](roam/codex-compact/) | Remote V2 checkpoints and automatic handoffs for main and subagents on built-in Codex OAuth | Agent tool: `codex_compact` (managed from main) |
| [Todos](roam/todos/) | Live, collapsible checklist above the message field | Agent tool: `todo` |
| [Intelligent UI](roam/intelligent-ui/) | Streaming interactive answers, saved panels, Workers analytics, Blender previews and native terminal links | Agent tools: `render_ui`, `show_connected_ui` |
| [XLSX Viewer](roam/xlsx-viewer/) | Read-only Elanor spreadsheet previews with sheet tabs, column search and sorting | Open an `.xlsx` file in Files or from chat |
| [Inline Screenshots](roam/inline-screenshots/) | Show a screenshot in the chat and open it full screen | Agent tool: `show_screenshot` |
| [Ask User Question](roam/ask-user-question/) | Interactive questions above the message field; the agent waits for your response | Agent tool: `ask_user_question` |
| [Goal](roam/goal/) | Automatically continue a session goal, with an optional token budget | Agent tool: `goal` (main conversation) |
| [Proton Pass](roam/proton-pass/) | Scoped Proton Pass logins, items and SSH keys, with private owner prompts in the browser | Pi data folder: `proton-pass.json` |

If this repository is already a plugin source, update it instead of installing it again.

From the repository root:

```sh
pi-roam plugin install "$PWD"
```

Apply on the Plugins page. Keep the checkout in place. Use the plugin switches to choose which ones load. Roam settings and sign-ins are independent of Pi TUI.

Codex Web Search sends the query to OpenAI even when chatting with a local model. It does not attach conversation history. Next Prompt, if enabled, sends excerpts of your message and the final reply to your session model. Auto Title, if enabled, sends an excerpt of the opening message to the session model. These features may consume quota. Nerd Footer checks account limits for supported providers for the owner; a saved reset is only redeemed after confirmation.

## Pi TUI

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

Disable an old package or local copy before enabling its replacement to prevent duplicate handlers. Keep credentials, personal settings, sessions, and caches outside Git. See [Contributing](CONTRIBUTING.md) for local checks; CI tests the latest stable Pi allowed by the [Safe Chain policy](.aikido).
