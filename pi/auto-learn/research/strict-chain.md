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

## Exact fallback results

Implementation `826a433`, sample 8 frozen at `276570f`. An initial draft
answer shared a word with the new bakery query; it was replaced before
inference to pass the offline lexical separation check. All samples use
the same two-language mix, four domains and one fact per temporary project.
Results are from the same implementation, including every unsuccessful run.

| Model | 3 | 4 | 5 | 6 | 7 | 8 (new) | Total |
|---|---:|---:|---:|---:|---:|---:|---:|
| DeepSeek V4.1 Flash | 16 | 15 | 16 | 16 | 15 | 15 | 93/96 |
| GLM 5.3 | 16 | 16 | 16 | 16 | 16 | 16 | 96/96 |

**Strict gate not met**: 189/192 final answers, including 63/64 on the
original samples and 31/32 on fresh questions. Both models linked 72/72
corrections each. The combined run retrieved 95/96 positives and supplied
no facts on 96/96 negatives. All 95 supplied values were answered correctly.
No baseline hits, wrong facts, prompt/tool disagreements or failed answer
requests. One malformed GLM comparison on sample 8 recovered on the single
allowed retry; no correcting or retrying generated answers.

The failing strict commands were all DeepSeek:

- Sample 4, preferences, paraphrase 1: two positive votes and one negative.
  The plugin correctly enforced the evidence floor, but the answer was missed.
- Sample 7, administration, contrast 1, and sample 8, infrastructure,
  contrast 1: correct abstentions with unwanted explanation, not the
  requested single question mark. Both are scored wrong.

The drop on sample 4 occurred even though the comparison prompt was
unchanged. This is a stochastic model evaluation, not a guarantee of
repeatability. The earlier perfect 64/64 subset cannot replace this run.
These tests do not establish accuracy on arbitrary domains, long sessions,
ordinary full-text hits, or less explicit corrections.

## Reproduce

From `pi/auto-learn`, run each model and sample exactly once. Billable:
a complete six-sample, two-model pass requests 144 live judgments, up to 192
comparisons (plus possible malformed-output recovery), and 192 live answers.
The fixture supplies an initial admission of uncertainty, a literal user
correction and an acknowledgment. Reviewed answers are synthetic. This
tests live decisions through the plugin handlers plus isolated answer calls,
not a whole interactive conversation. It does not enable any installed plugin.

```sh
failed=0
for model in opencode-go/deepseek-v4.1-flash opencode-go/glm-5.3; do
  for sample in 3 4 5 6 7 8; do
    node eval/generalization.mjs "$model" "$sample" chain --strict --show-misses || failed=1
  done
done
exit "$failed"
```

The command prints every report before its final assertions. `--show-misses`
prints short synthetic mismatch excerpts; omit it for categorical output.
The offline tests check baseline isolation and the plugin's behavior, **not**
the above live scores. The live gate is deliberately separate from CI.

## One additional fixed-suite run

Before one authorized additional pass, shorten the fallback guidance to
remove competing suggestions and distinguish idiomatic readings from
word-by-word translation. Keep every comparison independent. Reuse exactly
the six previous suites (3–8), two models, flags and strict gates above;
no additional inference pass or new sample within this authorization.
They are **all development data** for this iteration, not an unseen test.
A perfect pass, if observed, would establish the fixed-suite score only.

## Additional pass results (last live measurement)

Implementation `c298ec3`, same evaluator and cases as `1b45611`. Each
model/sample pair ran once. **190/192 exact answers (98.96%), not 100%.**

| Model | 3 | 4 | 5 | 6 | 7 | 8 | Total |
|---|---:|---:|---:|---:|---:|---:|---:|
| DeepSeek V4.1 Flash | 16 | 15 | 16 | 16 | 16 | 16 | 95/96 |
| GLM 5.3 | 16 | 16 | 16 | 16 | 15 | 16 | 95/96 |

- 144/144 links, 95/96 positive retrievals and zero baseline or contrast
  hits. The prompt and tool agreed. 94/96 exact positive answers and
  96/96 exact fallbacks. No failed final requests. Four comparisons
  recovered on retry (one truncated response, three invalid responses).
- DeepSeek, sample 4, second preferences paraphrase: two true votes and
  one false. No target reached the model and it returned unknown.
- GLM, sample 7, second administration paraphrase: all three votes true,
  the correct reviewed answer was supplied without optional subject/property
  spans, but the model returned unknown. This does not establish why.
- Those two strict commands exited 1. The ten other commands passed. The
  original 64 questions scored 63/64. Do not combine GLM's previous result
  with the latest DeepSeek result, or infer general reliability from this set.

## Offline follow-up: missing question fields

The grounded, exact-fallback and additional passes include 270 positive
retrievals across 34 model/sample logs. Subject and property were present
for 15 of 43 retrieved questions containing a straight or curly apostrophe,
versus 200 of 227 without one. These counts include repeated probes.
They describe **context availability**, not answer accuracy or causation.
The traces retain votes and presence flags, not the raw model-suggested
spans. In particular we cannot reconstruct why GLM lacked those fields on
the sample 7 miss or whether supplying them would change its answer.

An offline regression reproduced a separate, deterministic problem: the
validator rejected even a verbatim name with an internal apostrophe.
It now accepts internal apostrophes and, when only the glyph differs,
can copy a unique matching span from the current question. Tests check
unchanged spelling, ambiguous matches and the three-vote floor. Replaying
the 544 recorded final vote arrays through the label selector reproduced
270 hits and 274 abstentions, including both two-vote misses. That verifies
unchanged selection only. No live calls were made for this patch. The
190/192 score above belongs to the previous implementation, not a new run.
