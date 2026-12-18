# Direct comparison: protocol

Freeze the production comparator, scoring and this protocol before creating sample 3.
Recheck both previously seen samples with scripted links (regression only). Use
a fresh third sample in the same four domains with new subjects and properties,
three training questions, two paraphrases including a language change and
two contrasts each. For sample 3 use reviewed synthetic answer values of
at least three distinct word tokens so literal verification is possible.

Run DeepSeek V4.1 Flash and GLM 5.3 through Pi. Each domain gets a separate
temporary store. No calls to tools by a live model. In chain mode script
the initial "Unknown.", the literal correction and acknowledgement. Let the
actual settled-turn handler and live judge link each correction. Measure links
out of 12, additional retrievals out of 8 positives, false hits out of 8
contrasts, and prompt/tool agreement. Send each fresh test question and
the real retrieved section (if any) to a fresh live answer request. Score
exact values ignoring one final period, and a single ? on negatives. Targets:
12 links, 8 hits, no false hits, 16 correct answers per model. Missing calls
or errors are not successes. Report misses without changing the sample.
This is a test of the opted-in comparison path, not digest-only recall,
real-world human feedback, a full Pi agent, or projects with many answers.

## Findings

Comparator and evaluation plan: `9c813d2`. New sample: `e0dddae`.
The first runs used the original strict JSON array format without a retry.
Counts are for one run per model. The same small sets of synthetic messages
are used for both models. No positives or contrasts hit the local baseline.

| First run on sample 3 (chain) | Live links | Paraphrases retrieved | False hits | Exact positive answers | Correct ? | Median lookup |
|---|---:|---:|---:|---:|---:|---:|
| DeepSeek V4.1 Flash | 12/12 | 8/8 | 0/8 | 8/8 | 8/8 | 2.27 s |
| GLM 5.3 | 12/12 | 8/8 | 0/8 | 7/8 | 6/8 | 0.70 s |

The prompt and tool agreed. Neither model had an invalid comparison on this
sample. GLM did **not** meet the answer target (13/16): one software probe
got ? despite receiving the right value, and two negative probes did not
produce exactly ?. Neither was given the target on those negatives.
The runner records categories, not the text of nonmatching answers.
Lookup times include prompt preparation and tool readback, not subsequent
answer generation or feedback judgment.

### Earlier samples, scripted associations

| Model | Sample 1 hits | Sample 2 hits | False hits across both |
|---|---:|---:|---:|
| DeepSeek V4.1 Flash | 7/8 | 8/8 | 0/16 |
| GLM 5.3 | 7/8 | 7/8 | 0/16 |

One GLM software comparison on sample 2 had invalid output. These are
regressions on seen questions, not evidence from a fresh benchmark.
The [digest-only figures](generalization.md) remain separate: approving
direct comparison changes what is retained and sent to the model.

### Multi-answer stress check

At `10b34eb`, after adding one bounded retry for incomplete comparisons and
clarifying the evidence section, we reused sample 3 with four active facts
and twelve interleaved scripted labels in each disposable project. This is
a development check, not an independent rerun or proof that the changes
caused any particular difference.

Both models retrieved the requested fact on 8/8 paraphrases, returned no
fact on 8/8 contrasts and selected zero other facts. Both scored 14/16 on
final answers. DeepSeek returned all eight positive values but had one
nonmatching negative reply and one incomplete answer request on a negative.
GLM missed one positive and one negative reply. One GLM comparison initially
returned an invalid response and recovered on retry. The runner's `errors`
field counts probes with invalid or missing lookup attempts even if a retry
succeeds; answer failures are scored separately.

## Reproduce (billable; synthetic data only)

From `pi/auto-learn`, run with either model selector:

```sh
model=opencode-go/deepseek-v4.1-flash # or opencode-go/glm-5.3
node eval/generalization.mjs "$model" 1 compare
node eval/generalization.mjs "$model" 2 compare
node eval/generalization.mjs "$model" 3 chain
node eval/generalization.mjs "$model" 3 pooled
```

Check out the relevant revision to reproduce the first-run protocol. Later
runs on any of these samples are regression tests. Provider output can vary.
Normal test and inventory commands make no live requests.
