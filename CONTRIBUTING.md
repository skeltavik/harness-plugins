# Contributing to Harness plugins

This repository groups plugins by their host. Each plugin remains installable from its current directory; the root manifest is a Pi catalog, not a dependency workspace. There is no root dependency install, shared lockfile, or build step.

## Find and check a plugin

Use Node.js 24 and npm for the root commands. Run them from the repository root:

```sh
npm run plugins                         # List packages and available checks
npm run check:inventory                 # Verify manifests, entry points and coverage
npm run test:inventory                  # Test the repository tooling itself
npm run check -- pi/next-prompt         # Check one package after its setup below
npm run check -- pi                     # Check a whole harness
```

With no filter, `npm run check` runs the available checks across all three harnesses. It does not install dependencies, run live evaluations, or substitute for a host smoke test. A check failure stops the command and is returned as a nonzero exit code.

| Harness | Package setup | What the root check runs |
| --- | --- | --- |
| Pi | Bun and the selected package's frozen lockfile | Typecheck and package tests |
| Oh My Pi | OMP 19.2 for host verification | Inventory only; no automated OMP host test |
| DeepSeek Harness | Node.js 24.9+ and dependencies from a supported DSH release | Node test suite, using local fixtures instead of real Codex account requests |

### Pi

Bun 1.4.5 matches the pinned CI setup. Install dependencies only for the package you're changing:

```sh
bun install --cwd pi/next-prompt --frozen-lockfile --ignore-scripts
npm run check -- pi/next-prompt
```

For all Pi packages, install each frozen lockfile before running the harness-wide check:

```sh
for dir in $(node pi/compat/plugin-dirs.mjs); do
  bun install --cwd "$dir" --frozen-lockfile --ignore-scripts || exit
done
npm run check -- pi
```

[Pi CI](.github/workflows/pi-plugins.yml) also runs synthetic Guardian replay and clean host-install checks with the pinned and latest stable Pi releases. The root check does not resolve or modify upstream versions. Do not copy test credentials or personal Pi profiles into the checkout.

### Oh My Pi

`npm run check -- omp` validates the manifest and extension entry point; it does not launch OMP. For a runtime change, use [the OMP link instructions](README.md#omp) in a disposable host setup and restart OMP 19.2 to verify the status line.

### DeepSeek Harness

Follow the [bundle setup](dsh/native-codex-plugin/README.md#installatie-en-gebruik) for a supported DSH release to install the local SDK dependencies and make the host modules available. To develop or test without changing your DSH profile, complete the dependency setup only and skip the `dsh plugin … add` registration step. Then run:

```sh
npm run check -- dsh
```

## Adding a package

1. Put it in `pi/`, `omp/`, or `dsh/` with its own manifest and installation instructions.
2. Add its path to [the package inventory](pi/compat/repo-inventory.mjs). The [Pi CI adapter](pi/compat/plugin-dirs.mjs) reads Pi packages from that same list.
3. For Pi, add a Bun lockfile and working `typecheck` and `test` scripts. Add the entry to the root Pi catalog only if it should load through `pi install` on the monorepo. Standalone packages can stay out of the catalog.
4. Verify the inventory and the relevant package; keep credentials and generated files out of the commit.
