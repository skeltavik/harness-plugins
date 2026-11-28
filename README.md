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

Install the catalog with `pi install "$HOME/src/harness-plugins"` or `pi install git:github.com/skeltavik/harness-plugins`. Use `pi config` to select which extensions load, or install a single subdirectory such as `"$HOME/src/harness-plugins/pi/next-prompt"` as a local package.

Before enabling a migrated extension, disable its old package or local copy to prevent duplicate handlers. Keep credentials, personal settings, sessions and caches outside Git.
