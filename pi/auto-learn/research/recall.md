# When should learned recall overrule text search?

An approved fact may contain the answer without containing any of the project's words for the problem. Full-text search then misses it. A single similar example can recover that fact, but can also retrieve it for an unrelated question. We tested whether corroboration and deliberate removal of query terms could preserve useful overrides while reducing those mistakes.

## Research basis

Reflexion studies how an agent can use task feedback stored across attempts. It motivates keeping reusable feedback outside the model weights. The session model interprets a user's correction and associates the original question with a reviewed fact or an abstention. The replay scripts the model's tool decisions, so it measures the downstream fit and retrieval, not live feedback interpretation. [Shinn et al., Reflexion](https://arxiv.org/abs/2303.11366)

Huang et al. found that intrinsic self-correction can degrade reasoning in their experiments. That result motivated an independent label for our tests. A writer's confidence and an absence of user complaints supply no labels. [Large Language Models Cannot Self-Correct Reasoning Yet](https://arxiv.org/abs/2310.01798)

Khandelwal et al. showed that nearest-neighbor memory can improve language modeling and adapt to a domain without more training. Their method uses learned representations for next-token prediction. Our local experiment uses overlap between keyed terms to select a fact. [Generalization through Memorization](https://arxiv.org/abs/1911.00172)

## Experiment

For each project the plugin fits a selective retrieval rule. A label identifies an approved fact or requests abstention. Each teaching operation holds out each distinct example in turn, tests Jaccard thresholds of 0.75, two thirds and 0.5, and chooses the one with the most correct overrides among those with zero observed errors. Ties favor the stricter threshold. Zero coverage keeps learning inactive.

At prediction time the rule votes on the complete query and on every single-term deletion. Each variant needs at least two qualifying examples and unanimous support for the same label across all variants. ICU segments Unicode words, including text without spaces. Eligible examples must have the same token count as the original query and preserve the order and multiplicity of their shared terms. The algorithm uses no language-specific word lists. Insufficient support falls back to full-text search. A supported abstention suppresses the result. A predicted fact is checked again for project, expiry and dismissal before use. The thresholds are design choices tested on the fixtures below.

| Offline experiment | Control | Learned recall |
|---|---:|---:|
| Correct outputs on six unseen questions through the Pi adapter | 2/6 with full-text search | 4/6 |
| Correct overrides on 32 answerable generated probes | 32 with single-neighbor recall | 32 |
| Wrong overrides on 96 generated controls | 64 with single-neighbor recall | 0 |

The adapter experiment introduces a conflicting label after the initial fit and checks that the formerly successful override is withdrawn. It also checks project isolation, the recall tool, and restoration of the control after reset. The generated experiment uses eight invented vocabularies, 24 training questions and 128 probes. The controls include negation, weak overlap and unrelated queries. Both arms receive the same hashed Unicode words. The control uses unordered overlap. The calibrated arm also checks sequence compatibility. This comparison measures the combined effect of those choices.

Run `bun run --cwd pi/auto-learn eval` from the repository root. CI runs assertions on both experiments.

## Interpretation

The generated probes share templates. They exercise specific failure mechanisms and do not estimate accuracy on naturally occurring questions. Leave-one-out scores select a threshold on the project's existing labels, so those scores are optimistic as an estimate of future performance. The sequence guard gave up two correct predictions on reordered queries in the six-question experiment. An earlier English/Dutch word-list prototype scored 6/6 on that fixture. The shipped rule favors fallback on unfamiliar word order. It can miss synonyms and inflections, and a substitution at the same position can still change meaning. Separate end-to-end fixtures exercise English, Dutch, Spanish, Arabic, Hindi, Japanese, Chinese and Thai with localized month names. Those fixtures establish compatibility for the tested examples. A prospective project trial should score new questions against independent human judgments and record useful overrides, wrong overrides and fallback frequency.
