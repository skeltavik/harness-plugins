# Adaptive evidence for question comparison, 14 December 2026

**One approved question-to-fact link started a comparison and supplied the right reviewed value in a new Pi session.** This is a result about the production retrieval path with scripted semantic judgments. The [last paid run](go-trial-final-2026-12-14.md) predates the change. There was no new provider call.

## Decision and privacy

- Comparison remains off by default. In proposal mode, approve `/autolearn memory compare on` for this project and session model. This permits storage of up to 24 future labeled questions in plaintext and transmission with a later message, potentially after one link. Old permissions do not authorize an earlier request. Re-enabling comparison removes stored questions and associated confirmations.
- The terminal presents the question, correction and reviewed value together. Only **Link reviewed fact** after independent feedback review or **Link fact** under `/autolearn memory suggest on` can establish the stronger evidence. Skip is the default. Approval of a fact by itself, the conversational confirmation tool, direct store seeding, an automatic judge or an old label supplies no such evidence. A repeated manual correction can establish missing provenance under the new grant.
- A separate database row holds the approval route and a keyed digest binding project, grant, question, label and fact revision. The correction and answer transcript are absent. The row references the existing question record. This guards against accidental mismatches. It does not defend against someone controlling the database and its key.
- On a local miss, one valid confirmation can start comparison. Only questions go to the selected comparator. One example must independently match subject, requested property and scope without any inferred relationship. Two distinct non-overlapping verbatim spans of the current question must ground the result. A conflicting label, abstention, dispute or ambiguous rival on the same pair blocks the shortcut. No votes can be combined across different examples. Selection rechecks the batch, project, grant, model binding and current fact.
- The shortcut is conservative about question form, quotes, negations and temporary wording. It expects one question ending in a question mark, a screened correction and a current reviewed fact. Local exclusions are incomplete across languages. Semantic judgments can still be wrong. Explicitly structured conflicting facts or pending replacements can suspend eligibility. Free-form contradictions cannot always be recognized.
- Changing, deleting, expiring or dismissing the fact invalidates the association for comparison. Disputes, window eviction, `memory reset` and `memory compare off` invalidate the stronger evidence. Resetting examples or turning off comparison does not delete the underlying fact. Ordinary text search may still find it. Settings and grant checks are scoped to the project.
- Weak matches still need three distinct examples by default. Explicit support values, including three, and legacy threshold records keep the fixed rule. A reset of all thresholds restores defaults. Existing local text hits and calibrated abstentions take precedence. Digest-only matching, word cues, embedding transport and fact approval have no new privileges.

## Paired offline study

The [runner](../eval/adaptive.mjs) used Node 26.14.0, Pi 1.10.0, disposable directories, a fresh resource loader and a real Pi session per exchange and probe. Only the reviewed fact was seeded. Every relationship came from a correction followed by a scripted operator accepting a real extension dialog. The test reopened the database, checked the linked ID and read the actual answer context in new sessions. It used the same runner, input order, approvals and scripted comparison verdicts before and after the change. [Measurements and hashes](adaptive-2026-12-14.json) include both runs.

The independent fictional observatory scenario had English, Dutch and Spanish training questions, French and Dutch positive probes and seven controls per arm. These covered arrival versus start, a different role, changed property, changed subject, a one-day exception, negation and ambiguity. The controls received explicit synthetic vetoes when comparison ran. The scorer checked the supplied fact, without credit for guessing an answer.

| Confirmed links | Comparisons before → after on nine probes | Correct positive retrievals before → after | Wrong retrievals before → after |
| ---: | ---: | ---: | ---: |
| 0 | 0 → 0 | 0/2 → 0/2 | 0/7 → 0/7 |
| 1 | 0 → 7 | 0/2 → 2/2 | 0/7 → 0/7 |
| 2 | 0 → 7 | 0/2 → 2/2 | 0/7 → 0/7 |
| 3 | 9 → 9 | 2/2 → 2/2 | 0/7 → 0/7 |

With one or two links the temporary and negated questions were excluded before comparison. The three-example route used the ordinary comparator. Every arm also tested a separately enabled foreign project and a lookup after forgetting. Neither produced a comparison or a hit. Additional regression tests isolated role changes, conflicts, revocation during inference, expiry, invalid evidence, strict settings, automatic votes, skipped approvals and unverified legacy links.

## What was replayed

The [archived final trial](go-trial-final-2026-12-14.json) contains first and second Jev scores for the three natural corrections. All three original prior replies were exactly `?`. Replaying those six numeric results through the classifier adapter and using the same scripted approval policy reproduced the English and Spanish links. Dutch remained ineligible. Fresh dialogs created new evidence under the new grant. No old record was silently promoted.

The two-link live run recorded **zero** comparison outputs on the three later questions. The archived prefilled diagnostics used three links and do not supply those missing responses. With hypothetical aligned votes and synthetic spans, the two-link replay started 0 → 3 comparisons and supplied 0 → 3 values. The actual live-model answer rate for this version remains unknown. The independent word-cue trial still retrieved 18/24 historical targets with zero false hits on 33 controls.

## Reproduction

From the repository root run `npm run check -- pi/auto-learn`. From this package run `node eval/adaptive.mjs`, `node eval/transfer.mjs`, `node eval/semantic-pairs.mjs`, `npm run eval` and `node eval/go-trial.mjs --check` under disposable home and Pi directories. Typecheck, 44 focused tests and all 151 tests passed. The preflight used zero requests.

The baseline was a disposable copy of the pre-adaptive source. Its reconstruction patch remains outside this branch. The results describe the historical source hashes in the measurement files. The current runner reports the number of examples in each comparison. Offline preflight uses the installed Pi SDK. The historical live protocol still requires Pi 1.10.0 and separate approval.

A subsequent release check found that the independent local word-order path could still return a learned value from three examples when the operator had set support to four. The candidate now checks fixed support on that path as well. A regression test covers the failure and reset. This does not change the recorded trial results.

The isolated branch passed 152 tests including 45 focused checks on the frozen Pi 1.8.0 development SDK and a separate compatibility run on Pi 1.10.0. Both versions produced the same offline matrix. The fixture wrapper ignores inherited Auto-Learn storage overrides during registration. No additional live inference was performed.
