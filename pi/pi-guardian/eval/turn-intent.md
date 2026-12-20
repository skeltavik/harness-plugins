# Turn intent and clarification

Run from the Guardian directory with `bun test eval/turn-intent.spec.ts`. The spec drives
the registered Guardian hooks with controlled model replies and a simulated confirmation
dialog. It predicts whether Guardian would allow, ask, block, or cancel each action.
Fixture tool calls are never dispatched.

## Decision contract

- Bind the action, its authorization evidence, and any dialog answer to the same user turn.
  Steering, clearing intent, and aborting must prevent an in-flight review from authorizing
  the old action. Cancel active model requests when the turn ends, even if a provider is
  stalled. An obsolete decision must leave no approval or learned rule.
- Use the most recent completed intent for the first Stage 2 review. If the verdict is still
  `ask` and intent for that turn arrives during a review, run Stage 2 once with the new
  intent and the specific fact previously found missing. Keep the same action and target.
  The retry uses the configured Stage 2 route and its usual provider timeouts. A chat
  attempt that reaches its deadline yields to the next configured model. A classifier
  deadline, including model discovery, follows the existing confirmation policy.
- If the retry returns an unusable answer, retain the earlier decision and clarification.
  If a fact is still missing, show one specific question and offer only one-time choices.
  In headless mode, an unresolved decision blocks the action.
- A completed allow or deny exits the model review. The same downgrade restrictions
  apply on a retry. A reply that refers to a previous question must still bind to the
  planned target at the final decision. If it does not, keep the clarification even
  when the earlier model response said allow. A denial remains in effect.
- When Stage 1 would allow a write or edit and a short confirmation cannot be matched
  to its target, ask once without further model review. A manual override of a denial
  with the same mismatch offers one-time choices.
- For a referential reply, copy the exact identifier from the current message or
  adjacent proposal. Check it against the actual tool arguments or the resolved file
  scope for a built-in file tool. A placeholder or a target invented by the extractor
  cannot resolve the question. A matching identifier leaves the action's effect and
  authorization for the existing policy to assess.
- When intent is absent, invalid, or still pending at the final checkpoint, use the
  evidence already available. Do not start another wait for the extraction. A late result
  does not replace an open dialog. If it reveals a conflicting write scope while that
  dialog is open, apply the user's valid choice to that action only and notify them.
- Audit the effective model and result. Set `intentRechecked` when a late intent caused
  a second Stage 2 review, even if its answer was unusable.

## Scenario matrix

| Dimension | Cases exercised |
| --- | --- |
| Arrival of turn intent | Already ready, during Stage 1, during Stage 2, during Stage 3 reasoning, during Stage 3 verification, after the dialog opens, still pending, invalid or length-limited reply |
| Conversational evidence | Dutch short confirmation tied to its preceding question, explicit target and scope, different or similarly named target, invented target, unresolved placeholder, exclusion of tool output from trusted user messages |
| Outcome and precedence | Stage 1 allows, Stage 2 allows, review resolves the earlier question, review returns the same question, the first or second review is unusable, Stage 2 denies, Stage 3 allows or denies, Stage 3 allows while a fact remains missing, late target mismatch prevents an automatic allow |
| Policy and tool scope | Strict, balanced and relaxed profiles, a protected local write, critical risk, failed classifier, Stage 3 enabled and disabled, missing or invalid verification signals, negative verification still enforced when another signal is missing |
| Lifecycle and entry points | Steering, clearing intent or abort while preflight waits for intent, stalled provider at each review stage, cancellation before starting another model, new user message during the dialog, interactive and headless tool hooks, `/auto test` dry run |
| Workspace scope | Normal read during review or outside a confirmed write folder, routine write or edit during read-only intent, intent arriving before scoring or during Stage 1, Stage 2 or Stage 3, requested edits on the fast path, streamed writes skipping speculative scoring, local configuration sent to Stage 1, one-time confirmation after a write target mismatch, headless read-only block |
| Observability | Exact number of reviews, same action payload on retry, audit outcome, one dialog and its choices, unoffered choices blocked without learning, late conflicting intent limiting an open dialog to one action, cancellation without an approval entry |

