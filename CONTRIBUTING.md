# Contributing to Harness plugins

Run `npm run plugins` to discover packages and checks, `npm run check:inventory` to validate manifests, or `npm run test:inventory` to test the tooling. Use Node.js 26.15.1 and Bun 1.5.0. Run these commands from the repository root.

## Set up the package you’re changing

Run `npm run deps -- pi/next-prompt` (substitute the package path), then `npm run check -- pi/next-prompt`. Omit the filter to install all packages. The [Pi workflow](.github/workflows/pi-plugins.yml) also runs host smoke tests.

Locally, `deps` invokes [Aikido Safe Chain](pi/compat/safe-chain.mjs) explicitly, with a frozen Bun lockfile and install scripts disabled. The launcher checks the pinned release’s SHA-256 on download and every reuse in `~/.cache/harness-plugins`. It does not change your shell. Raw `bun install` does not use this launcher.

In GitHub Actions, add `uses: ./.github/actions/setup-safe-chain` after Node.js and Bun setup, before installing dependencies. The [composite action](.github/actions/setup-safe-chain/action.yml) verifies the official installers and uses CI mode to put npm and Bun shims on `PATH`. Use plain `bun install --cwd <path> --frozen-lockfile --ignore-scripts` in subsequent steps, not the local launcher. When updating Safe Chain, update both installer hashes and the local binary pins together.

Pin direct dependencies to exact stable versions; keep host peer ranges compatible. To add one, run `node pi/compat/safe-chain.mjs bun add --cwd pi/next-prompt --exact --ignore-scripts <package>@<version>` and commit the manifest and lockfile together. [Safe Chain](.aikido) and [Renovate](renovate.json) use a 12-hour minimum release age. Only the latest-Pi compatibility jobs resolve the newest eligible SDK and update lockfiles in their temporary checkouts.

The check command does not install dependencies or run live evaluations. Put new packages in the [inventory](pi/compat/repo-inventory.mjs); the [root Pi catalog](package.json) is opt-in.

## Pi Roam

Roam plugins use the repository root as the source, with `chord.plugins` listing their directories. Keep host-independent logic in the owning Pi package so standalone Pi installs still work. Use the Roam SDK as a peer; don't import the TUI host from a Roam facet.

```sh
npm run deps -- roam
roam/node_modules/.bin/pi-roam plugin check .
npm run check -- roam
```

The host test builds a disposable checkout from the registered plugins and their shared modules, runs a temporary Roam server with a scripted model, and exercises the plugins together. It does not use a running Pi or a model subscription. Keep shared modules free of TUI host imports and include them in the host fixture and Roam workflow path filters. Run the owning package’s checks too: `npm run check -- pi/codex-compact`, `npm run check -- pi/codex-web-search` or `npm run check -- pi/next-prompt` as appropriate.

Use `npm --prefix roam run test:browser` separately from the non-browser suite. The gate checks Chrome, compares files and actual test names with `roam/test/browser-cases.json`, and fails on unexpected skips. The gate exercises the current Roam catalog (Lore replaced Auto-Learn). The retired Auto-Learn browser suite remains available as an explicit legacy fixture, outside the production browser gate; see the [legacy instructions](roam/auto-learn/README.md#english-memory-storage). The non-browser compatibility and Lore import tests remain required. Use only disposable test profiles.

From roam/: `node --import @earendil-works/pi-roam/v1/testing/register benchmarks/measure.mjs > /tmp/roam-after.json`, then `node benchmarks/compare.mjs benchmarks/baseline.json /tmp/roam-after.json`. Append --full to the measurement command for 5 warmups and 30 samples of synthetic readers up to 100k entries; time and process high-water memory are indicative only. Use the same host for timing comparisons. Quick runs measure deterministic counts and fixture prompt bytes, not provider tokens. The no-memory profile omits the plugin; it does not change personal settings.
