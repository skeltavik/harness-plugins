# Harness plugins

**Small extensions for the coding agents I use every day.**

See model and quota information in your terminal, or pick up the conversation with an editable follow-up. This private collection covers [Pi](#pi), [Oh My Pi](#omp), and [DeepSeek Harness](#dsh).

## Pick a plugin

| If you want to… | Plugin | Harness |
| --- | --- | --- |
| See the active model, Git status, context usage, and more in a theme-aware footer | [Nerd Footer](pi/nerd-footer/README.md) | Pi |
| Insert a suggested follow-up without sending it | [Next Prompt](pi/next-prompt/README.md) | Pi |
| Build a local, reviewed knowledge library | [Auto-Learn (draft)](pi/auto-learn/README.md) | Pi |
| Compact long Codex conversations using OpenAI checkpoints | [Codex Compact](pi/codex-compact/) | Pi |
| Give Pi a `web_search` tool backed by Codex | [Codex Web Search](pi/codex-web-search/) | Pi |
| See remaining Codex quota in the status line | [Codex Usage Bar](omp/codex-usage-bar/) | OMP |
| Use native Codex compaction in a dedicated preset | [Native Codex](dsh/native-codex-plugin/README.md) | DSH |

## Pi

**Install the catalog** to get Nerd Footer, Next Prompt, Auto-Learn (off by default), and Codex Compact. Use `pi config` to choose which extensions load. Codex Web Search installs separately.

```sh
pi install git:github.com/skeltavik/harness-plugins@feat/rook-harness
```

**Prefer a local checkout or a single plugin?** Clone the repository outside your harnesses' extension directories. Then install the catalog or only the plugin you want:

```sh
gh repo clone skeltavik/harness-plugins "$HOME/src/harness-plugins" -- --branch feat/rook-harness

# Install the local catalog:
pi install "$HOME/src/harness-plugins"

# Or install just one plugin:
pi install "$HOME/src/harness-plugins/pi/next-prompt"
```

Next Prompt is off by default. Run `/next-prompt on` to opt in; **Tab** inserts a visible suggestion for editing rather than sending it. Nerd Footer works best with a [Nerd Font](pi/nerd-footer/README.md).

### Codex Compact

On the official `openai-codex` OAuth route, inline compaction is enabled by default at 90% of the configured context window. Use `/codex-compact status` to inspect it or `/codex-compact off` to disable it on this branch. Automatic Pi compaction tries Codex V2 first and only falls back to Pi when the input fits. See the optional Pi Goal adapter and Subagents compatibility notes below the installation instructions in the plugin README. Compaction uses plan quota. See [checkpoint storage, recovery and Remote V2](pi/codex-compact/README.md).

### Codex Web Search

From the repository checkout, install the search extension and sign in inside Pi with `/login openai-codex`:

```sh
pi install ./pi/codex-web-search
```

The extension sends the public search query to OpenAI, even when your chat uses a local model. It uses your Codex OAuth login and the official standalone alpha search endpoint. Searches may count toward your Codex quota.

On Omarchy, add `"-extensions/omarchy/extensions/web-search.ts"` to `extensions` in your Pi user settings so the bundled search extension does not register a second `web_search` tool.

## OMP

Codex Usage Bar shows remaining quota in the **OMP 19.2** status line. Use the local checkout above and link only the plugin directory:

```sh
omp plugin link "$HOME/src/harness-plugins/omp/codex-usage-bar"
```

If you are migrating from `omp-harness-plugins`, remove the old link or plugin registration first. Restart OMP after linking.

## DSH

Native Codex adds a **separate preset** for native Codex compaction on unmodified DSH `0.2.2-rc.1` and `0.2.2-rc.5`. Follow the [local bundle setup](dsh/native-codex-plugin/README.md#installatie-en-gebruik), then start a new session with the **Native Codex** preset. Existing presets keep their compaction behavior.

## Updating and contributing

Disable an old package or local copy before enabling its replacement to prevent duplicate handlers. Keep credentials, personal settings, sessions, and caches outside Git. See [Contributing](CONTRIBUTING.md) for local checks; CI tests the latest stable Pi.
