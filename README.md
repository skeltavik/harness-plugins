# Harness plugins

Private collection of personal harness extensions. Clone it **outside** the harnesses' extension directories:

```sh
gh repo clone skeltavik/harness-plugins "$HOME/src/harness-plugins"
```

## OMP

[`codex-usage-bar`](omp/codex-usage-bar/) displays remaining quota in the status line on OMP 19.2. Link only its directory:

```sh
omp plugin link "$HOME/src/harness-plugins/omp/codex-usage-bar"
```

If upgrading from `omp-harness-plugins`, remove the previous link or plugin registration before linking the new path. Restart OMP.

## DSH

[`Native Codex`](dsh/native-codex-plugin/) adds native Codex compaction as a separate DeepSeek Harness preset. Follow its [local bundle setup](dsh/native-codex-plugin/#installatie-en-gebruik).

## Pi

- [`nerd-footer`](pi/nerd-footer/): theme-aware editor and modular status line.
- [`pi-guardian`](pi/pi-guardian/): intent-aware tool approval.
- [`next-prompt`](pi/next-prompt/): OMP-style follow-up suggestions in the Pi input box.
- [`codex-web-search`](pi/codex-web-search/): Pi's `web_search` tool backed by Codex's standalone alpha search. Install separately with `pi install ./pi/codex-web-search` and sign in with `/login openai-codex`. On Omarchy, disable the stock search tool in Pi's user settings by adding `"-extensions/omarchy/extensions/web-search.ts"` to `extensions` to avoid a duplicate tool. Only the public query goes to OpenAI, even when chatting with a local model. The tool uses a personal Codex OAuth login and the official endpoint only; search may count toward your Codex quota.

Install the catalog with `pi install "$HOME/src/harness-plugins"` or `pi install git:github.com/skeltavik/harness-plugins`. Use `pi config` to select which extensions load, or install a single subdirectory such as `"$HOME/src/harness-plugins/pi/next-prompt"` as a local package.

Before enabling a migrated extension, disable its old package or local copy to prevent duplicate handlers. Keep credentials, personal settings, sessions and caches outside Git.

### Pi compatibility checks

CI keeps the checked-in dependency locks and the Pi 1.6.1 host smoke, and also
tests all four plugins against the current stable Pi from the official npm
registry. The upstream job runs on Pi-related pushes and PRs, on manual
dispatch, and daily from the default branch. Only its disposable checkout is
updated; it never commits new dependency versions or lockfiles. The host tests
use the real `pi install` CLI with a clean profile outside the checkout, then
assert which SDK version and extensions loaded. After dependency installation,
both lanes run tests offline. Add each new Pi package to the shared CI list in
`pi/compat/plugin-dirs.mjs`; CI reports any package missing from coverage.
