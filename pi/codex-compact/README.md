# Codex Compact for Pi

Pi 1.10.0+ extension for the official `openai-codex` ChatGPT OAuth route. Included in the [Pi catalog](../../README.md#pi). Remove any standalone copy before updating the catalog. Run `/reload` or restart Pi. No API key, Pi patch or third-party runtime dependency is needed. Do not load another compaction extension alongside this one.

## Pi Goal and Subagents

Pi remains responsible for recovery. Codex Compact does not start a second agent loop. The maintenance path restores the model-visible notice labels used by pi-subagents 0.90.0, omits view-only reports and leaves Pi Goal events alone. Foreground notices are never wrapped twice. The reconstructed prefix must still match the saved checkpoint digest.

Pi Goal 0.1.7 normally queues another prompt at `agent_end`, before Pi finishes recovery. For that version, the optional [adapter](src/goal.ts) holds the original continuation until `agent_before_settle`. It yields to queued input and Subagents, withholds automatic follow-ups after an unresolved compaction failure, error, abort or truncation, and stops after three consecutive continuations without successful non-goal tool work. A later successful compaction or completed turn with a successful non-goal tool result clears the compaction failure. A clean final assistant stop is still required. The goal stays open. It does not interpret waiting as completion. The next explicit prompt can continue the goal. The adapter does not replace Pi Goal's commands, tools or accounting.

To enable the adapter, keep the npm package and its skills but disable its **original extension entry** in the profile: `{"source":"npm:pi-goal","extensions":[]}`. Load one local TypeScript file instead, e.g. `./local/goal-adapter.ts` in the same profile's `packages` list. Example for a local copy of this plugin in `local/codex-compact`:

```ts
import goal from '../npm/node_modules/pi-goal/.pi/extensions/pi-goal/index.ts';
import { withGoalGuard } from './codex-compact/src/goal.ts';
export default withGoalGuard(goal);
```

Leave `npm:pi-subagents` enabled normally. Do not load a second copy of Codex Compact or Pi Goal. Check the upstream event and entry-point contracts before changing versions. Without this opt-in adapter, Codex Compact cannot veto another extension's queued goal prompts.

## Commands

- `/codex-compact` or `/codex-compact status`: show the effective threshold, checkpoint, last request status and latest automatic V2 attempt, including the stage if it failed.
- `/codex-compact threshold auto`: restore the default. Each request uses 90% of Pi’s automatic compaction threshold (context window minus `reserveTokens`, including per-model overrides), rounded down. This leaves room for tool results before the next request reflects the inline checkpoint. For example, a 272,000-token window and 16,384-token reserve give an inline threshold of 230,054. When Pi auto-compaction is disabled or its budget is too small for a 1,024-token threshold, the calculation uses the full window. There is no fixed token ceiling. If the context window is unavailable or too small, the request is left unchanged.
- `/codex-compact threshold 150000`: set an optional upper bound on this branch. The lower of this value and the automatic threshold applies. Minimum: 1,024. Very small values can trigger multiple compactions per response and waste quota.
- `/codex-compact v2`: schedule one extra Remote V2 request before your next user turn. Requires a previous complete exchange. It does not compact immediately. The new question is excluded from that request. The pending action is not saved across reloads or model changes.
- `/codex-compact off` or `/codex-compact on`: disable or enable both the request change and checkpoint replay for this branch. Default: on. Turning it back on can reuse an existing matching checkpoint.
- `/codex-compact reset`: stop using the current checkpoint, clear any pending V2 request and resume after a rejection. Does not erase session files, change the threshold or enable a disabled extension.

## Automatic compaction and fallback

When Pi reaches its own threshold or tries to recover from overflow, the extension tries Remote V2 before Pi's built-in summarizer. This is separate from the inline threshold above. It sends only the history Pi selected for compaction, including any previous summary and split-turn prefix. Pi keeps the recent tail and controls retries.

For a long session, automatic V2 uses the newest inline checkpoint recorded before Pi's retained tail. A newer checkpoint that overlaps that tail is skipped. The provider renders the edited session prefix locally, including the original tool declarations minus hidden tools. The extension verifies the same prefix digest and covered assistant output as foreground replay before sending the checkpoint and remaining items. A reset, model change or Pi compaction blocks reuse across that boundary. A failed prefix check stops the reconstructed request before transmission.

This path uses **two requests** on success: one to create the Codex checkpoint and one to write a short, readable handoff from it. Pi saves both in its compaction entry. On the same model the extension replaces the matching handoff with the checkpoint; other models, disabled extensions and changed inputs can still use the text. If either request fails or returns incomplete output, Pi may use its ordinary summarizer only on the same route and branch, with a conservative input bound and 8,192 tokens reserved. Otherwise the extension cancels automatic compaction instead of asking the model to summarize an oversized transcript. Use a short handoff in a new session if necessary. Cancelling compaction stops the operation.

Manual `/compact` still uses Pi's summarizer. Disabled, paused and unsupported configurations also leave compaction to Pi. Pi's local context indicator does not measure the compacted wire request.

## How it works

Normal foreground requests use `context_management` with `store: false`. The extension captures ordered stream events, selects the last complete `compaction` item, and saves it in a branch-local custom entry only after a successful turn. The next request replaces the matching conversation prefix, keeps leading instructions and reuses Pi's normal serialization for later assistant messages and tool pairs. Inline compaction restores `additional_tools` from the checkpoint. V2 uses a separate streamed request ending in `compaction_trigger`, without executing returned tools.

A different model, changed prefix, mismatched assistant output, incompatible tool boundary or native Pi compaction invalidates the earlier checkpoint. An explicit compaction rejection pauses the extension when reported as a matching assistant error. It never automatically resubmits a failed user action. Use `off` and retry if necessary. Only the built-in provider ID, API, official base URL and OAuth mode are checked; the extension does not manage accounts or authenticate session files. Reset before switching ChatGPT accounts.

The v1 digest streams one JSON item at a time, retaining the original array encoding. Eligible requests check the projected history against 64 MiB after checkpoint replay and bound individual items before serialization. An unsafe foreground projection calls Pi's abort signal; this is not a guarantee for transports that ignore cancellation.

The plaintext Pi transcript is **not deleted**. Checkpoints are opaque provider data stored inside the same session JSONL, not a way to encrypt or reduce local session storage. Treat session files and exports as sensitive. Compaction is lossy and consumes plan quota. Disabling the extension restores normal Pi context up to any native Pi compaction boundary.

## Evidence and tests

- [OpenAI server-side compaction](https://developers.openai.com/api/docs/guides/compaction/). Design reference: [`@narumitw/pi-codex-compact` 0.56.17](https://github.com/narumiruna/pi-extensions/tree/main/packages/pi-codex-compact). This implementation uses inline requests by default rather than the reference extension's separate Context Management handoff.
- Installed arm64 `codex-cli 0.179.0`: static string offsets `0xd5ae56d` (`compact_remote_v2.rs`) and `0xe515b7f` (`compaction_trigger`). REA's Rust metadata parser could not admit the 285 MiB binary. Cross-checked the matching [Rust request](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core/src/compact_remote_v2_attempt.rs) and [stream](https://github.com/openai/codex/blob/rust-v0.179.0/codex-rs/core/src/compact_remote_v2.rs) source.
- Local REA process capture: isolated CLI and loopback Responses fixture with simulated high usage and a synthetic tool exchange. After WebSocket fallback to SSE the second request ended in `compaction_trigger`; the third contained `compaction` without the trigger. This demonstrates client behavior, not hosted authorization. It is not a full reproduction of Codex's routing, history selection or retries.
- Separate live Pi SDK tests on `openai-codex/gpt-6.3-astra` recovered a synthetic random label via inline and V2 without resending the original plaintext. An inline replay also completed a synthetic tool call and result. Other accounts and models may differ. The live tests used a low threshold, not a full-window load test.
- Run `bun install --frozen-lockfile --ignore-scripts` once, then run offline tests with `node --test tests/*.test.mjs` from this directory (Node 26 tested). Run `node --max-old-space-size=256 tests/large.mjs` separately to exercise a synthetic input larger than Node's string limit. For the optional integration probe, use a disposable HOME and PI_CODING_AGENT_DIR and run `node tests/companions.mjs <pi-goal-package-directory> <pi-subagents-package-directory>` with trusted copies of the versions above. No live model or credentials required.
