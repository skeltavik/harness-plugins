# Next Prompt for Pi

OMP-style follow-up suggestions for Pi 1.6.1+. After a reply, the extension waits 300 ms to see if you start typing. If the editor stays empty, it can ask a chat model to predict what **you** would say next, in your language. A configured decision model starts during that wait. A single dim suggestion appears only when the model finds a useful next step and the output passes the local filters.

```sh
pi install "$HOME/src/harness-plugins/pi/next-prompt"
```

Restart Pi or run `/reload`. If you already installed the whole harness-plugins catalog, enable `next-prompt` there instead. Disable other next-prompt extensions first to avoid overlapping suggestions and keybindings.

- **Tab** or **→** inserts a visible suggestion for editing, without sending it. **Enter** is unchanged.
- Type a matching prefix to keep the rest visible. A mismatch hides the suggestion; deleting back to a matching prefix brings it back. **Esc** dismisses it.

Suggestions are **off by default**. Your choice is saved in `next-prompt.json` in your Pi agent profile directory.

- `/next-prompt on` enables a prediction after each eligible text reply, even without a question. Empty, failed and aborted turns are skipped. Typing cancels pending predictions.
- `/next-prompt off` disables suggestions.
- `/next-prompt status` shows the resolved model and last prediction outcome without storing any message or suggestion text.

Settings are `afterEachReply` (on/off), `model` and, when selected, `decisionModel`. Profiles with an explicit `trigger: "all"` opt-in stay enabled. Other older profiles need `/next-prompt on` once to avoid silently expanding the scope of prediction requests.

Works with Pi’s built-in editor and Nerd Footer. Unsupported custom editors are left alone.

## Context and usage

By default, a prediction takes one extra request to the **same active model**. To select a different chat model and have a decision model check whether a suggestion is useful first, use their exact Pi `provider/id` names:

```text
/next-prompt model openai-codex/gpt-6-luna decision opencode-go/gemini-decision-2
```

This authorizes **both providers** to receive conversation excerpts across this profile, even in local sessions. The decision provider receives the excerpt immediately after each eligible reply. Only a positive decision (probability ≥ 0.5) allows the chat request. A negative, invalid, failed or timed-out decision (2 seconds) skips generation. The check is not a safety guarantee. Unavailable explicit targets are never replaced with another provider. Omit `decision provider/id` when choosing a model to remove the decision step. `/next-prompt model session` restores the default. Model selection does not enable suggestions.

Use `/next-prompt model small` to explicitly opt in to Pi's `smallModel` from the same agent profile's `settings.json`. This may send conversation excerpts to a different provider, including a hosted model when your session model is local. If the configured small model is missing, ambiguous or unavailable, the extension falls back only to the active session model. The status command reports the preference, resolved chat model and configured decision target. All prediction targets must pass Pi's available-model/authentication check; if none qualifies, no request is sent.

Ordinary requests have an eight-second deadline and a 140-token output budget. For mandatory-reasoning models, the deadline is twelve seconds and the budget increases to 1,164 tokens (capped by the model's limit), with the lowest supported minimal/low reasoning level. On supported OpenAI Responses, Codex Responses and Completions models that allow reasoning to be disabled, the extension explicitly requests that setting. Auxiliary calls disable session continuation, and truncated predictions are discarded.

A prediction receives excerpts from up to six recent user/assistant messages (1,000 characters each, 4,000 total text characters), prioritizing the latest user request. Long replies retain the beginning and end. It does not send raw tool results, tool arguments, images, or reasoning blocks. The text of a normal message may still contain pasted code, logs, or secrets. Common credential forms are redacted on a best-effort basis; leave suggestions off in profiles where no extra request is appropriate. No predictions are stored or submitted automatically, and no requests run in RPC or print mode.

For development checks, see [Contributing](../../CONTRIBUTING.md).
