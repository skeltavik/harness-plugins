# Next Prompt for Pi

OMP-style follow-up suggestions for Pi 1.6.1+. After a reply, the extension waits 300 ms to see if you start typing. If the editor stays empty, it can ask the active model (or an explicitly selected Pi small model) to predict what **you** would say next, in your language. A single dim suggestion appears only when the model finds a useful next step and the output passes the local filters.

```sh
pi install "$HOME/src/harness-plugins/pi/next-prompt"
```

Restart Pi or run `/reload`. If you already installed the whole harness-plugins catalog, enable `next-prompt` there instead. Disable other next-prompt extensions first to avoid overlapping suggestions and keybindings.

- **Tab** or **→** inserts a visible suggestion for editing, without sending it. **Enter** is unchanged.
- Type a matching prefix to keep the rest visible. A mismatch hides the suggestion; deleting back to a matching prefix brings it back. **Esc** dismisses it.
Suggestions are **off by default**. Your choice is saved in `next-prompt.json` in your Pi agent profile directory.

- `/next-prompt all` enables a prediction after each eligible text reply, even without a question. This sends more conversation excerpts and may use more quota. Empty, failed and aborted turns are skipped. If you type, pending predictions are cancelled.
- `/next-prompt questions` enables predictions only when a local filter detects a question or invitation to choose. This is the default trigger for new and existing profiles.
- `/next-prompt off` disables suggestions. `/next-prompt on` resumes the saved trigger.
- `/next-prompt status` shows the trigger, resolved model and last prediction outcome without storing any message or suggestion text.

Works with Pi’s built-in editor and Nerd Footer. Unsupported custom editors are left alone.

## Context and usage

By default, a prediction takes one extra request to the **same active model**. Existing `{"enabled":true}` preferences retain this session-only behavior.

Use `/next-prompt model small` to explicitly opt in to Pi's `smallModel` from the same agent profile's `settings.json`. This may send conversation excerpts to a different provider, including a hosted model when your session model is local. If the configured small model is missing, ambiguous or unavailable, the extension falls back only to the active session model. Use `/next-prompt model session` to restore session-only routing. Both selections are saved in `next-prompt.json` without changing whether predictions are enabled. The status command reports the preference and currently resolved model. All prediction targets must pass Pi's available-model/authentication check; if none qualifies, no request is sent.

Ordinary requests have an eight-second deadline and a 140-token output budget. For mandatory-reasoning models, the deadline is twelve seconds and the budget increases to 1,164 tokens (capped by the model's limit), with the lowest supported minimal/low reasoning level. On supported OpenAI Responses and Completions models that allow reasoning to be disabled, the extension explicitly requests that setting. Auxiliary calls disable session continuation, and truncated predictions are discarded.

A prediction receives excerpts from up to six recent user/assistant messages (1,000 characters each, 4,000 total text characters), prioritizing the latest user request. Long replies retain the beginning and end in all-replies mode or the area around the follow-up in questions mode. It does not send raw tool results, tool arguments, images, or reasoning blocks. The text of a normal message may still contain pasted code, logs, or secrets. Common credential forms are redacted on a best-effort basis; leave suggestions off in profiles where no extra request is appropriate. No predictions are stored or submitted automatically, and no requests run in RPC or print mode.

For development checks, see [Contributing](../../CONTRIBUTING.md).
