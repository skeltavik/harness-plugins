# 001 — Pi owns retries; Rook owns autonomous follow-ups

Decision: ship an extension for interaction and a thin guarded SDK host for unattended runs. Do not retry from agent_end. Do not treat a thrown extension error as a transport veto.

Run `npm run check -- pi/rook` from the repository root after installing the locked dev dependencies in pi/rook. The fixture uses a real Pi 1.10.0 session, disposable profile, in-memory session manager, explicit extension factories, no project resources, inert authentication and a substituted stream function. No hosted provider is used. It counts requests after payload transformation and an abort check. It cannot prove the behavior of a remote provider or a transport that ignores cancellation.

| Case | Requests | Observed behavior |
|---|---:|---|
| Normal / Bad Request | 1 each | agent_end → agent_before_settle → agent_settled |
| Empty length, valid boundary | 2 | Pi compacts after agent_end and retries before settlement |
| Empty length, cancelled compaction | 1 | session_compact_failed; no Pi retry |
| Throw in before_provider_request | 1 | Error reported; Pi still offers payload to transport |
| ctx.abort before fake dispatch | 0 | Signal honored; settlement proposal skipped |
| Active abort (Escape equivalent) | 1 | agent_settled without agent_before_settle |
| Tool then queued user follow-up | 3 | One settlement proposal after both |
| Reload | 0 | New session_start, no autonomous prompt |

The extension can decline its own continuations. For hard limits, the SDK host must check outside the extension runner, before invoking the transport and after any provider transformation. A provider bypassing that contract is not eligible for unattended operation. Keep the legacy catalog selected until Rook has functional replacements.
