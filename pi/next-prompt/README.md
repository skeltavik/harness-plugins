# Next Prompt for Pi

OMP-style follow-up suggestions for Pi 1.6.1+. After a reply that appears to ask a follow-up question or invite a choice, the extension waits briefly to see if you start typing. If the editor stays empty, it asks the active model (or an explicitly selected Pi small model) to predict what **you** would say next, in your language, and can show one dim suggestion. Finished replies without a follow-up are skipped.

```sh
pi install "$HOME/src/harness-plugins/pi/next-prompt"
```

Restart Pi or run `/reload`. If you already installed the whole harness-plugins catalog, enable `next-prompt` there instead. Disable other next-prompt extensions first to avoid overlapping suggestions and keybindings.

- **Tab** or **→** inserts a visible suggestion for editing, without sending it. **Enter** is unchanged.
- Type a matching prefix to keep the rest visible. A mismatch hides the suggestion; deleting back to a matching prefix brings it back. **Esc** dismisses it.
- Suggestions are **off by default**. Use `/next-prompt on` to opt in to extra prediction requests (to the active model by default), `/next-prompt off` to opt out, or `/next-prompt status` to check. The choice is saved in `next-prompt.json` in your Pi agent profile directory and applies to new Pi processes using that profile.

The extension decorates Pi's existing editor (including the Nerd Footer editor), so its layout, history, and autocomplete continue to work. Custom editors that do not expose Pi's cursor and autocomplete methods or render the standard cursor/padding are left alone; their Tab and arrow bindings are not overridden.

## Context and usage

By default, a prediction takes one extra request to the **same active model**. Existing `{"enabled":true}` preferences retain this session-only behavior.

Use `/next-prompt model small` to explicitly opt in to Pi's `smallModel` from the same agent profile's `settings.json`. This may send conversation excerpts to a different provider, including a hosted model when your session model is local. If the configured small model is missing, ambiguous or unavailable, the extension falls back only to the active session model. Use `/next-prompt model session` to restore session-only routing. Both selections are saved in `next-prompt.json` without changing whether predictions are enabled. The status command reports the preference and currently resolved model. All prediction targets must pass Pi's available-model/authentication check; if none qualifies, no request is sent.

Ordinary requests have an eight-second deadline and a 140-token output budget. For mandatory-reasoning models, the deadline is twelve seconds and the budget increases to 1,164 tokens (capped by the model's limit), with the lowest supported minimal/low reasoning level. On supported OpenAI Responses and Completions models that allow reasoning to be disabled, the extension explicitly requests that setting. Auxiliary calls disable session continuation, and truncated predictions are discarded.

A prediction receives excerpts from up to six recent user/assistant messages (1,000 characters each, 4,000 total text characters), prioritizing the latest user request and the area around the assistant's follow-up rather than always taking the end of the reply. It does not send raw tool results, tool arguments, images, or reasoning blocks. The text of a normal message may still contain pasted code, logs, or secrets. Common credential forms are redacted on a best-effort basis; leave suggestions off in profiles where no extra request is appropriate. No predictions are stored or submitted automatically, and no requests run in RPC or print mode.

## Development

```sh
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun test
```
