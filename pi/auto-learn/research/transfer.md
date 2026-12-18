# Reusing a reviewed correction in a fresh session

## Measurement on 14 December 2026

The baseline was a separate copy of the integrated Auto-Learn working source immediately before this change. Both runs used the same Node 26.14.0, Pi 1.10.0, in-memory session manager, scripted assistant, review choices, synthetic facts, prompts and scoring code. The [six new cases](../eval/transfer-cases.json) were fixed before implementing the matcher. Their SHA-256 is `8e057fe1f5d0e4ae765d1c1ba584bb04982907ff6f69fd9404486785a73bb1bf`. This small evaluation is independent of the three original examples. It was designed during development and is not a blinded external benchmark.

Run from the Auto-Learn package directory with frozen dependencies in a disposable environment.

```sh
node eval/transfer.mjs
node eval/semantic-pairs.mjs
npm run eval
node --test tests/local-cues.test.mjs
```

[The session runner](../eval/transfer.mjs) starts with learning off, then teaches three distinct questions per case through the normal suggestion and approval UI. Another Pi session receives the new prompts. A scripted assistant echoes the only reviewed result in the current effective system sections or says it does not know. It cannot see the labels. The runner sends the correction again after a miss or error and declines additional training during evaluation. Both arms use the same rule. Pi sends incremental system sections, so the reader uses the SDK's merged view. A separate enabled project gets the same probes. There are no real model calls.

| Scored event | Before | After |
| --- | ---: | ---: |
| Learning disabled, answers retrieved | 0/24 | 0/24 |
| Same construction, different day | 3/3 | 3/3 |
| Original paraphrases | 0/3 | 3/3 |
| New phrasings | 0/18 | 12/18 |
| Additional corrections actually sent | 21 | 6 |
| Wrong fact on answer probes | 0/24 | 0/24 |
| Wrong fact on controls | 0/33 | 0/33 |
| Facts leaked into second projects | 0/24 | 0/24 |

One control asks for the other trained subject in the same project. Its own correct result is allowed. The other controls cover ordinary follow-ups, changed subjects, different properties and temporary conditions. A separate local permutation test retrieves eight shuffled values, rejects 40 name, property, exception, mixed-subject and negation controls and abstains on a shared generic noun. The suite also checks a contradictory fourth vote, a disputed vote with three other supporters, an exact abstention, expiry, reset, no extra votes on replay, and missing or revoked permission. The three new mixed-language hits retain a literal shared term. They do not demonstrate translation.

## What changed

The initial order-sensitive matcher requires equal sequence length, then unanimous votes after individual term deletions. The English prompt expanded from 6 to 15 words with only *copper* shared. The Dutch prompt expanded from 6 to 14 with no exact shared word because *koper* was inside *koperzending*. The Japanese prompt grew from 9 to 21, with three shared particles and 銅. None of the reviewed values contained useful lookup terms. The original thresholds and order checks remain intact.

The new [local matcher](../src/local-cues.mjs) can use a subject from the original question together with a separate term close to the answer in the approved correction. Examples include *copper* and *destination*, *koper* and *bestemming*, and 銅 and 宛先. It prefers names or early stable terms and supports bounded prefix matches for longer lowercase compounds. Only a whole lookup word can match a prefix. It rejects several forms of quoted, negative and conditional wording. Each approved question contributes at most one vote per pair. Ties across labels, negative or disputed evidence on a matching pair and insufficient support abstain. A candidate is a search suggestion. The assistant must still check its relevance. No existing calibrated decision, direct text hit, exact training signature or comparison grant is overridden.

Only explicit links in the two review dialogs create these cues. The SQLite rows hold scoped keyed digests, including limited compound prefixes, and cascade on deletion of the original example. The key is local to the same store. Digests limit incidental disclosure but do not protect against a reader with the key. Recognition is approximate. Common words, qualifiers, compound prefixes and tokenization can still cause errors. The framing and exclusion lists are incomplete. No lookup can approve or write a fact.

## The six remaining abstentions

The originally assigned positive labels are unchanged for scoring. Some are questionable when the precise property matters.

| New question | Training subject and property | Missing or changed evidence |
| --- | --- | --- |
| Waar bewaar ik de notulen van Bracken? | Bracken minutes, storage location | The name survives. The storage words are translated. |
| Hoe laat moet Oriole aanwezig zijn? | Oriole rehearsal, start time | Arrival may precede the start. |
| 花のイベントではどこに並びますか？ | Cherry exhibition, reception location | A flower event may refer to another show. The queue may be elsewhere. |
| Who signs off the Mirador drawings? | Mirador plans, reviewer | Sign-off authority may differ from review. |
| Who is in charge of Magnolia reservations? | Magnolia bookings, coordinator | Plausible equivalent. No shared property word. |
| Who should I call about an Aster reservation? | Aster bookings, coordinator | A phone contact may differ from the coordinator. |

## Separate semantic contract check

[The simulator](../eval/semantic-pairs.mjs) feeds each remaining prompt controlled parser outputs through the opt-in Pi adapter fixture. The original local run stored no normalized pairs. Even a forced matching pair on the current query then yields 0/6. With three separately tagged examples per case, forcing both fields to match yields 6/6. Changing only the property yields 0/6, changing only the subject yields 0/6, supplying crossed incomplete matches as aliases yields 0/6 and explicit null yields 0/6. The 72 parser responses are scripted, including training and follow-up turns. These checks measure storage, isolation and matching only. They provide no estimate of semantic recognition.

For genuine translations, enable semantic normalization before teaching and verify the subject and requested property on independent cases. A different option is explicitly consented question comparison, which stores bounded plaintext and sends it to the selected model. Neither option is enabled automatically. Questions with different roles or ambiguous scope need clarification. No synonym table or answer mapping was added to the plugin.
