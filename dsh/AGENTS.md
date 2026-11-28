# Repository Guidelines

## Project Overview

This directory contains the custom DeepSeek Harness (DSH) plugins in the Harness Plugins repository.

## Architecture & Data Flow

DSH composes Cordis plugins from ordered profile bundles and patch layers. A plugin exports an entry point such as `apply(ctx, config)`, declares required services through `inject`, and registers capabilities with context services. Consumers call those services rather than importing provider implementations directly.

Example host flow: agent tool → `ctx.web.search()` → registered search provider → remote API → normalized sources. Chat model selection does not select the search backend. The native `@deepseek-ai/dsh-web-search-deepseek` provider speaks Anthropic-compatible Messages, not Codex Responses.

## Key Directories

- `native-codex-plugin/`: ESM runtime, Cordis patch, locale resources and plugin documentation.
- `native-codex-plugin/tests/`: offline Node tests against the installed stock DSH packages.

## Development Commands

See the [Native Codex setup](native-codex-plugin/README.md) for dependencies. Run `npm test` from `native-codex-plugin/`.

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

- Host `$DSH_HOME/profiles/<profile>/package.json`: plugin dependencies and ordered `dsh.profile.bundles`.
- Host `cordis.patch.yml`: ID-targeted overrides; `name` identifies the module, `id` identifies its configured instance. Edit patches, not the generated `cordis.yml`.
- Host `$DSH_HOME/cordis.patch.yml`: home-level overrides; invocation `--patch` overlays follow these. Patches may contain `!!js`; treat them as trusted executable-capable configuration.

## Runtime/Tooling Preferences

DSH requires **Node.js >=24.9.0** and uses **pnpm** for profile package management. Keep the bundle's `engines.dsh` aligned with the releases tested against stock host modules. Do not globally approve dependency build scripts to install a plugin.

## Testing & QA

Verify integration in an isolated development profile. Cover registration/disposal, argument validation, credential failures, cancellation, malformed responses, and normalized results. Keep network tests separate from deterministic checks and never use real credentials in fixtures.

Host reference: https://github.com/deepseek-ai/deepseek-harness. Recheck APIs and tooling when changing the target DSH version.
