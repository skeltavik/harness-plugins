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
