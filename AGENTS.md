# Repository Guidelines

## Project Overview

Private repository for custom DeepSeek Harness (DSH) plugins. At initialization, this guide is the only repository file: no plugin implementation or development toolchain exists yet. Host integration guidance below is based on installed DSH **0.2.2-rc.1**, not an existing repository scaffold.

## Architecture & Data Flow

DSH composes Cordis plugins from ordered profile bundles and patch layers. A plugin exports an entry point such as `apply(ctx, config)`, declares required services through `inject`, and registers capabilities with context services. Consumers call those services rather than importing provider implementations directly.

Example host flow: agent tool → `ctx.web.search()` → registered search provider → remote API → normalized sources. Chat model selection does not select the search backend. The native `@deepseek-ai/dsh-web-search-deepseek` provider speaks Anthropic-compatible Messages, not Codex Responses.

## Key Directories

No source, test, build, or scripts directories exist yet. Do not assume `src/`, `packages/`, or upstream workspace commands exist here. Once implementations land, update this guide with their actual locations rather than documenting a speculative structure.

## Development Commands

Repository build, test, lint, and run commands are **not configured**. Inspect the actual package scripts before running or documenting them.

The following are **host CLI commands**, not repository scripts:

```sh
dsh --help
dsh --profile <development-profile>
dsh plugin --profile <development-profile> add <package>
dsh plugin --profile <development-profile> why <package>
```

Use a separate development profile for integration. Installation mutates that profile and affects its sessions. `--from-default-profile` replaces a profile; do not use it for inspection. Even `--dump-config` prepares the profile and rewrites its `cordis.yml`.

## Code Conventions & Common Patterns

Follow the host's ESM plugin interface; published plugins expose runtime JavaScript and TypeScript declarations. No repository formatter, naming policy, or state-management layer has been established.

- Declare service dependencies explicitly; keep provider-specific wire formats behind the registered service.
- For schema fields marked `.volatile()`, read live values through `config.<field>.get()`; ordinary configuration fields are read directly. Snapshot each operation's options once.
- Resolve credentials per operation. Use credential references in configuration and value-free status checks; never commit keys, OAuth grants, or resolved secrets in logs.
- Preserve structured service errors and cancellation signals across async boundaries. Do not turn authentication failures or malformed provider responses into apparent success.
- Register resources through host lifecycle facilities such as `ctx.effect` so disposal unregisters them; avoid parallel global state.

## Important Files

- `AGENTS.md`: current repository guidance.
- Host `$DSH_HOME/profiles/<profile>/package.json`: plugin dependencies and ordered `dsh.profile.bundles`.
- Host `cordis.patch.yml`: ID-targeted overrides; `name` identifies the module, `id` identifies its configured instance. Edit patches, not the generated `cordis.yml`.
- Host `$DSH_HOME/cordis.patch.yml`: home-level overrides; invocation `--patch` overlays follow these. Patches may contain `!!js`; treat them as trusted executable-capable configuration.

## Runtime/Tooling Preferences

The inspected DSH CLI requires **Node.js >=24.9.0** and uses **pnpm** for profile package management. No repository package-manager pin or Bun workflow exists. Keep DSH peer dependencies compatible with the target runtime; inspected plugins use exact DSH `0.2.2-rc.1` peers and Cordis `~4.1.0`. Do not globally approve dependency build scripts to install a plugin.

## Testing & QA

No repository test framework, test command, or coverage threshold exists. Do not claim upstream tests or source-relative README links are available here. Verify new behavior in an isolated development profile and document the actual checks performed. Cover registration/disposal, argument validation, credential failures, cancellation, malformed responses, and normalized results. Keep network tests separate from deterministic checks and never use real credentials in fixtures.

Host reference: https://github.com/deepseek-ai/deepseek-harness. Recheck APIs and tooling when changing the target DSH version.
