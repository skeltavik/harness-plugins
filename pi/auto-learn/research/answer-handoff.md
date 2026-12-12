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
