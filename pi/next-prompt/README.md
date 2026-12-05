# Next Prompt for Pi

OMP-style follow-up suggestions for Pi 1.6.1+. After a completed reply, the extension can show one dim suggestion inside the interactive editor. It asks the active model to predict what **you** would say next, in your language, and may show nothing when there is no clear follow-up.

```sh
pi install "$HOME/src/harness-plugins/pi/next-prompt"
```

Restart Pi or run `/reload`. If you already installed the whole harness-plugins catalog, enable `next-prompt` there instead. Disable other next-prompt extensions first to avoid overlapping suggestions and keybindings.

- **Tab** or **→** inserts a visible suggestion for editing, without sending it. **Enter** is unchanged.
- Type a matching prefix to keep the rest visible. A mismatch hides the suggestion; deleting back to a matching prefix brings it back. **Esc** dismisses it.
- Suggestions are **off by default**. Use `/next-prompt on` to opt in to extra requests to the active model (local or hosted), `/next-prompt off` to opt out, or `/next-prompt status` to check. The choice is saved in `next-prompt.json` in your Pi agent profile directory and applies to new Pi processes using that profile.

Works with Pi’s built-in editor and Nerd Footer. Unsupported custom editors are left alone.

## Context and usage

A prediction takes one extra request to the **same active model**, with an eight-second deadline. It receives up to six recent user/assistant messages (1,000 characters each, 4,000 total text characters), not raw tool results, tool arguments, images, or reasoning blocks. The text of a normal message may still contain pasted code, logs, or secrets. Common credential forms are redacted on a best-effort basis; leave suggestions off in profiles where no extra request is appropriate. No predictions are stored or submitted automatically, and no requests run in RPC or print mode.

For development checks, see [Contributing](../../CONTRIBUTING.md).
