# Answer handoff: paired evaluation protocol

Freeze the new handoff, this protocol and scoring before designing sample 4.
Use sample 3 as a regression and a new four-domain, two-language sample
with distinct subjects and properties. Run both via OpenCode Go with GLM 5.3
and DeepSeek V4.1 Flash in chain mode. As in [comparison](comparison.md),
script the initial uncertainty, literal correction and acknowledgment. Use
the live judge, real comparison handler and an isolated live answer request
per condition. This is not a full agent conversation.

For each probe, reuse the **same retrieval**. Compare the previous handoff
(at a5a7e57) reconstructed from the returned values against the plugin's
actual new answer or miss section. Leave the answer task, session isolation,
model settings, scoring and query unchanged. Alternate which condition goes
first within each probe type. No retries for answer generation. The scoring
key is never sent. Require the exact value (ignoring a final period) or a
single question mark when unknown. Inspect synthetic mismatches separately;
do not regrade them. Count missed and incorrect retrievals, failed requests,
paired gains and regressions, not only total answers. Aim for 16/16 without
any false hits. These are small, stochastic samples, not a general guarantee.

## Results

Implementation and protocol: `d006d58`. Fourth sample: `85b15fb`. Before
inference we replaced a synthetic software value containing "runner": the
word alone triggered full-text search on a contrast. All four samples must
pass the offline no-baseline check. This isolates semantic retrieval, **not**
the case where misleading lexical matches take precedence. There is a
separate regression test for identifying those as search results.

| Sample | Model | Links | Positive hits | Previous answers | New answers | Gained / lost |
|---|---|---:|---:|---:|---:|---:|
| 3 (seen) | DeepSeek V4.1 Flash | 12/12 | 7/8 | 14/16 | 15/16 | 1 / 0 |
| 3 (seen) | GLM 5.3 | 11/12 | 6/8 | 11/16 | 13/16 | 3 / 1 |
| 4 (new) | DeepSeek V4.1 Flash | 12/12 | 6/8 | 13/16 | 14/16 | 1 / 0 |
| 4 (new) | GLM 5.3 | 12/12 | 8/8 | 14/16 | 16/16 | 2 / 0 |

No target on any of the 32 contrasts. No answer transport failures. The
paired score went from 52/64 to 58/64. All seven gains were on negatives
(25/32 to 32/32): GLM expressed uncertainty with unwanted extra prose five
times; DeepSeek supplied two unsupported guesses. The new handoff fixed
both kinds of error in this run. **Positive answers did not improve**:
27/32 to 26/32. GLM returned unknown despite a correct infrastructure hit
in sample 3. Do not equate exact-format compliance with factual accuracy.

Retrieval also varied relative to the earlier unpaired study. GLM skipped
one software correction in sample 3, so all four software lookups lacked
a comparison batch (the runner reports these as missing lookups and in
`errors`, not transport failures). DeepSeek matched only two out of three
examples on one software and two preference queries. Neither handoff
supplies the missing values. Both DeepSeek conditions guessed incorrectly
on the missed software question. The three-example floor remains intact.
The original unpaired GLM run kept no answer text, so its two contrast
mismatches cannot be classified retrospectively.

## Reproduce

Billable, synthetic data only. From `pi/auto-learn`:

```sh
model=opencode-go/glm-5.3 # or opencode-go/deepseek-v4.1-flash
node eval/generalization.mjs "$model" 3 chain --paired --show-misses
node eval/generalization.mjs "$model" 4 chain --paired --show-misses
```

Omit `--show-misses` to avoid printing up to 200 characters of each
nonmatching synthetic answer. No question text from the training batch is
copied into the answer section. A separate offline Pi session test checks
that a matched turn followed by a miss updates the actual system sections.
