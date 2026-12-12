# Strict end-to-end target

Baseline at 9733df3: the production arm had 58/64 exact answers. The saved
traces attribute three misses to nonunanimous comparisons, two to a missing
third label after the live judge declined a correction, and one to ignoring
a correctly retrieved answer. Fixing formatting alone cannot close this gap.

## Gate (specified before changes)

Run the production chain from [the paired protocol](answer-handoff.md) with
DeepSeek V4.1 Flash and GLM 5.3 (OpenCode Go), samples 3 and 4. No need to
regenerate the old answer arm. Preserve the same question strings, answer
task, scoring, model calls for judgment and answers, and three-vote floor.
Require a single complete run per model per sample from one production
revision, 64/64 final answers, all 48 literal corrections linked, all 32
positives retrieved, no retrieval on any of the 32 negatives, no wrong facts
or baseline hits, actual valid comparisons, prompt/tool agreement, and no
failed final requests. No choosing outputs across runs. Keep reporting failed
runs. Only change the implementation for a reason, not to reroll results.

Freeze the implementation before adding sample 5 with different subjects
and properties, the same domain/language mix, and no baseline hits. Apply the
same gate to its 32 new answers. If we iterate after inspecting a held-out
set, report it as development data and freeze a new sample. Do not equate any
finite benchmark with universal correctness. Use synthetic data only. Keep
the review gate, optional features, project consent, local lookup precedence,
and conservative conflict handling. Run offline tests, inventory and CI.

## First full run

Implementation `9877fb5`, sample 5 frozen at `05d81d9`. The integrity check
rejected a draft answer containing a word from its contrast before inference.
We used an unrelated value to keep the lexical baseline empty, as with sample 4.

| Model | Sample 3 | Sample 4 | Sample 5 (new) |
|---|---:|---:|---:|
| DeepSeek V4.1 Flash | 15/16 | 16/16 | 16/16 |
| GLM 5.3 | 16/16 | 16/16 | 15/16 |

**Failed**: 63/64 on the original samples, 31/32 on fresh data. All 72 links
succeeded; no baseline or contrast hits. DeepSeek returned two votes instead
of three on a translated software question. GLM returned unknown on one
administration question despite a correct match. No final request failures.

## Next run protocol

Replace positional comparison with an explicit partition of question IDs by
meaning. Validate all IDs, including groups not containing the current question.
Keep the same evidence threshold and clarify the basis for using a bare answer.
Recheck all three previous sets and add a new sample 6 after the code freeze.
Use the same strict criteria for all four sets, with no pooling across revisions.

## Partition run

Implementation `799f538`; sample 6 frozen at `ced59f5`. **Failed**:
DeepSeek scored 15, 16, 16, 16 out of 16 on samples 3–6 respectively.
GLM scored 14, 16, 14, 16. The fresh sample passed but the original
two samples dropped to 61/64. Both models separated one software training
question from its paraphrases; GLM also failed to use two correct answers.
All 96 labels linked, no false hits. Five initially malformed GLM lookups
recovered on the existing retry. We rejected this change rather than taking
the best samples from different implementations.

## Grounded comparison protocol

Restore per-example votes and ask for short, verbatim fields from the
current question in the same request. Screen the fields locally and keep
them separate from votes. Do not copy previous questions into the answer
section. Run the entire chain on samples 3–6 and an unseen sample 7 after
freezing the implementation. Keep the same gates and report regressions.

## Grounded comparison results

Implementation `e8cc44b`; sample 7 frozen at `d001a3e`. **159/160**:
64/64 original, 32/32 fresh. DeepSeek scored 16/16 on every sample.
GLM scored 16/16 except for sample 5 (15/16). This run linked 120/120,
retrieved 80/80 positives, returned no target on 80/80 negatives, and had
zero failed requests. The GLM sample 5 administration contrast correctly
abstained but included a sentence explaining that the information was
unknown before the requested fallback. This failed strict scoring.

## Exact fallback protocol

Clarify that an explicitly requested fallback must stand alone, without
forcing any particular fallback or changing behavior when independent
evidence is available. Preserve the same answer task and exact scoring.
Rerun the whole chain on samples 3–7 and add sample 8 after freezing
this change. Do not select per-sample results across revisions.
