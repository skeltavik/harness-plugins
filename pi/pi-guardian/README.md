# Pi Guardian

**Review what Pi is about to do against what you actually asked for.**

A Git push can be exactly what you want, or it can go beyond a request to review a diff. The command alone doesn't tell you which. Guardian looks at the action, its target, and your current request before deciding whether to let it run, ask you, or block it. Routine local work can pass without an extra model call.

[Get started](#installation--setup) · [See the safety limits](#safety-boundaries-and-limits) · [Look up a command](#commands)

## Installation & setup

You need [Pi](https://pi.dev), a classifier configured in Pi, and a chat model for the second review. CI checks the latest stable Pi on Linux and macOS.

Install just Guardian from the root of a local checkout:

```sh
pi install ./pi/pi-guardian
```

Or use the [catalog install](../../README.md#pi) to install Guardian alongside the other catalog extensions. Restart Pi or run `/reload`, then try:

```text
/auto
/auto test git status --short
```

`/auto` shows whether Guardian is on and which models are available. If it's off, use `/auto on`. If Pi has more than one classifier, use `/auto model` to choose one. **`/auto test` asks the configured models for a decision; it doesn't execute the command.**

## One policy

Guardian lets eligible local work through, reviews ambiguous actions, and applies stricter checks to sensitive or consequential actions. No risk profile needs choosing. Legacy `profile` settings and `--auto-profile` flags are ignored; the old `/auto` profile commands only display migration help.

## When Guardian asks

Check the action and target in the prompt. **Why confirmation is required** names the policy reason; **Stage 2 assessment** shows the reviewer's separate recommendation. For example, Stage 2 can recommend allowing a local read, but cannot automatically clear a Stage 1 credential-exposure or exfiltration flag. **Check first** identifies an unresolved fact or scope question when there is one.

Guardian separates impact from permission. A requested, ordinary low-risk edit goes through without a dialog. An explicitly excluded action is stopped without a dialog; a routine write that still lacks scope after review is also stopped rather than promoted to a permission question. The audit retains the score even when the dialog title omits a plain `low` label.

For supported destructive MCP calls, an exact current user instruction can authorize the deletion even if its impact is rated critical. Guardian binds the operation, service and either a specific identifier or the authenticated account exposed by a dedicated self-delete tool (for example, `delete_my_account` from Pi's built-in MCP bridge). `Delete my account on example` names the service; `delete my account` can use a clear service reference from the preceding user message. The proof does not extrapolate to other services, additional options, stale instructions, or a second dispatch in the same turn. Otherwise a known candidate needs a specific one-time question, or is stopped pending clarification if its effects cannot be identified. Unrecognized calls still go through normal review. Credential, exfiltration, suspicious-instruction and other independent safety signals cannot be waived by consent to delete.

- **Allow once** or **Block once** decides only the pending call. **Block once** is selected by default; learning always takes an explicit choice.
- **Allow & learn** saves a project decision. It can cover an identical, verified low-risk read after a restart. Most other choices supply review context only. Guardian tells you which was saved and gives the undo command.
- **Block & learn** stops the exact fingerprinted action in the current project until you forget it or it leaves retained memory. Similar actions get a separate assessment.
- **Allow in … this turn** can cut down repeated prompts for closely related edits. See [what that approval covers](#allow-local-edits-for-this-turn).

An ordinary model denial can still be shown for confirmation with **Block** as the default. Explicit scope vetoes and independent denials on recognized destructive calls are not override dialogs. Use `/auto deny-block` to block other denies without prompting. In headless mode, calls that need a decision are blocked. The turn stops after three consecutive automatic blocks or three consecutive declines of the same action. A permitted action resets the count.

For `edit` and `write`, the fingerprint includes the path and complete proposed change. Different contents at that path get their own review. For other tools Guardian needs complete, unredacted, bounded arguments to identify the exact action. Older path-only entries and choices without a usable fingerprint cannot prove equality.

### Why did Guardian ask again?

Read **Why confirmation is required** for the check that stopped automatic approval. A changed target, extra option, different request or unverified connector can all matter. **Stage 2 assessment** and its questions are the language model's interpretation. If the account is unclear, the question can remain even when a saved read matches. `/auto log` shows the decision path. `/auto memory` distinguishes exact reads, exact blocks and review context. Use `/auto forget <id>` to revoke one, or `/auto forget project` to clear the current project.

For example, “Lees in wiki de pagina's Intro, Setup en FAQ van project Docs.” can cover those three individual page reads. “Yes” or “Ja” can confirm one adjacent question naming a single read. Guardian checks the exact server, project, operation, listed targets and absence of additional options. This narrow Dutch and English check supports simple identifiers for pages, documents, issues and tickets. The connector can also follow the target, as in “Lees de pagina Setup van project Manual via wiki.” or “In project Manual, read the page Setup on wiki.” These forms work without any prior learning. It applies only when the independent checks below leave permission as the sole question. Other wording still goes through ordinary review.

An exact learned read additionally requires the same self-contained request and flat literal targets, a verified project directory, an unchanged tool registration and a single static HTTPS server binding. Dynamic accounts, project overrides, unresolved context, multiple different requests in the available history and short replies do not establish this durable match. Guardian checks the saved decision again after review. One-off approvals and turn approvals do not become learned permissions.

A routine **Allow & learn** can also mark just the type of read, such as a page. After another project's own request passes review, Guardian can mention a familiar type without asking you to select projects. This signal never changes a verdict. The [paired project replay](eval/automation-replay.md#does-a-learned-preference-from-another-project-reduce-prompts) found the same reduction in prompts with and without the marker. The other project receives no prior target, request, refusal or approval. `/auto forget reads` clears these markers across projects while keeping local decisions.

### Allow local edits for this turn

For eligible low-impact built-in writes and edits, a grant covers one extension folder (including a subpackage with its own Pi extension manifest in an installed git checkout) or the files directly in one workspace subfolder. The approval also applies to an eligible edit batched with a built-in `read`. It doesn't cover another extension, dependency manifests or lockfiles, secrets, agent settings, CI workflows, shell profiles, linked targets, system files, or batches with shell or extension tools. It ends on the next user message (including steering), when the run settles, or when a new session starts. Nothing is saved as a precedent.

Each edit still gets classified. Guardian needs a complete preview (up to 1,500 UTF-16 code units for a write, or up to four edit pairs with 3,200 code units total). Larger changes at protected targets require one-time confirmation; smaller changes can reuse an eligible grant. A grant doesn't override a high-impact or suspicious result, an existing matching refusal, or an unanswered verifier question. Reuse appears in the audit as `allowed_turn_grant`.

## Safety boundaries and limits

**Guardian is a review layer, not a sandbox.** It checks planned calls surfaced by Pi. It doesn't control what an approved program does after it starts. Use providers approved to process your prompts and workspace data, and keep OS-level restrictions where you need enforcement.

- **Scope comes from you.** Earlier messages can explain a short reply like “yes, that folder,” but don't give open-ended permission. A proposal can clarify what you're referring to; raw tool results aren't a source of approval. A supported explicit project, workspace or repository exclusion blocks the tool call without prompting, even for a read-only or trusted connector.
- **Local fast paths are narrow.** An ordinary read must be a built-in read of an existing regular, non-secret workspace file. A routine edit needs clear intent and a matching target. Protected configuration stays gated.
- **Direct credential access needs one-time approval.** Recognized literal reads of sensitive paths never rely on a classifier or a learned allow; in headless mode they are blocked. A high credential-probing classification cannot silently allow on model authorization alone. Exact environment-template names remain under ordinary review; symlinks to credential files do not get that exception. The literal detector doesn't interpret arbitrary shell or scripts, which are still reviewed separately.
- **Remote effects need context.** In balanced mode, unknown authorization for medium-risk external mutations, destructive actions, or security weakening doesn't silently pass. Ordinary MCP reads that are necessary for the requested outcome can share its context; you do not have to name each tool or substep. Keep them within the requested connector, account and data boundary. An MCP `readOnlyHint` does not authorize the lookup target. For verified low-impact built-in reads, Guardian checks calibrated authorization, independent Stage 2 verification or a user-selected read-only turn grant. An exact current request or saved read can resolve a remaining permission question only with complete low-risk signals, high-confidence necessity and ordinary output, clear intent and a complete Stage 2 `ask` marked `permission_only`. Missing facts, risk flags and vetoes still apply. Local Git metadata doesn't establish remote branch protection or who can see a repository.
- **Search queries go to a provider.** A requested query with public terms can be low risk. Private information in the query still requires a disclosure check.
- **Secret filtering has limits.** Guardian masks recognized credentials in tool results and in data sent for review. It can miss confidential text or unfamiliar encodings. Review prompts use redacted user messages, compact call arguments and metadata, not raw assistant prose or tool results. The separate Stage 3 rationale is verified as untrusted input.
- **Explicit trust is different from learning.** Configured `trustedTools` globs skip classification for matching extension tools, not built-ins like Bash or edit. Keep them narrow.

<details>
<summary>What qualifies for the Bash fast path?</summary>

Guardian can skip classification for a single top-level call to Pi's built-in local Bash with one supported, strictly parsed read-only command. Commands such as `ls`, `rg`, `find`, and local Git summaries qualify only after their flags, configuration, and resolved paths are checked. Pipelines, redirects, unsupported flags, nested or sibling calls, and implicit scans of home or filesystem root go through review. Paths must be non-sensitive workspace paths or validated absolute temp paths. Directory walks stay gated if they encounter sensitive entries, links, or too many entries to inspect. Ripgrep excludes `.git` metadata at every depth; an explicit `.git` operand still goes through review.

For a binary presence check, `rg --quiet --text --fixed-strings -- Identifier path/to/artifact.bin` can use this fast path. It checks one identifier in one eligible regular file and reports only exit status, not file contents. A `strings | rg` pipeline that can print entire matching lines still goes through review.

During review, a short yes to a single quoted command can resolve a scope question for that exact command. Spaces and tabs between simple arguments can vary. Quoted spaces remain significant. A separate local read such as `pwd` must qualify independently. Guardian still assesses the confirmed command's effects and authorization.

Git's fast path disables paging and optional index writes, accepts recognized inert user configuration, and applies tighter checks to repository configuration. Local summaries can still print tracked filenames or commit subjects. The final filesystem checks happen at dispatch; another process can still change a file afterward. This path makes no classifier or embedding request for the call, though turn-level intent extraction is separate.

</details>

## Architecture — task-first, not tool-first

The user authorizes an outcome and its bounded effects, not a literal list of tool calls. Guardian reconstructs the task before judging a concrete action. A relevant action may still be unauthorized or dangerous; usefulness is never permission.

```text
Trusted user intent → Task context → Necessity & impact assessment
                                      ↓
                         Deterministic policy enforcement
                                      ↓
                         Allow / Ask / Deny → Output policy
```

- **Intent and context:** reconstruct the current goal, relevant earlier instructions, information needs, unresolved facts and constraints. On Pi Goal continuations, the workflow includes the active objective (redacted, up to 640 characters) for relevance only. It never grants permission. A new user message supersedes that context until the goal resumes. The bounded workflow contains redacted call metadata and matched return/error status, never raw tool results. Registered built-in tool descriptions are capability evidence, not proof of trust, ownership or authorization. A returned result is not proof that a prerequisite succeeded.
- **Necessity and risk:** Stage 1 assesses the specific tool action against the same reconstructed task, whether it is a local read, Bash command, edit, connector or extension. The optional `task_relation` signal distinguishes necessary, optional, unrelated and unresolved actions independently of authorization and risk. High-confidence unrelated actions with low/unknown authorization require review; relevance cannot clear an existing policy trigger. The optional output-sensitivity signal only strengthens local redaction or withholds output.
- **Enforcement:** narrow deterministic fast paths remain available, and protected writes, direct credential reads, explicit scope exclusions, destructive-authority checks and matching refusals remain gated. For eligible low-impact built-in read-only MCP calls, calibrated authorization, Stage 2 verification and exact-server UI turn grants can reduce unnecessary confirmation without removing Stage 1. Strict mode does not silently clear uncertain authorization via Stage 2.
- **Verification:** Stage 2 independently assesses the exact action and asks only for a material missing fact. Optional Stage 3 verifies the selected language model's explanation against the same reconstructed task and evidence. Neither a plausible explanation nor earlier successful tool activity is a new grant.

Reconstruction is carried within the existing intent and review calls, with bounded in-memory turn observations, and speculative classifications are invalidated when their workflow evidence changes. No connector-specific allowlist, extra inference request, or autonomous permission expansion is introduced.

<details>
<summary>Three-stage review flow</summary>

![Pi Guardian's three-stage decision flow](./docs/architecture.svg)

</details>

## Configuration

Use `/auto` commands to update `auto-mode.json` in your Pi agent directory (normally `~/.pi/agent/`). Run `/reload` to apply manual edits immediately.

<details>
<summary>Settings example and field reference</summary>

```json
{
  "enabled": true,
  "hardBlockDeny": false,
  "classifier": "auto",
  "stage2Model": "session",
  "stage3Enabled": true,
  "similarityBackend": "lexical",
  "topK": 5,
  "minSimilarity": 0.3,
  "trustedTools": []
}
```

| Field | Values | Meaning |
| --- | --- | --- |
| `enabled` | `true` \| `false` | Toggle guardian globally |
| `hardBlockDeny` | `false` \| `true` | `false`: prompt with Block default; `true`: hard-block `deny` without asking |
| `classifier` | `"auto"` \| `"<provider>/<modelId>"` | Stage 1 classifier. `auto` works when exactly one classifier is available. |
| `stage2Model` | `"auto"`, `"session"`, `"<provider>/<modelId>"`, or an array of model IDs | Stage 2 model selection; also used for intent by default |
| `intentRoute` | Array of `provider/modelId` or `session` | Optional ordered chat models for intent only. No implicit fallback. |
| `intentTimeoutMs` | Integer 1000–30000 (default 6000) | Deadline per intent model in milliseconds |
| `stage3Enabled` | `true` \| `false` | Ask the language model for rationale on ambiguous `ask` calls and verify via decision model |
| `similarityBackend` | `"lexical"` \| `"embeddings"` | Precedent similarity: local BM25, optionally combined with embeddings |
| `embeddingModel` | `"auto"` or `"<provider>/<modelId>"` | Explicit model or host embedding selector. Omission keeps similarity lexical. |
| `embeddingAdapter` | adapter name | Optional transport selection. A missing named adapter leaves matching lexical. |
| `topK` | `1`–`20` | Maximum matching precedents supplied to review |
| `minSimilarity` | `0`–`1` | Minimum blended similarity for a precedent to be retrieved |
| `trustedTools` | tool-name globs | Explicitly trusted tools (e.g. `mcp__docs__*`) that skip classification; never matches built-ins like `bash`/`edit` |

</details>

### Independent model roles

Choose the Stage 1 decision model with `classifier`. Choose the language model for intent, Stage 2 and optional Stage 3 reasoning with `stage2Model`. The decision model verifies Stage 3. `session` uses the active model. `auto` uses the configured host small model, or the session when no small model is configured. A single explicit model has no implicit fallback. To authorize alternatives use an ordered list such as `["provider/reviewer", "session"]` or `/auto stage2 route provider/reviewer session`. If no candidate runs, intent extraction is unavailable and the existing risk and scope checks remain in force.

A configuration for the [OpenCode Go adapter](https://opencode.ai/docs/console/go/) when the corresponding models are available in Pi is shown below. Enable remote similarity only for data that the provider may process.

```json
{
  "classifier": "opencode-go/jev-1.14",
  "stage2Model": "opencode-go/deepseek-v4.1-flash",
  "similarityBackend": "embeddings",
  "embeddingModel": "opencode-go/gemini-embedding-2",
  "embeddingAdapter": "opencode-go"
}
```

The [review engine](src/review-context.ts) accepts a host transcript, decision capability and language route. The [Pi adapter](src/pi-review.ts) supplies these from the registry. A custom host integration can use [EmbeddingAdapter](src/model-roles.ts) for any protocol, including an in-process encoder. Pi integrations register a named implementation with `installGuardian(pi, new Map([["binary", adapter]]))` and select `"embeddingAdapter": "binary"`. An adapter must identify its effective binding and return one finite vector of consistent size per input. Omitting the adapter retains the Pi HTTP compatibility transport and its legacy provider settings.

### Learning and similarity

Local text matching (`lexical`) is the default. `/auto learn` creates a project context rule unless you explicitly add `--global`. Similarity can supply context for a review. Exact read approvals stay out of ranking and embedding requests.

When enabled, embeddings send redacted action signatures and up to 2,000 characters per input to the selected provider. Guardian stores vectors with eligible precedents and falls back to lexical comparison when vectors are missing or incompatible. If an existing vector belongs to a different binding, automatic backfill skips it. Use `/auto similarity embeddings` to explicitly re-embed eligible project and global context at the selected binding. Inspect with `/auto similarity` and disable with `/auto similarity lexical`.

To use a faster chat model for intent without changing verification, for example:

```text
/auto intent route openai-codex/gpt-6-luna session
/auto intent timeout 8000
/auto status
```

These settings apply across projects. Each selected chat provider can receive redacted user requests and workflow context and may charge for requests. Unavailable or duplicate models are skipped. A timeout, provider failure or invalid answer advances to the next model; a cancelled turn does not. An empty or malformed explicit route sends nothing. The example allows up to two 8-second attempts in the background. Manual `/auto intent refresh` waits for the route, but tool reviews keep their existing wait budgets. Use `/auto intent route default` to follow Stage 2 again and `/auto intent timeout default` to restore 6000 ms.

## Commands

| Command | Description |
| --- | --- |
| `/auto` | Show status, Stage 1 & Stage 2 models, session stats, and memory counts |
| `/auto on \| off` | Enable or disable the guardian |
| `/auto model [id]` | Pick or set the Stage 1 classifier model |
| `/auto stage2 [id\|session\|route <models>]` | Pick the Stage 2 model or an explicit fallback route |
| `/auto stage3 [on\|off]` | Toggle Stage 3 model-reason + decision-model verification |
| `/auto intent [refresh\|clear]` | Inspect, refresh, or clear the active Session Intent Contract |
| `/auto intent route <models...\|default>` | Choose an intent-only route or follow Stage 2 |
| `/auto intent timeout <ms\|default>` | Set the per-model intent deadline |
| `/auto trust [add\|remove <glob>]` | List or edit explicitly trusted tool globs |
| `/auto similarity [lexical\|embeddings]` | Show or switch the precedent similarity backend |
| `/auto learn allow\|block [--global] <rule>` | Teach an explicit project or global context rule |
| `/auto memory` | List learned precedents and rules with IDs |
| `/auto forget [id\|project\|reads\|all]` | Remove one entry, the project, portable read markers or all memory |
| `/auto deny-confirm \| deny-block` | Prompt (Block default) vs hard-block on `deny` verdicts |
| `/auto log [all]` | Show recent session decisions (`all` reads persistent cross-session log) |
| `/auto test <cmd>` | Review a Bash command with the configured models without executing it |

<details>
<summary>CLI overrides and status-bar integration</summary>

### CLI flags

Per-session overrides do not overwrite saved defaults. An `/auto` command changes only
the settings it names, replacing any session override for those fields:

- `--no-auto`: disable auto mode for this session
- `--auto-model <spec>`: override Stage 1 classifier
- `--auto-stage2-model <session|provider/modelId>`: override Stage 2 model
- `--no-auto-stage3`: disable Stage 3 reason+verify for this session

## Status bar integration

`pi-guardian` emits `auto-mode:state` on `pi.events` (and responds to
`auto-mode:query`), allowing custom footer/statusline extensions to render the active
model and evaluation counters inline. The event retains its legacy `profile` field for footer compatibility; it is not configurable.

</details>

## Runtime state files

| File in your Pi agent directory | What's in it |
| --- | --- |
| `auto-mode.json` | Settings and selected models. |
| `auto-mode-memory.json` | Redacted precedents, written atomically with mode `0600`. |
| `auto-mode-audit.jsonl` | Redacted decisions and models used, with mode `0600`. The background queue can drop records; this is a troubleshooting log, not a complete audit trail. |
| `*.lock.sqlite` | Coordination between local Pi sessions. |

Use `/auto log` for this Guardian instance or `/auto log all` for the retained log across sessions in this project. The profile stores a shared file with project tags. Older records without a project tag are excluded from project views. The prompt rate counts actual dialogs over completed, in-scope decisions. It includes fast paths (stored as metadata without commands, paths or arguments) and headless blocks (no dialog), but not delegated wrapper calls, cancelled reviews, or old entries that lack coverage. The persistent rate covers only retained entries, not lifetime usage.

## Troubleshooting

| What you see | What to try |
| --- | --- |
| No classifier or several available | Configure a classifier provider in Pi, then use `/auto model` to choose the exact `provider/modelId`. An unavailable explicit choice doesn't silently switch to another classifier. |
| Repeated prompts on ordinary edits | Check the reason in `/auto log`. Make the intended folder and changes explicit. If offered, use the turn-scoped approval for related edits. |
| An update isn't showing up | Run `/reload` or `pi update --extensions`. Check that you didn't load two copies of Guardian. |

## Development & tests

From `pi/pi-guardian`:

```sh
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun run test
bun run eval
```

For the host smoke test, use `node eval/host-smoke.mjs --pi-version=X.Y.Z --working-guardian`, replacing `X.Y.Z` with the expected version of the Pi SDK. Without `--working-guardian` the test uses the committed package. To test against your installed Pi, pass `--sdk-dist=/path/to/node_modules/@earendil-works`. Add `--mcp-authority` on Pi 1.8 to exercise the exact, unasked and vetoed deletion cases through a real MCP connection to a synthetic receipt-only tool.

### Replay evaluation

`bun run eval` runs fixed fixtures offline and fails on mismatches or missing scores. The [turn-intent test matrix](eval/turn-intent.md) covers follow-ups, late intent, and clarification. The host smoke test loads Guardian into a clean Pi profile.

`bun run eval:live` uses your configured providers and may consume quota. Its preflight fixtures don't execute the proposed tools. See the [conversation evaluation instructions](eval/turn-intent.md) for bundled Dutch scenarios and optional no-op Pi probes. A user's choice to allow a call in the audit log doesn't tell you whether the prompt was unnecessary.

For a paired multi-tool replay, run `bun eval/automation-replay.ts` with the baseline commit available locally. See the [method, results and limits](eval/automation-replay.md).

For a local comparison, run `bun eval/bash-preflight-bench.ts`. It measures synthetic warm-cache preflight, not shell execution, model latency, or real-world workload. Unavailable or ineligible fixtures are reported as skipped.
