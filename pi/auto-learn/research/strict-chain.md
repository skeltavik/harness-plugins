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
