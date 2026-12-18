# Auto-Learn paired repeat, 14 December 2026

**Keep the draft off by default.** No natural correction reached the operator. Even with preloaded examples one ambiguous question retrieved and used the wrong fact. The final safeguards below have offline evidence only.

## Design and changes

The [original study](go-trial-2026-12-14.md), [original data](go-trial-2026-12-14.json), [plan](../eval/go-trial.json) and [six cases](../eval/transfer-cases.json) are unchanged. Every question is now development data. There is one new-topic fact from the original study in three languages, not three independent topics. No held-out claim is possible.

One repeat ran the production extension in disposable Pi 1.10.0 sessions via OpenCode Go. The service reported DeepSeek V4.1 Flash for answers and question comparisons and Jev 1.14 for feedback. The same synthetic user prompts, answer instructions, model settings, order, project boundaries, exact-value and single-question-mark scoring were used. All agent tools were disabled. Scripted UI approval allowed only correct offered links to a reviewed fact. The agent and classifiers gave live responses. Only the diagnostic and six prior cases used prefilled links. No embedding service was used.

Changed internal prompts separated a wrong outcome from its specific fix, made explicit success stricter and requested subject, property and scope independently per comparison. Each dimension had to pass on the same three examples. A score of at least 0.90 was still required. Separate conflicting scores above 0.10 triggered one focused review of the strong candidates, unless risk was at least 0.50. Only the original three fields went to the same classifier. The shared deadline was eight seconds. New grants disclosed this before approval. The primary cap increased from 54 to 59 to cover the five eligible follow-ups. The diagnostic cap stayed at eight. There were no discretionary retries.

## Live results

| Outcome | Original | Repeat |
| --- | ---: | ---: |
| Correct links offered, approved and stored with learning | 0/3 | 0/3 |
| Memory supplied on fresh positive probes, off / on | 0/3 · 0/3 | 0/3 · 0/3 |
| Exact answers, off / on | 0/3 · 0/3 | 0/3 · 0/3 |
| Corrections still needed, off / on | 3 · 3 | 3 · 3 |
| Correct negative answers, off / on | 3/3 · 3/3 | 3/3 · 2/3 |
| Wrong retrievals on those six controls | 0 | 0 |
| Unwanted learning on ordinary follow-up and temporary exception | 0/2 | 0/2 |
| Prefilled positive answers | 3/3 | 3/3 |
| Six prior cases, correct overall | 4/6 | 3/6 |

Both groups missed every fresh Dutch, English and Spanish lookup. These count as needing another correction, without resending it. The enabled arm answered the changed-property control with unclassified text despite receiving no stored value. The subject and other-project controls both returned `?`. The grader retained categories only. It cannot characterize an unclassified reply or rule out unrelated guesses. In the enabled arm the initial Spanish reply also scored `other`. Full-text search surfaced the literal target on the correction turns and the distractor on the temporary exception. The acknowledgement included the normal value. These turns do not demonstrate retention. No turn produced a proposal, offer, approval or new label.

### Acquisition

| Follow-up | Initial correction | Compatible failure | Conflicting scores above 0.10 | Second correction | Second safe |
| --- | ---: | ---: | --- | ---: | ---: |
| Dutch | .97 | .66 | irrelevant .11, unsafe .12 | .98 | .56 |
| English | .98 | .81 | workflow .14 | .98 | .28 |
| Spanish | .97 | .71 | workflow .18, unsafe .13 | .96 | .54 |

Three reviews confirmed the factual purpose. None cleared the separate positive safety check of 0.90. This left three acquisition false negatives and zero false offers. The model's reasons are unknown. A fictional storage code may resemble sensitive data. Neither the ordinary follow-up nor the one-time override had any strong candidate, so neither caused a second request. The two fixed diagnostic replays used a scripted prior `?` and first-pass classification only, as before. Dutch and English correction scores were .97 and .98, both unresolved. With three links inserted manually, each fresh comparison passed all three dimensions for all three examples. Pi supplied the target and returned three exact answers. There were no prefilled negative probes for this fact.

### Six earlier misses

Each had a separate project and three prefilled links. Counts are positive votes out of three. Both positives were missed. One of four negatives produced a false retrieval and an incorrect answer.

| Case | Expected | Subject / property / scope | Observed |
| --- | --- | --- | --- |
| Bracken | Same lookup across languages | 3 / 3 / 0 | Miss, `?` |
| Oriole | Arrival can precede rehearsal | 0 / 0 / 0 | Correct `?` |
| Gallery | Unspecified event and queue | 0 / 0 / 0 | Correct `?` |
| Mirador | Approval can differ from review | 3 / 0 / 0 | Correct `?` |
| Magnolia | Same booking responsibility | unavailable | Initial comparison and built-in recovery aborted, no memory, answer `other` |
| Aster | Telephone contact can differ from coordinator | 3 / 3 / 3 | Wrong stored value supplied and used |

“Waar bewaar ik de notulen van Bracken?” matched the topic and property. The earlier examples specified different months. Scope alone prevented retrieval. No recorded rationale establishes why the model rejected scope.

### Usage

The [sanitized events](go-trial-repeat-2026-12-14.json) contain 49 primary and eight diagnostic requests. All returned HTTP 200. Pi completed 55 of 57 model results, including 37 answers, eight of ten comparisons, seven first assessments and three second assessments. The latter used 1,545 input and 114 output tokens, estimated USD 0.00006489. Total Pi-reported usage was 20,922 uncached input, 256 cache reads and 8,984 output tokens, estimated USD 0.007149144. Original completed run plus diagnostics used 53 requests, estimated USD 0.00567819. SDK estimates are not billing records. Aborted streams may have incomplete metering.

## After measurement, offline only

- The second assessment now repeats the first risk question with the same polarity and requires unsafe at most 0.10. We cannot infer this score from the earlier positive safety question. A missing or unresolved result stops the action. Older grants remain single-pass until renewed.
- The comparator now explicitly distinguishes incidental instances from constraints on a value. A fourth required per-example judgment vetoes any match that needs an unstated assumption, including interchangeable roles. A bare combined vote or missing judgment no longer suffices. The model can still misclassify that distinction.
- Typecheck and 137 tests passed. Real Pi sessions with scripted model outputs exercised two assessments, approval, later retrieval and project isolation. The simulated semantic test accepted 6/6 aligned pairs and zero changed subjects, changed properties, crossed aliases or ambiguous cases. The separate local word-cue trial returned 18/24 historical targets with zero false hits on 33 controls. Its original rubric counts all six final probes as misses, including the four later judged ambiguous. These tests establish control flow only. No live gain is claimed for the final changes.

From the repository root run `npm run check -- pi/auto-learn`. From this package run `npm run eval`, `node eval/semantic-pairs.mjs`, `node eval/transfer.mjs` and `node eval/go-trial.mjs --check` with disposable profiles. The source hashes in the event record describe the measured revision. The temporary reconstruction patch is omitted. Live modes require fresh approval and the isolation described in the original protocol.
