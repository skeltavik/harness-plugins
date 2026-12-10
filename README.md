# Harness plugins

**Small extensions for the coding agents I use every day.**

Review tool calls in context, see model and quota information in your terminal, or pick up the conversation with an editable follow-up. This private collection covers [Pi](#pi), [Oh My Pi](#omp), and [DeepSeek Harness](#dsh).

## Pick a plugin

| If you want to… | Plugin | Harness |
| --- | --- | --- |
| Review tool calls against what you actually asked the agent to do | [Pi Guardian](pi/pi-guardian/README.md) | Pi |
| See the active model, Git status, context usage, and more in a theme-aware footer | [Nerd Footer](pi/nerd-footer/README.md) | Pi |
| Insert a suggested follow-up without sending it | [Next Prompt](pi/next-prompt/README.md) | Pi |
| Build a local, reviewed knowledge library | [Auto-Learn v3 (draft)](pi/auto-learn/README.md) | Pi |
| Give Pi a `web_search` tool backed by Codex | [Codex Web Search](pi/codex-web-search/) | Pi |
| See remaining Codex quota in the status line | [Codex Usage Bar](omp/codex-usage-bar/) | OMP |
| Use native Codex compaction in a dedicated preset | [Native Codex](dsh/native-codex-plugin/README.md) | DSH |

## Pi

**Install the catalog** to get Guardian, Nerd Footer, Next Prompt, and Auto-Learn (off by default). Use `pi config` to choose which extensions load. Codex Web Search installs separately.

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

Next Prompt is off by default. Run `/next-prompt on` to opt in; **Tab** inserts a visible suggestion for editing rather than sending it. Nerd Footer works best with a [Nerd Font](pi/nerd-footer/README.md#prerequisites).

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

## Repository layout

```text
pi/        Pi packages, plus shared compatibility checks in pi/compat/
omp/       Oh My Pi plugins
dsh/       DeepSeek Harness plugins
```

The root `package.json` is the Pi install catalog. Individual plugin directories carry their own setup and compatibility requirements. Run `npm run plugins` to see the inventory or read the [contributor guide](CONTRIBUTING.md) to check a package.

## Updating and testing

Disable an old package or local copy before enabling its replacement to prevent duplicate handlers. Keep credentials, personal settings, sessions, and caches outside Git.

### Pi compatibility checks

CI tests all five Pi extensions on Linux against the latest stable Pi from the official npm registry. This runs on Pi-related pushes and PRs, daily from the default branch, and on manual dispatch. Guardian also gets a macOS smoke test on PRs, pushes and manual runs. The Linux tests run offline after dependency installation. The host smoke tests use the real `pi install` CLI and a clean profile outside the checkout to verify the SDK version and loaded extensions.

The stable lane updates only its disposable checkout; it does not commit dependency or lockfile changes. If you add a plugin, include it in the [shared package inventory](pi/compat/repo-inventory.mjs).
