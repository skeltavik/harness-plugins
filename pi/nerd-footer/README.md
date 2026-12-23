# Nerd Footer for Pi

A theme-aware two-line editor and status bar for Pi 1.x. Shows model, Git status, context usage, and optional companion data. Use a Nerd Font v3+ for the icons.

## Installation

Use the [catalog](../../README.md#pi) or install only the footer from the checkout root:

```sh
pi install ./pi/nerd-footer
```

Restart Pi or use `/reload`. To try it for one session, run `pi -e ./pi/nerd-footer` instead.

## Usage

`/footer` cycles styles. `/footer default` restores Pi’s built-in editor and footer. `/footer help` lists commands, and `/footer modules` lists the switches; for example, `/footer disable git` stops Git status polling. Settings persist in `nerd-footer.json` in your Pi profile. Use `/footer reset` to reset them.

The `tk/s` meter shows a live estimate (`~`) and the previous LLM call’s average (`avg`). The average includes request latency, not tool execution time.

Account usage is separate from session tokens. For OpenAI Codex, Kimi For Coding, OpenCode Go, and optionally GitHub Copilot, the footer uses Pi’s configured credentials to poll the active provider at startup, once per minute and after work settles. Clock, week and month percentages show quota remaining. Use `/footer disable providerUsage` to stop polling.

For checks, see [Contributing](../../CONTRIBUTING.md).
