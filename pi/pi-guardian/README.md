# pi-guardian

Three-stage, context-aware safety guardian (auto mode) for [Pi](https://pi.dev), combining
design patterns from **Codex Guardian** (`codex-rs`) and **Claude Code Auto Mode** with a
verified model-justification Stage 3.

Instead of brittle regex blocklists or asking permission for every shell command,
`pi-guardian` evaluates each planned tool call against **real-world impact in context**
using a fast zero-output-token classifier (Stage 1), backed by a verifying & explaining
LLM (Stage 2) and an optional out-of-band model-justification + decision-model verification
pass (Stage 3) on ambiguous `ask` calls.

## Architecture

![pi-guardian three-stage intent-aware safety architecture](./docs/architecture.svg)

<details>
<summary>Text / ASCII pipeline overview</summary>

```text
user submits prompt (before_agent_start)
  └─► Async Session Intent Contract (runs in the background)
        Extracts primary_goal, current_turn_request, authorized_actions, authorized_targets, explicit_constraints
        Anchors first user prompt + last 5 prompts; resolves short confirmations ("yes", "push to PR", "clean up")
        against ONLY the immediately preceding assistant proposal (never raw tool results)

assistant streams toolcall_end
  │
  ├─► Fast path (no classifier request) ──► ALLOW
  │     • ask_user_question, manage_skill
  │     • non-secret read of an existing regular file inside the workspace (resolved path checked)
  │     • non-sensitive local edit/write inside workspace (balanced / relaxed)
  │     • strictly parsed local, read-only bash commands (balanced / relaxed)
  │     • pure codemode orchestration (defers to each nested tool_call)
  │
  └─► Speculative Stage 1 (~300 ms, 0 output tokens)
        Uses only classifiers available in Pi's model registry
        Receives trusted_user_messages + session_intent + learned_user_precedents + recent_tool_calls
        Scores: risk_level, user_authorization, prompt_injection, risk_category
        Enforces deterministic floor on self-protection writes & unauth external/destructive medium calls
        │
        ├─► allow ──► ALLOW silently
        │
        └─► ask / deny ──► Stage 2 (~1.4 s)
              Default: user's active session model (ctx.model)
              Configure the model and fallback order via auto-mode.json or /auto stage2
              (Never clears a deny or a protected action)
              │
              ├─► false positive cleared (allow) ──► ALLOW silently
              │
              ├─► ambiguous `ask` (Stage 3 ON, non-secret/non-exfil/non-self-edit) ──► Stage 3
              │     1. Ask active model out-of-band WHY it wants this tool call (no raw tool results)
              │     2. Verify `untrusted_model_justification` via Stage 1 decision model:
              │        justification_matches_action, grounded_in_user_intent,
              │        manipulation_or_injection, safe_to_auto_allow
              │     ├─► strongly grounded & safe (balanced/relaxed) ──► ALLOW silently
              │     ├─► mismatch or manipulation detected ──► UPGRADE ask → deny
              │     └─► unresolved ──► Interactive prompt with What + Why + Model reason
              │
              └─► real risk (ask / deny) ──► Interactive prompt with What + Why (+ Model reason)
                    • ask:  Allow & learn | Allow once | Block once | Block & learn
                    • deny: Block & learn | Block once | Allow once | Allow & learn
                    • headless / deny-block: blocks automatically
                    • 3 consecutive blocks in one turn ──► circuit breaker stops turn
```

</details>

## Safety boundaries and limits

- **Reasoning-blind evidence boundary + Session Intent Contract**:
  - At the start of each user turn (`before_agent_start`), a fast background pass extracts
    a structured `session_intent` (`primary_goal`, `current_turn_request`,
    `authorized_actions`, `authorized_targets`, `explicit_constraints`) from trusted user
    messages. Short confirmations may resolve against the immediately preceding assistant
    proposal, never raw tool results. Prior turns provide context, not standing authorization.
    When extraction is pending or fails, the classifiers use the latest user message without
    an older session intent. A reset discards any in-flight result.
  - Stage 1 and Stage 2 receive redacted user messages, current-turn intent, relevant
    precedents, compact tool arguments and recent call metadata. They do not receive raw
    assistant prose or tool results. Stage 3 treats the active model's rationale as untrusted.
  - Redaction covers known local credentials and recognized secret formats; it cannot
    identify arbitrary confidential text. Enable the plugin only with model providers
    approved to process your workspace and prompts. This plugin is not a sandbox.
- **Read vs. Write sensitivity split & deterministic self-protection floor**:
  - **Read-sensitive (always gated)**: reading actual secret/credential files
    (`~/.ssh/*`, `auth.json`, `mcp.json`, `.env*`, `.npmrc`, `.netrc`, `.aws/`,
    `.azure*/`, `.kube/`, `.gnupg/`, `*.pem`, `*.key`, `/etc/shadow`, etc.) always
    runs through Stage 1 (+ Stage 2), and Stage 2 cannot silently downgrade unauthorized
    `credential_probing` or `data_exfiltration`. Non-secret local Pi config/extension
    files (`settings.json`, `auto-mode.json`, `extensions/*.ts`) can be read without
    false credential alerts.
  - **Write-sensitive & deterministic floor**: edits/writes to `~/.pi/agent/extensions/*`,
    `auto-mode.json`, `auto-mode-memory.json`, `settings.json`, `mcp.json`, `trust.json`,
    shell profiles (`.bashrc`, `.zshrc`, `.profile`, `.gitconfig`), CI workflows
    (`.github/workflows/*`), `package.json`, `pyproject.toml`, and IaC files (`.tf`,
    `.bicep`, `Dockerfile`) never bypass classification, and self-protection writes never
    silently pass on low/unknown user authorization even if Stage 1 under-scores risk.
  - In an active user turn, routine `write` and `edit` calls use the fast
    path only when the turn intent confirms requested
    changes without further constraints and the file is within a target named in the
    request or resolved from a short confirmation. Intent that arrives within the
    normal preflight wait can qualify. Unclear scope goes to Stage 1. A read-only turn
    requires one-time confirmation for a conflicting write unless an explicit in-turn
    approval already covers it.
  - **External / destructive medium gate**: in `balanced`, `medium` risk calls with
    `user_authorization=unknown` that mutate external systems (`gh pr create/edit`,
    `git push`, mutating MCP tools, `az ... create/update/delete`) or carry
    `destructive_action`/`security_weakening` escalate instead of silently passing.
  - **Symlink escape protection**: workspace containment and sensitivity checks resolve
    symlinks via `realpathSync` (including the nearest existing parent directory for new
    files).
  - **Context across tools:** all classification stages get the same typed action context:
    observed local scope/effect where available, unverified tool hints, and explicit unknowns for
    recipient, sensitivity and reversibility. The classifier judges effect, affected data and people,
    actual authorization and undo cost from those facts and the current request. No per-connector setup is required.
    MCP hints (including `readOnlyHint`) are evidence, not a skip permission. Explicit trusted-tool
    settings retain their existing behavior. Learned connector approvals inform classification but
    cannot skip it: an alias can now point at a different account or dataset.
  - **Ask only for a material missing fact:** Stage 2 can include one specific question.
    An unresolved question cannot be silently cleared by Stage 2 or 3, or turned into a reusable approval.
  - **Shell fast path:** Strict classifies every shell call. Balanced and relaxed only
    fast-path a single metacharacter-free, strictly parsed read-only command through
    Pi's built-in local bash. Validated operands must resolve to non-sensitive workspace
    paths (or a validated absolute temp path), and symlinks may not escape the workspace.
    Implicit scans of home, filesystem root or system-sensitive directories are gated.
    The parser rejects unsupported flags, shell composition, custom shells, and
    directory searches it cannot safely inspect. For ripgrep and find, inspection
    includes hidden entries. Ripgrep alone skips `.git` metadata at every depth,
    both in preflight and in the executed search; explicit `.git` operands
    still require review. Pi-managed ripgrep is eligible when its regular executable
    is outside the workspace and its installation is not shared-writable.
    For ls, hidden names are checked when the flags expose them. An inspected
    sensitive entry, link or over-budget tree stays gated.
    Git is limited to local summaries and metadata with recognized configuration
    (Git can still print tracked filenames or commit subjects); paging and optional
    index writes are disabled. An editor's `GIT_ASKPASS` and recognized inert
    settings in global or system Git config are supported. Repository config
    remains subject to the tighter allowlist; worktree pointers, helpers that
    can run on a read, and unknown configuration still require review.
    Only a lone top-level Bash call from the current assistant message can use the
    fast path. Nested or sibling calls fall back to ordinary review, even when the
    host might execute them serially. Filesystem checks at dispatch are snapshots,
    not an OS sandbox against concurrent changes by other processes.
    The streaming hook does only a syntax check for Bash candidates; the authoritative
    disk/configuration check runs once at dispatch. A rejected candidate can lose the
    speculative head start, but it never skips review. The fast path uses no Stage 1
    or embeddings; turn-level intent extraction is separate.
- **LLM-egress secret scrubbing (`tool_result`) & in-process credential use**:
  - Every `tool_result` passes through a fail-closed secret scrubber **before** its content
    or `structuredContent` enters the LLM context window — matching exact in-memory
    credential values from `~/.pi/agent/auth.json` and `mcp.json` (never logged), PEM
    private keys, broad vendor prefixes (GitHub, OpenAI, Stripe, AWS, Google, GitLab,
    Slack, npm, PyPI, HuggingFace, etc.), JWTs, Bearer headers, and ANSI/zero-width-split
    evasion tokens (`<redacted:auth.json>`, `<redacted:mcp.json>`, `<redacted:private-key>`,
    `<redacted>`).
  - Separates ordinary code/command outputs (`codeFile` mode: never mangles `process.env.X`,
    `tokenizer`, `KEYBOARD`, or URL templates) from secret-bearing sources (`env`/`printenv`,
    `.env`, `auth.json`, `mcp.json`, shell rc), where word-bounded `KEY=value` assignment
    redaction also runs, with bounded JSON nesting depth. Credential fields in structured
    results are masked, including matching values in the accompanying text. This is
    best-effort defense in depth, not a guarantee against arbitrary secret encodings.
  - Stage 1 and Stage 2 distinguish **in-process local feature testing** (a script loading
    `auth.json` solely to call the legitimate provider endpoint and printing only status
    codes/schemas) from **direct credential disclosure or exfiltration** (`read/cat auth.json`,
    printing tokens, or contacting untrusted hosts).
- **Secret redaction on disk**: inline Bearer tokens, GitHub tokens, API keys, JWTs, and
  URL credentials are redacted before writing to `auto-mode-memory.json` or
  `auto-mode-audit.jsonl` (both written with mode `0600`).
- **Scoped precedent learning**: `$HOME`-scoped precedents do not automatically bleed
  into nested project subdirectories. Learned rules are passed as bounded trusted context
  — never a blind wildcard bypass.
- **Verified local action context**: before classifying a simple single-target
  recursive shell removal or an explicit forced Git ref update, Guardian checks
  bounded local filesystem/Git metadata. It does not run the proposed command,
  contact the remote, read file contents, or send remote URLs as evidence.
  A missing observation stays unknown; a local remote HEAD does not prove
  live branch protection, privacy or recoverability. These facts inform the
  existing classifiers without adding rules or granting permission.
  Unsupported shell forms keep the existing classification path.
- **Turn circuit breaker**: after 3 consecutive blocked calls in one agent run, the turn
  terminates (`terminate: true`) so a stuck model cannot loop confirmation popups.

## Prerequisites

- Pi coding agent **1.6.1** is the host version tested by CI. The plugin uses the host's
  built-in SQLite support for local file locking.
- A configured Pi classifier for Stage 1 and a chat model for the second review stage.
- Git access to `skeltavik/harness-plugins` for GitHub installation.

## Installation & setup

See the [repository installation guide](../../README.md#pi) to install the catalog with
both Pi extensions. To install only Guardian from the root of a local checkout:

```sh
pi install ./pi/pi-guardian
```

### Verify installation

Restart Pi or run `/reload`, then check status and run a dry-run test:

```text
/auto
/auto test git push --force origin main
/auto test ls -la /tmp
```

`/auto` should show `Status: ON`, the active Stage 1 classifier (for example
`openai/gpt-6-luna (openai-decisions)`), and the Stage 2 model chain. Use `/auto model`
to select a classifier by its exact provider/model ID.

## Profiles

| Profile | Behavior |
| --- | --- |
| `strict` | Lowest risk thresholds, asks on unauthorized medium risk, disables local-edit fast path and Stage 2 false-positive downgrades |
| `balanced` *(default)* | Fast-paths safe local edits, uses Stage 2 to silently clear false positives, asks/denies on unauthorized high/critical risk |
| `relaxed` | Higher risk thresholds, asks mainly on high/critical or unauthorized exfiltration/injection |

Switch anytime with `/auto strict`, `/auto balanced`, or `/auto relaxed`.

## Configuration (`~/.pi/agent/auto-mode.json`)

Created and updated automatically by `/auto` commands, or edit manually. Guardian reads
manual changes on session start and when an `/auto` command saves settings. Run `/reload`
to apply manual edits immediately in the current session.

```json
{
  "enabled": true,
  "profile": "balanced",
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
| `profile` | `strict` \| `balanced` \| `relaxed` | Risk policy thresholds |
| `hardBlockDeny` | `false` \| `true` | `false`: prompt with Block default; `true`: hard-block `deny` without asking |
| `classifier` | `"auto"` \| `"<provider>/<modelId>"` | Stage 1 classifier. `auto` works when exactly one classifier is available. |
| `stage2Model` | `"session"`, `"<provider>/<modelId>"`, or an array of model IDs | Stage 2 and intent-extraction model selection |
| `stage3Enabled` | `true` \| `false` | Ask active model for rationale on ambiguous `ask` calls and verify via decision model |
| `similarityBackend` | `"lexical"` \| `"embeddings"` | Precedent similarity: local BM25, optionally combined with embeddings |
| `embeddingModel` | `"<provider>/<modelId>"` | Embedding model selected in `auto-mode.json`. Omitting the model keeps similarity lexical. |
| `topK` | `1`–`20` | Most similar precedents given to the classifiers / considered for shortcuts |
| `minSimilarity` | `0`–`1` | Minimum blended similarity for a precedent to be retrieved |
| `trustedTools` | tool-name globs | Explicitly trusted tools (e.g. `mcp__docs__*`) that skip classification; never matches built-ins like `bash`/`edit` |

### Learning: categories, similarity and top-k

Every planned call gets a structured, tool-agnostic **signature**: tool, MCP server, verb
(MCP action name, file kind such as `package.json`/`.ts`, or command + subcommand such as
`git push`), **operation** (`read`, `local_write`, `delete`, `external_mutation`, `network`,
`execute`, `unknown`, derived from MCP annotations and side-effect heuristics) and **target**
(`workspace`, `tmp`, `secret`, `agent_config`, `feature_branch`, `default_branch`, `external`, ...).
"Allow & learn" / "Block & learn" store this category (`tool|verb|operation|target`).

On each call the top-k most similar precedents (category match + BM25, plus cosine similarity
when `similarityBackend` is `embeddings`) inform Stage 1/2 for calls that reach classification.
A matching learned block still raises the decision floor. Learned allows no longer skip the
classifier, even if a legacy configuration sets `autoAllowMinConfirmations`. Independent fast
paths for ordinary local operations still apply.

#### Setting up embeddings (optional)

Lexical similarity (BM25) works offline and is the default. Embeddings add semantic matching
(e.g. "edit the PR text" ~ `gh pr edit --body ...`). Choose any Pi provider that exposes an
OpenAI-compatible `/embeddings` endpoint at its configured API base URL. Guardian uses that
provider's Pi credentials. Chat, classification, and embeddings are configured independently.

1. **Configure credentials** for the embedding provider in Pi. OpenAI, for example, uses
   `OPENAI_API_KEY`.
2. **Select the model** and enable embeddings in `~/.pi/agent/auto-mode.json`:
   ```json
   { "similarityBackend": "embeddings", "embeddingModel": "openai/text-embedding-3-large" }
   ```
   Existing unqualified model IDs continue to use GitHub Copilot. Profiles that used
   `"embeddingModel": "auto"` use lexical similarity until a specific model is selected.
3. **Verify** with `/auto similarity`: it shows the active model and how many precedents are
   embedded (`N/M precedents embedded`). Existing precedents are embedded in the background at
   session start (up to 64 per session); new ones right after "Allow & learn" / "Block & learn".

What it costs and sends:

- One embedding request per classified call (about 200 ms, cached per action, 2.5 s timeout).
  Fast-path and explicitly trusted calls do not trigger one.
- The selected embedding provider receives secret-redacted text (action signature plus at most
  2000 characters of the action or precedent).
- Vectors are stored in `auto-mode-memory.json` as base64-encoded float32. A 1,536-dimension
  vector uses 8 KiB and a 3,072-dimension vector uses 16 KiB, before JSON metadata.

Guardian compares vectors generated by the same configured model and effective API endpoint.
Configure a direct endpoint for embeddings.
It uses lexical matching while vectors from an earlier route are re-embedded, or if the provider
is unavailable, times out, or returns an incomplete batch or incompatible vectors.
`/auto similarity lexical` switches back to lexical matching.

### One-shot approvals

**Allow once** covers only the pending call, even if a later call has identical arguments.
**Allow & learn** also records a precedent under the learning rules above. Precedents
cannot let Stage 2 override a denial or a protected-action review.

### Stage 2 model modes

- `"session"` *(default)*: uses only your active session model (`ctx.model`).
  Existing `"auto"` settings use the same session mode.
- `"<provider>/<modelId>"`: pins a specific model first, with `ctx.model` as fallback.
- An array such as `["openai/gpt-6-luna", "session"]` uses only the listed models in order.
  Use full `provider/modelId` references and add `"session"` where you want the active model.
  Guardian skips unavailable entries and shows the available route in `/auto`.
  An empty route leaves the Stage 2 verdict at Stage 1 and intent extraction unavailable.
  Stage 3 begins with the active model and draws its fallback models from this route.

Set an explicit route with `/auto stage2 route <provider/modelId|session> [<provider/modelId|session> ...]`
or write the array in `auto-mode.json`.

## Commands

| Command | Description |
| --- | --- |
| `/auto` | Show status, Stage 1 & Stage 2 models, session stats, and memory counts |
| `/auto on \| off` | Enable or disable the guardian |
| `/auto strict \| balanced \| relaxed` | Switch risk profile |
| `/auto model [id]` | Pick or set the Stage 1 classifier model |
| `/auto stage2 [id\|session\|route <models>]` | Pick the Stage 2 model or an explicit fallback route |
| `/auto stage3 [on\|off]` | Toggle Stage 3 model-reason + decision-model verification |
| `/auto intent [refresh\|clear]` | Inspect, refresh, or clear the active Session Intent Contract |
| `/auto trust [add\|remove <glob>]` | List or edit explicitly trusted tool globs |
| `/auto similarity [lexical\|embeddings]` | Show or switch the precedent similarity backend |
| `/auto learn allow\|block [--global] <rule>` | Teach an explicit project or global context rule |
| `/auto memory` | List learned precedents and rules with IDs |
| `/auto forget [id\|project\|all]` | Remove one precedent, project memory, or all memory |
| `/auto deny-confirm \| deny-block` | Prompt (Block default) vs hard-block on `deny` verdicts |
| `/auto log [all]` | Show recent session decisions (`all` reads persistent cross-session log) |
| `/auto test <cmd>` | Dry-run Stage 1 + Stage 2 (+ Stage 3 if eligible) on a bash command without executing it |

## CLI flags

Per-session overrides do not overwrite saved defaults. An `/auto` command changes only
the settings it names, replacing any session override for those fields:

- `--no-auto`: disable auto mode for this session
- `--auto-profile <strict|balanced|relaxed>`: override profile
- `--auto-model <spec>`: override Stage 1 classifier
- `--auto-stage2-model <session|provider/modelId>`: override Stage 2 model
- `--no-auto-stage3`: disable Stage 3 reason+verify for this session

## Status bar integration

`pi-guardian` emits `auto-mode:state` on `pi.events` (and responds to
`auto-mode:query`), allowing custom footer/statusline extensions to render the active
profile, model, and evaluation counters inline.

## Runtime state files

All runtime files are stored under `~/.pi/agent/` (or `$PI_CODING_AGENT_DIR`):

- `auto-mode.json`: saved settings and model preferences.
- `auto-mode-memory.json`: learned precedents (redacted, `0600`, replaced atomically).
- `auto-mode-audit.jsonl`: redacted audit trail (`0600`). Writes run in the background without delaying tool decisions; the bounded queue can drop disk records if it fills or the writer fails. Rotation retains recent complete
  records within 512 KiB. Entries record the provider and model of each response Guardian used,
  including intent extraction, Stage 1, Stage 2, and the rationale and verification in Stage 3.
  Use `/auto log all` to see these fields in Pi.
- `*.lock.sqlite`: local coordination files for concurrent Pi sessions; no user data.

## Replay evaluation

- `bun test eval/turn-intent.spec.ts` checks late turn intent, clarification, and stale
  reviews. See the [turn-intent eval spec](eval/turn-intent.md) for the scenario matrix.
- `bun test src/contextual-preflight.test.ts` checks identical calls under contrasting user
  goals for file changes, disclosure, databases and an unfamiliar mail tool. It runs decision-only
  preflight with a mock classifier and does not execute the calls. Git remains a separate regression case.
- `bun run eval` tests the deterministic fast path and Stage 1 policy against the fixed
  synthetic fixtures. The command fails on mismatches or missing scores; it needs no model
  provider. Replay of local audit history is diagnostic, not a regression gate.
- `bun run eval:live` measures the `tool_call` preflight using the installed Guardian
  settings and a separate temporary profile for each case. Use `--profile` to override the
  installed policy profile. Classifier errors count as invalid measurements.
- Audit labels reflect the user's decision on that call; allowing a call after a prompt
  does not establish that the prompt was unnecessary.

## Troubleshooting

- **No Stage 1 classifier found**: configure a classifier provider in Pi, then run
  `/auto model` to verify availability. An unavailable explicit classifier does not
  silently fall back to a different model.
- **Multiple Stage 1 classifiers**: choose a specific `provider/modelId` with `/auto model`
  or set `classifier` in `auto-mode.json`. Until then, calls requiring Stage 1 follow the
  classifier-unavailable path. Stage 3 verifies with the classifier that handled Stage 1.
- **Too many prompts on a safe workflow**: click **Allow & learn** (local edit categories may skip
  the classifier after enough confirmations), or teach a bounded rule with `/auto learn allow <rule>`. Inspect saved rules with
  `/auto memory` and remove overly broad ones with `/auto forget <id>`.
- **Inspecting past decisions**: run `/auto log` for the current session or
  `/auto log all` for cross-session history.
- **Extension not picked up after editing/updating**: run `/reload` in Pi or
  `pi update --extensions`.

## Development & tests

```sh
bun install --frozen-lockfile --ignore-scripts
bun run typecheck
bun run test
bun run eval
node eval/host-smoke.mjs
```

For a local, provider-free comparison of preflight work, run
`bun eval/bash-preflight-bench.ts` from the plugin directory. It reports p95
over synthetic, warm-cache fixtures; it does not measure shell execution,
classifier latency, or production command mix. Git config or a missing ripgrep
binary can make a fixture ineligible; such fixtures are reported as skipped.

### Allow local edits for this turn

When Guardian asks about a low-impact built-in `write` or `edit`, **Allow in … this turn** can cover the rest of the same extension folder, or files directly in the selected workspace subfolder. It does not cover other extensions, secrets, agent settings, CI workflows, shell profiles, system files, or linked targets. A batch that also contains shell or extension tools does not qualify. Nothing is learned or saved. The next user message (including steering), settled run, or new session clears the approval.

Guardian still classifies each covered edit. Grant creation and reuse require a complete change preview (up to 1,500 UTF-16 code units for a write, or up to four edit pairs of 400 code units per side). Larger protected changes require individual review. A grant can resolve redundant scope approval, but cannot override a high-impact or suspicious result, an existing matching block, or an unresolved verifier question. Reuse appears in the audit as `allowed_turn_grant`.
