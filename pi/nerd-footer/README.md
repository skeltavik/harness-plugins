# pi-nerd-footer

A modular, theme-aware **clean 2-line editor + Nerd Font status line** extension for [Pi](https://pi.dev).

Keeps Pi's native 2-line editor layout (no enclosing box, no heavy powerline pills), replaces clashing thinking-level border colors with theme-consistent lines, and renders a clean Nerd Font status bar underneath:

```text
── ⠋ Working... ───────────────────────────────────────────────────────────────────────────
 <your prompt text>
───────────────────────────────────────────────────────────────────────────────────────────
   gemini-4-neon · high  ·    ~/projects/app  ·    main ⇡1 *2  ──18%───────200k  64 tk/s  ·  ↑2.0k ↓1.5k  ·    88% R18k  ·    200/1.0k
```

## Prerequisites

- **Pi 1.x** (`@earendil-works/pi-coding-agent`)
- A **Nerd Font v3+** terminal font (e.g. JetBrainsMono Nerd Font, CaskaydiaCove Nerd Font, MesloLGS NF)

## Installation

See the [repository installation guide](../../README.md#pi) for the Git catalog.
From the root of a local checkout, install only the footer or try it for one session:

```sh
pi install ./pi/nerd-footer
pi -e ./pi/nerd-footer
```

Restart Pi or run `/reload` after installing.
### Updates & removal

```sh
pi update --extensions
pi remove ./pi/nerd-footer
```

## Commands

All commands support tab-completion in Pi's prompt:

| Command | Description |
| --- | --- |
| `/footer` | Cycle style: `clean` → `compact` → `default` |
| `/footer clean` | Clean 2-line editor + Nerd Font status line with embedded context track |
| `/footer compact` | Clean 2-line editor + compact status line (right-side context badge) |
| `/footer default` | Restore Pi's built-in editor and footer |
| `/footer context` | Toggle embedded context progress bar vs right-side `context%` badge |
| `/footer spacing` | Toggle icon gap: wide (`"  "`, 2 spaces for fallback fonts) vs compact (`" "`, 1 space) |
| `/footer modules` | List enabled and disabled modules |
| `/footer toggle <module>` | Toggle an individual module on or off |
| `/footer enable <module>` | Enable a module |
| `/footer disable <module>` | Disable a module |
| `/footer reset` | Reset all settings and modules to defaults |

## Modular Architecture & Toggleable Modules

Every feature is isolated into its own module and can be toggled live via `/footer` or persisted in `~/.pi/agent/nerd-footer.json`. Disabled pollers do not run in the background, and optional companion hooks silently no-op when their companion extensions or credentials are not present.

| Module | Default | Description |
| --- | --- | --- |
| `editor` | `true` | Clean 2-line theme-aware editor (`borderMuted` / `bashMode` on `!`) |
| `terminalTitle` | `true` | Updates terminal title (`⠋ π project · branch · session`) |
| `model` | `true` | Model name with vendor Nerd Font glyph + thinking level |
| `cwd` | `true` | Smartly shortened working directory |
| `git` | `true` | Git branch + ahead/behind (`⇡`/`⇣`) + dirty counts (`*`/`+`/`?`) |
| `session` | `true` | Active Pi session name tag |
| `mcp` | `true` | Connected vs configured MCP server counter (`mcp.json` + `.pi/mcp.json`) |
| `tokens` | `true` | Cumulative session token I/O (`↑` / `↓`) |
| `tps` | `true` | Live streaming and finalized generation throughput (`tk/s`) |
| `cache` | `true` | Latest prompt cache hit rate + cached read tokens |
| `copilotQuota` | `true` | GitHub Copilot premium quota indicator (auto-hides if `github-copilot` auth is absent) |
| `context` | `true` | Context window progress track or right-side badge |
| `autoMode` | `true` | Optional companion hook for `pi-guardian` (`auto-mode:state` event bus) |
| `copilotRoute` | `true` | Optional companion hook for `copilot-auto` / `github-copilot-fusion` routing |

### Configuration (`~/.pi/agent/nerd-footer.json`)

```json
{
  "style": "clean",
  "embeddedContextLine": true,
  "iconGap": "  ",
  "modules": {
    "editor": true,
    "terminalTitle": true,
    "model": true,
    "cwd": true,
    "git": true,
    "session": true,
    "mcp": true,
    "tokens": true,
    "tps": true,
    "cache": true,
    "copilotQuota": false,
    "context": true,
    "autoMode": false,
    "copilotRoute": false
  }
}
```

Existing `nerd-footer.json` files without the `modules` key continue to work seamlessly (omitted module flags default to `true`).

## Source Layout

```text
src/
├── index.ts                 # Extension entrypoint & lifecycle wiring
├── types.ts                 # Shared TypeScript interfaces
├── settings.ts              # Persistent nerd-footer.json config & module registry
├── symbols.ts               # Nerd Font v3.5.1 glyphs & model/thinking mappings
├── format.ts                # Token, tk/s, CWD, status & terminal title formatters
├── context-track.ts         # Embedded context window progress track renderer
├── editor.ts                # Theme-aware CleanTwoLineEditor wrapper
├── render.ts                # Responsive status bar composer with overflow handling
├── commands.ts              # /footer command handler + tab completions
├── providers/
│   ├── git.ts               # Async git porcelain v2 poller & parser
│   ├── mcp.ts               # Configured vs connected MCP server tracker
│   ├── usage.ts             # Cached session usage & live tk/s tracker
│   ├── copilot-quota.ts     # Optional GitHub Copilot quota poller
│   └── companions.ts        # Optional pi-guardian & copilot-auto hooks
└── __tests__/               # Unit tests (bun test)
```

## Development

Host-provided Pi packages (`@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`) are declared in `peerDependencies` and never bundled.

```sh
bun install --omit=peer
bun run typecheck
bun test
```
