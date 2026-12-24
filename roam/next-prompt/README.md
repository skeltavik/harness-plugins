# Next Prompt

Next Prompt is **off by default**. In **Your settings → Preferences → Composer → Next Prompt**, choose **Session model**. This is your own Roam preference across devices, independent of Pi's terminal extension. Choose **Off** to stop.

After the main agent answers your message, leave the composer empty for 300 ms. A short follow-up can replace “Message Pi…” in the same muted colour. It is a placeholder, not a draft. Press **Tab** or **→** in the empty field, or tap the **✓** control, to insert it for editing. **Esc** restores the usual placeholder. Enter is unchanged. The plugin never sends a message or replaces a draft. Typing, attaching a file, changing the model or leaving the conversation drops the suggestion. There is no request just for opening a conversation.

## Requests and privacy

- Each eligible answer can cause **one extra billable request** to the session's selected provider and model. There is no fallback, separate small model, decision model or additional sign-in. A missing or changed model skips the suggestion.
- The server checks your own preference and the session agent's Read and Send permissions. Only the author of the most recent direct input in that run can get a suggestion. The first eligible composer to claim a reply wins across tabs. No suggestions for subagents, failed, interrupted or truncated answers, or older history. Slow connections and long runs (input outside the last 64 entries) may miss a suggestion.
- The session worker sends only excerpts of your latest input and the final reply (up to 1,000 characters each). It leaves out sender metadata, chat digests, mention expansions, images, thinking, tool arguments and raw results. Ordinary text may still contain sensitive information. Redaction of common credentials is best effort. Leave this off where an extra model call isn't appropriate.
- The plugin saves no suggestions. An accepted suggestion becomes an ordinary draft. Requests already dispatched may incur charges even if you start typing. Time limits, output budgets, redaction and filtering are shared with the standalone Pi extension.

Install the repository as a Roam plugin source, not this folder alone: shared code lives in `pi/next-prompt/src/suggestion.ts`. For the terminal extension, see [Next Prompt for Pi](../../pi/next-prompt/README.md).
