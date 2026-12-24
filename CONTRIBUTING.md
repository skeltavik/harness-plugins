# Contributing to Harness plugins

Run `npm run plugins` to discover packages and checks, `npm run check:inventory` to validate manifests, or `npm run test:inventory` to test the tooling. Use Node.js 26 and run these commands from the repository root.

## Set up the package you’re changing

Run `bun install --cwd pi/next-prompt --frozen-lockfile --ignore-scripts` (substitute the package path), then `npm run check -- pi/next-prompt`. The [Pi workflow](.github/workflows/pi-plugins.yml) also runs host smoke tests.

The check command does not install dependencies or run live evaluations. Put new packages in the [inventory](pi/compat/repo-inventory.mjs); the [root Pi catalog](package.json) is opt-in.

## Pi Roam

Roam plugins use the repository root as the source, with `chord.plugins` listing their directories. Keep host-independent logic in the owning Pi package so standalone Pi installs still work. Use the Roam SDK as a peer; don't import the TUI host from a Roam facet.

```sh
bun install --cwd roam --frozen-lockfile --ignore-scripts
roam/node_modules/.bin/pi-roam plugin check .
npm run check -- roam
```

The host test builds a disposable checkout from the registered plugins and their shared modules, runs a temporary Roam server with a scripted model, and exercises the plugins together. It does not use a running Pi or a model subscription. Keep shared modules free of TUI host imports and include them in the host fixture and Roam workflow path filters. Run the owning package’s checks too: `npm run check -- pi/codex-compact`, `npm run check -- pi/dynamic-context`, `npm run check -- pi/codex-web-search` or `npm run check -- pi/next-prompt` as appropriate.
