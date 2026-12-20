# Harness plugins

**Migration branch: Rook for Pi, plus independent OMP and DSH packages.**

Review tool calls in context, see model and quota information in your terminal, or pick up the conversation with an editable follow-up. This private collection covers [Pi](#pi), [Oh My Pi](#omp), and [DeepSeek Harness](#dsh).

## Components

The Pi rows below document individual modules or their standalone predecessors. On this branch, install only the root package for [Rook](pi/rook/README.md).

| If you want to… | Plugin | Harness |
| --- | --- | --- |
| Review tool calls against what you actually asked the agent to do | [Pi Guardian](pi/pi-guardian/README.md) | Pi |
| See the active model, Git status, context usage, and more in a theme-aware footer | [Nerd Footer](pi/nerd-footer/README.md) | Pi |
| Insert a suggested follow-up without sending it | [Next Prompt](pi/next-prompt/README.md) | Pi |
| Build a local, reviewed knowledge library | [Auto-Learn (draft)](pi/auto-learn/README.md) | Pi |
| Compact long Codex conversations using OpenAI checkpoints | [Codex Compact](pi/codex-compact/) | Pi |
| Give Pi a `web_search` tool backed by Codex | [Codex Web Search](pi/codex-web-search/) | Pi |
| See remaining Codex quota in the status line | [Codex Usage Bar](omp/codex-usage-bar/) | OMP |
| Use native Codex compaction in a dedicated preset | [Native Codex](dsh/native-codex-plugin/README.md) | DSH |

## Pi

The root manifest registers **one extension**, [Rook](pi/rook/README.md). This is an experimental migration, not an update instruction for an existing profile. The branch targets Pi 1.10.0 and Node 26. Rook uses Pi Durable for explicitly started tasks and keeps interactive Pi in charge of its own conversation. Never layer another scheduler or compactor over the same session.

Check out the migration separately. From a clean directory:

```sh
git clone --branch feat/rook-harness --single-branch https://github.com/skeltavik/harness-plugins.git
cd harness-plugins
npm ci --ignore-scripts --legacy-peer-deps --no-audit --no-fund
bun install --cwd pi/rook --frozen-lockfile --ignore-scripts
```

See [offline tests, agent actions and rollback](pi/rook/README.md) and [the acceptance matrix](pi/rook/docs/acceptance.md) before trying the package. Keep production credentials and sessions out of trials. Optional Codex checkpoints, web search, learning and suggestions are not required for solo operation. Do not separately install the components listed above with Rook.

## OMP

Codex Usage Bar shows remaining quota in the **OMP 19.2** status line. From a checkout at `$HOME/src/harness-plugins`, link only the plugin directory:

```sh
omp plugin link "$HOME/src/harness-plugins/omp/codex-usage-bar"
```

If you are migrating from `omp-harness-plugins`, remove the old link or plugin registration first. Restart OMP after linking.

## DSH

Native Codex adds a **separate preset** for native Codex compaction on unmodified DSH `0.2.2-rc.1` and `0.2.2-rc.5`. Follow the [local bundle setup](dsh/native-codex-plugin/README.md#installatie-en-gebruik), then start a new session with the **Native Codex** preset. Existing presets keep their compaction behavior.

## Updating and contributing

Disable an old package or local copy before enabling its replacement to prevent duplicate handlers. Keep credentials, personal settings, sessions, and caches outside Git. See [Contributing](CONTRIBUTING.md) for local checks; CI tests the latest stable Pi.