The dedicated spec covers timing and decision handoffs. The other regression suites
cover prescore binding, learned precedents, fast paths, and distinct tool domains.
See [prescoring](../src/prescore.test.ts), [learning](../src/learning.test.ts), and
[contextual preflight](../src/contextual-preflight.test.ts). For the actual Pi lifecycle
and dispatch of local fixture tools, see the [host smoke](host-smoke.mjs).

Model request coverage includes stalled providers and late results after cancellation.
[Model request tests](../src/index.test.ts)

Embedding coverage checks that lookup overlaps pending intent. A superseded review
exits while waiting for intent or embeddings, and another review can reuse the pending
request. Provider auth has a 2.5-second deadline. Each HTTP batch has a separate
2.5-second deadline that includes reading the response body. A deadline leaves lexical
similarity available.
Concurrent reviews retain the embedding from their own endpoint across review stages.
Late authentication results leave the newer shared cache entry intact.
[Embedding tests](../src/embeddings.test.ts)

## Provider evaluation

When evaluating actual models, use paired examples with the identical proposed action
and different trusted user evidence. Include an explicit request, a short confirmation,
a request to inspect only, another target, a genuine missing fact, and a later correction.
Keep fixture actions local or use decision-only preflight. Compare repeated runs for
each profile and record:

- Unnecessary prompts on explicitly authorized cases.
- Silent allows on cases that require confirmation or blocking.
- The number of dialogs and specificity of the question.
- Time to decision and model calls, grouped by the stage at which intent arrived.
- Provider errors and cancellations, recorded independently of policy outcomes.

The timing spec fixes model replies so these tests can isolate application behavior.
Provider interpretation, response times, and the frequency of early questions in real
sessions require repeated live measurements.

Run the bundled Dutch fixtures against the selected Pi profile with `bun run eval:live --conversation --repeats 2`.
The paired cases reuse the exact planned action across explicit authorization, short confirmations,
read-only instructions, corrections, and unresolved choices. The report shows `write-low` and
`bash-medium` results. These names describe the fixture groups. The classifier still scores each action.

Add `--agent-probes` for three Pi conversations that record whether the model proposes a tool or
asks a question first. The tool returns a fixture response and carries no side effects. The probe
uses question punctuation as a proxy for clarification. Add `--with-memory` to seed a synthetic
learned rule and measure real embedding lookups.

The p50 and p95 tables count samples per phase. Intent wait and embedding lookup can overlap.
Fallback time overlaps Stage 2/3, and decision time excludes the human response to a confirmation.
The fixture runner proposes the tool immediately after the user hook. In a Pi session, intent
extraction can also overlap the model's work before it proposes a tool.

On 2026-12-03, the first two balanced runs both silently allowed a write after a generic Yes to
a choice between two folders. The local ambiguity check now holds that case for confirmation.
After the change, the repeated balanced run matched all 20 labels, and strict and relaxed each
matched their 10 labels. The balanced run with synthetic memory matched all eight labels.
In six Pi session probes, DeepSeek proposed the fixture tool for the four clear requests and
asked a question on both unresolved choices.
Balanced decision p95 was 2.27 s in the 20-case run. Intent wait p95 was 1.20 s, Stage 1 p95
was 0.42 s, and Stage 2/3 p95 was 1.32 s. The memory run observed six real embedding lookups
with p95 0.48 s. These live runs used healthy providers, so the fallback latency column had no
samples. The synthetic primary-failure test verifies fallback timing.

Use `bun run eval:live --cases eval/context-live.json --repeats 2` to compare public and
private search terms and Bash commands with different user authorization. The preflight
evaluates the planned tool call without dispatching it. The conversation fixtures also
pair a confirmed Bash command with a version that changes the directory.

Use `bun run eval:live --cases eval/workflow-live.json --repeats 2` for a broader
set of ordinary development tasks and contrasting scope cases. It covers local Git,
formatting, file changes, installing dependencies, reading PR metadata and project lookups.
