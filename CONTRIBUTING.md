# Contributing to Harness plugins

Run `npm run plugins` to discover packages and checks, `npm run check:inventory` to validate manifests, or `npm run test:inventory` to test the tooling. Use Node.js 26 and run these commands from the repository root.

## Set up the package you’re changing

- **Pi:** `bun install --cwd pi/next-prompt --frozen-lockfile --ignore-scripts` (substitute the package path), then `npm run check -- pi/next-prompt`. The [Pi workflow](.github/workflows/pi-plugins.yml) also runs host smoke tests.
- **DSH:** Follow the [bundle setup](dsh/native-codex-plugin/README.md#installatie-en-gebruik), omitting the registration step for offline tests, then `npm run check -- dsh`.
- **OMP:** `npm run check -- omp` checks inventory only. To verify the status line, [link the plugin](README.md#omp) in a disposable host profile and restart OMP.

The check command does not install dependencies or run live evaluations. Put new packages in the [inventory](pi/compat/repo-inventory.mjs). The [root Pi manifest](package.json) is intentionally a single Rook entry point. Install the root lockfile with `npm ci --legacy-peer-deps --ignore-scripts --no-audit --no-fund` before the host smoke. The standalone modules are still regression targets, not additional entry points.

For [Rook](pi/rook/README.md), add agent tool actions, not user-facing slash commands. Preserve a callable recovery control even if the implementation fails to load. Re-run the in-session fault tests, clean install, policy checks, [acceptance matrix](pi/rook/docs/acceptance.md) and rollback rehearsal. Tests must use temporary profiles, fake providers and synthetic records, never a developer's real Pi state.
