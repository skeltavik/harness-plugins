# Out-of-domain evaluation plan

This check separates semantic retrieval from the previous transport pilot.
Freeze production code, prompt, thresholds and scoring rules in Git **before**
writing the new questions. Do not tune a failed case and report its rerun as
unseen. A future revision needs new questions for a fresh estimate.

- Four independent synthetic projects: software development, infrastructure,
  administration and personal preferences. No real user data.
- Per project, three distinct training questions are explicitly associated
  with one reviewed, opaque answer. Use two new paraphrases (including a
  language change), one changed subject and one changed property. No copying
  the answer into a query. Use the same cases for both models.
- Use the existing OpenCode Go test models for normalization. The project
  stores, host and association actions are scripted; do not script model
  interpretations. No feedback judge, embedding provider or answer generator
  participates in this component test.
- Record baseline retrieval without semantic lookup, intent coverage, positive
  retrieval and false retrieval on contrasts. Do not credit a baseline hit
  to semantic lookup. Report misses and errors rather than dropping them.
  Default settings only. Aim for all eight paraphrases and no contrast hits
  per model. The sample is small and not a production accuracy estimate.

## First run: one exact key

Production code was frozen at `a432c17`, then the questions were committed at
`cb8462d`. The two OpenCode Go trials used the Pi registry, real normalization
requests and synthetic training labels. Neither model had any baseline hits,
transport errors or false retrievals on the eight contrasts.

| Model | Tagged labels | Software | Infrastructure | Administration | Preferences | Total |
|---|---:|---:|---:|---:|---:|---:|
| DeepSeek V4.1 Flash | 12/12 | 0/2 | 0/2 | 1/2 | 0/2 | 1/8 |
| GLM 5.3 | 11/12 | 0/2 | 0/2 | 0/2 | 0/2 | 0/8 |

The old transport result did not generalize. In seven of eight model/project
combinations the three labels did not share one identical normalization.
This run informed the next design; these questions are no longer unseen.

## Second protocol

Keep the same sample size, model choices, default thresholds, domains and
scoring. Freeze the revised implementation before creating an entirely different
second sample. The revision allows equivalent **complete** lookup keys. An
original example still votes at most once and any disagreement vetoes recall.
Report this sample separately; different questions do not make a paired A/B test.

## Second run: equivalent keys

The revised production code was committed at `ae828eb`, followed by the new
sample at `e378dcf`. With the same settings, neither model retrieved the target
on any of its eight contrasts. Both had zero baseline hits and zero recorded
probe errors. The eight-positive target was **not met**.

| Model | Tagged labels | Software | Infrastructure | Administration | Preferences | Total |
|---|---:|---:|---:|---:|---:|---:|
| DeepSeek V4.1 Flash | 11/12 | 1/2 | 0/2 | 1/2 | 2/2 | 4/8 |
| GLM 5.3 | 7/12 | 2/2 | 0/2 | 0/2 | 0/2 | 2/8 |

GLM's three primary keys were not identical in the software case, yet both paraphrases
retrieved the target via equivalent keys. In infrastructure, DeepSeek abstained
on one training question and GLM on two, so neither could reach three votes.
The rule intentionally did not turn missing evidence into positive votes.
The absence of false hits here is not evidence that the scores transfer to
other domains or providers. Semantic recall is experimental and off by default.

## Reproducing the component test

Use the checkout containing the relevant version of the normalizer. At
`3868886` the runner accepts just the model selector and uses sample 1. At
`e378dcf` pass `2` for the fresh sample. A run against sample 1 with the new
normalizer is a development check, not a held-out result.

```sh
cd pi/auto-learn
node eval/generalization.mjs opencode-go/deepseek-v4.1-flash 2
node eval/generalization.mjs opencode-go/glm-5.3 2
```

These commands use Pi's configured model runtime and can incur charges.
Only synthetic messages are submitted. The script runs the actual plugin
handlers against disposable stores. It checks prompt and tool agreement,
reports baseline hits, and records the local group number of each primary
normalization, not raw model output. Groups restart in every project.
An abstention produces no semantic vote. An incomplete normalization may
retry; `errors` counts probe rows with an incomplete or invalid attempt,
not deliberate abstentions. The separately tested automatic judge and vector
search are disabled here to isolate semantic recall. Normal CI uses no live
model. It checks sample integrity and baseline separation, not live accuracy.
