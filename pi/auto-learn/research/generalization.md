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
