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

For checks, see [Contributing](../../CONTRIBUTING.md).
