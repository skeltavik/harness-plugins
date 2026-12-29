# Changelog

## [0.11.0]

- Turn complete memory markers into interactive superscripts as the answer streams. Hover for a preview or open Facts before the answer finishes. Keep the existing footer renderer for completed answers and views without a composer.

## [0.10.1]

- Click, tap or activate a superscript with the keyboard to open Facts directly at the selected note. Hover and focus previews no longer contain a sidebar button.

## [0.10.0]

- Display inline memory citations as numbered superscripts in finished answers. Preview a current fact on hover or keyboard focus, pin the card by clicking or tapping, and open the answer’s facts in a session side pane. No additional inference, stored notes or data migration.

## [0.9.1]

- Support local Dutch-to-English storage on Linux with an optional isolated translator. Dreaming skips findings that cannot be translated or verified as English.

## [0.9.0]

- Prioritize relevant corrections, decisions and preferences. Recognize Pi Roam UI tasks and short same-session follow-ups; keep stronger matches when lower scores tie.
- Add a single optional, app-confirmed pinned note. Keep the existing personal library schema and share the automatic quote budget across inputs. Never treat a pin as a topical hit or permission.

## [0.8.0]

- Add per-person English memory storage with confirmed, atomic on-device translation of existing notes. Preserve approvals, history and links. Apply the same setting to app and agent writes, captures, Dreaming and sweeps.
- Use English topic labels and distinguish a list of recurring technologies from conflicting single-value claims. Multiple technologies can be approved independently, including older Dutch topics.

## [0.7.0]

- Retain activities, explicit reasons and decisions through local review and confirmed sweeps. Keep requests and goals distinct from actions taken. No extra inference calls or automatic permission changes.
- Show contextual notes with their approval status in the topic inspector and expose supporting note IDs via inspect. Existing notes are not overwritten.

## [0.6.0]

- Add separately confirmed historical AI analysis for project, technology and preference patterns across live sessions. One bounded tool-free request, local filtering, evidence validation and draft-only results. No change to automatic learning or the local-only sweep.

## [0.5.0]

- Add a separately confirmed, local historical sweep of the requesting person's main chats. Filter and deduplicate candidates before adding drafts, with access rechecks and a privacy cutoff after edits and deletions.
- Return detached note, edge and event data from the legacy read actions so they remain usable after the store transaction ends.

## [0.4.1]

- Put the interactive memory graph first. Give new users a chat example instead of a wall of controls.
- Add a short topic overview of approved memories and a recent view with related notes. A new manual draft opens immediately for review.
- Move optional features and advanced tools into Settings. English and Dutch layouts adapt to smaller screens. Learning, consent, storage and model use are unchanged.

## [0.4.0]

- Extend the existing per-person library to 2,048 notes. Add an offline Dutch/English concept index, BM25, graph and time signals, reranking and bounded evidence for Recall and Reflect.
- Derive observations, topic models and Markdown pages from approved notes, with evidence IDs, confirmation dates and conflict signals. Add saved questions, entity aliases and directed relations.
- Distinguish archive, replacement, restoration and permanent deletion. Add private reference collections with document and line citations, separate from personal evidence.
- Extend optional Thoughts with screened task topics and completed work categories. Keep Dreaming's existing consent and request ceilings. No new inference service.
- Add English and Dutch Elanor navigation, a directed graph, document import, Markdown export, history and usage metrics. Existing library, protection, reminder and Dreaming schemas stay intact.

## [0.3.0]

- Resolve all placed Durable inputs, including steering, for one authenticated person. Deduplicate captures and recall, and enqueue eligible Dreaming inputs separately.
- Screen writes locally with Memory Defense, per-person redaction or blocking, scoped numeric-ID exceptions and a bounded audit without raw values.
- Add optional local Thoughts: file-topic reminders, exact approved quotes, session-scoped feedback and stale-note suppression. No additional inference requests.
- Add Dutch and English Elanor controls and main-agent commands. No data migration or automatic activation of optional features.

## [0.2.0]

- Optional hybrid Dreaming: review eligible completed turns after five quiet minutes with a bounded session-model request or local extraction.
- Add a restart-aware schedule, personal quotas, evidence counts, conflict flags and cancellation via Async Workloads.
- Add chat and Elanor controls. Existing libraries stay intact and Dreaming starts off.

## [0.1.0]

- Personal, opt-in Auto-Learn across Pi Roam sessions, with a main-agent tool and in-chat consent.
- Reviewed recall, local proposal screening, revision-checked edits and deletion.
- Elanor knowledge graph with optional 3D navigation, live activity, search, review and retained history in English and Dutch.
