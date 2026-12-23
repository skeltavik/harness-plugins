# Changelog

## Unreleased

- Show Kimi For Coding subscription quota windows in the provider usage meter.
- Resolve Kimi For Coding OAuth bearer credentials when polling subscription quota.

## [1.0.0]

- Initial modular extraction of `pi-nerd-footer` as a standalone Pi package.
- Theme-aware clean 2-line editor (removing thinking-level border color clashes, preserving `bashMode` `!` border).
- Nerd Font v3.5.1 status bar with vendor-specific model glyphs, thinking level, shortened CWD, git branch/dirty/ahead-behind status, MCP server counter, token I/O, live & finalized `tk/s`, prompt cache hit rate, embedded context progress track, and terminal title updates.
- Optional, toggleable modules via `/footer toggle|enable|disable <module>` and persistent `~/.pi/agent/nerd-footer.json`, including graceful no-op support for GitHub Copilot quota, `pi-guardian` (`auto-mode:state`), and `copilot-auto` routing.
- Tab completion for `/footer` subcommands and module names.
