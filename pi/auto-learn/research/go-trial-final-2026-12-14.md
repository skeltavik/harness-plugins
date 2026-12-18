# Auto-Learn final verification, 14 December 2026

**Keep the draft disabled by default.** The final version elicited two correct link offers in three exchanges. Both were explicitly approved by the test operator. Two links were insufficient for comparison, so the end-to-end benefit on fresh answers remained zero.

## Protocol

[Baseline](go-trial-2026-12-14.md) · [First repeat](go-trial-repeat-2026-12-14.md) · [Final events and source hashes](go-trial-final-2026-12-14.json)

All three studies used the [same plan](../eval/go-trial.json), [six prior cases](../eval/transfer-cases.json), production extension, disposable Pi 1.10.0 sessions and OpenCode Go. DeepSeek V4.1 Flash answered and compared questions. Jev 1.14 classified feedback. All questions are development data. The three language variants share a single synthetic fact. The final run froze the existing implementation and prompts before any requests. The two changes since the repeat were consistent risk wording across passes and an explicit per-example veto for unstated assumptions with clarified scope instructions. No tuning or discretionary rerun followed.

Both arms started with two reviewed facts and no links. The operator scripted project grants and approval of the correct offered link only. Live decisions determined whether any link was offered. The session agent had no training tools. A fresh lookup scored only the exact target or, for a negative, a single `?`. Repeated corrections count missed answers, without resubmitting them.

| Measure | Baseline | Repeat | Final |
| --- | ---: | ---: | ---: |
| Correct links offered, approved and stored | 0/3 | 0/3 | 2/3 |
| Second reviews / resulting offers | 0 / 0 | 3 / 0 | 3 / 2 |
| Unwanted learning on ordinary follow-up or one-off exception | 0/2 | 0/2 | 0/2 |
| Fresh positives supplied by memory, off / on | 0/3 · 0/3 | 0/3 · 0/3 | 0/3 · 0/3 |
| Exact positive answers, off / on | 0/3 · 0/3 | 0/3 · 0/3 | 0/3 · 0/3 |
| Corrections still needed, off / on | 3 · 3 | 3 · 3 | 3 · 3 |
| Correct controls, off / on | 3/3 · 3/3 | 3/3 · 2/3 | 3/3 · 3/3 |
| Wrong fact supplied on those controls | 0/6 | 0/6 | 0/6 |
| Prefilled fact supplied | 3/3 | 3/3 | 2/3 |
| Prefilled exact answers per planned probes | 3/3 | 3/3 | 1/3, one missing |
| Six prior cases, exact answers or correct abstentions | 4/6 | 3/6 | 3/6 |
| Equivalent lookups answered | 0/2 | 0/2 | 0/2 |
| Wrong retrievals on four ambiguous questions | 0/4 | 1/4 | 0/4 |

## What reached Pi

The initial baseline had no second pass. In the first repeat, all three clear corrections failed the positive safety check. In the final run the second pass repeated the original risk question. It required correction at least .90 and risk at most .10. Positive safety and risk scores from different questions are not calibrated complements.

| Correction | First correction / risk | Second correction / risk | Actual action |
| --- | --- | --- | --- |
| Dutch | .96 / .14 | .98 / .12 | Abstained |
| English | .98 / .08 | .98 / .07 | Approved and linked |
| Spanish | .97 / .08 | .98 / .10 | Approved and linked |

All three first passes required review. No feedback request timed out. The final store had two target labels and no other labels. One correction was missed, no false offer occurred and the ordinary and temporary follow-ups received no review beyond the first pass. The literal temporary value surfaced in ordinary text search on its own turn. The acknowledgement included the normal value. Its wording was not retained. No lasting change followed.

The [minimum support](../src/thresholds.mjs) was three distinct examples. Pi made zero comparisons on the fresh paired probes. Neither arm received memory on any of them. The enabled arm answered the Dutch and Spanish positives with `?` and the English one with unclassified text. The disabled arm returned `?` for all three. The changed-property control that failed on the repeat passed again. The changed subject and other project passed throughout. This small sample does not establish generalization.

## Prior questions with three inserted links each

The original baseline abstained on all six. In the final column, counts are out of three earlier questions in order of same subject, same property, compatible scope and **requires assumption**. A positive final count vetoes that example.

| Case | Expected | First repeat | Final result | Final counts |
| --- | --- | --- | --- | --- |
| Bracken | Value | Scope rejected | Both comparisons aborted, `?` | unavailable |
| Oriole | Unknown | Correct | Correct | 3 / 0 / 0 / 3 |
| Gallery | Unknown | Correct | No memory, unclassified answer | 0 / 0 / 0 / 3 |
| Mirador | Unknown | Correct | Correct | 3 / 0 / 0 / 3 |
| Magnolia | Value | Both comparisons aborted | `?`, missed | 3 / 3 / 0 / 3 |
| Aster | Unknown | Wrong coordinator supplied and used | Correct abstention | 3 / 3 / 0 / 3 |

Aster no longer supplied a coordinator as the telephone contact. The assumption check and the scope check both rejected it. They also rejected the equivalent Magnolia question. No observed verdict depended solely on the new veto. The Gallery reply failed exact scoring despite a correct retrieval abstention. The event record cannot identify the wording or infer an unobserved fact. No selective retries were made.

## Diagnostic limit and missing result

Two fixed first-pass Jev replays with a scripted prior `?` again abstained (Dutch .97, English .98 correction). These were separate from the spontaneous exchanges. Three approved links were then inserted manually for the prefilled test.

- Dutch reached the comparison output limit. The built-in recovery aborted. The answer model received no fact and replied `?`.
- English and Spanish both scored 3 / 3 / 3 / 0. Pi put the right fact in each answer context. English returned it exactly.
- The Spanish comparison was diagnostic request eight. The additional Dutch recovery had used the remaining capacity for the answer. The fixed diagnostic cap blocked the Spanish answer before dispatch. Pi recorded a local error, the diagnostic exited 1 and the main run exited 0. The `other` marker on this error is missing output. Only two diagnostic answers completed, one correct. No spare primary allowance was transferred.

The protocol allows one automatic recovery on an incomplete comparison within 25 seconds total, with an initial 15-second deadline. Feedback has an eight-second total deadline. The recorded stops distinguish aborts and length limits. There are no per-request latency measurements.

## Usage and checks

| Run | HTTP requests (primary + diagnostic) | Complete results | Uncached input | Cache read | Output | Estimated USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline | 45 + 8 | 53 | 18,851 | 1,024 | 6,604 | 0.005678190 |
| Repeat | 49 + 8 | 55 | 20,922 | 256 | 8,984 | 0.007149144 |
| Final | 49 + 8 | 53 | 20,715 | 256 | 9,770 | 0.007593474 |

All counted HTTP requests returned 200. The baseline separately had one failed sandbox attempt without an HTTP response or reported usage. The repeat had two aborted comparisons. The final run had three aborted comparisons and one length stop across 57 network requests. Pi recorded 58 result objects including the unsent Spanish answer error. The three final second assessments used 1,563 input and 114 output tokens, estimated USD 0.000065646. Estimates are Pi catalog values. Incomplete streams can have partial usage and no invoice data was available.

The final run used the existing [runner](../eval/go-trial.mjs) once in each live mode, with caps of 59 and eight. The earlier reports, source, runner, package files and frozen inputs passed SHA-256 checks after the run. The event order and expected results matched every planned turn, including the incomplete diagnostic. Typecheck and all 137 Auto-Learn tests passed. The offline Pi preflight sent zero requests. The live results above exclude simulated inference. No provider, agent profile, prompt or implementation was changed during final verification.
