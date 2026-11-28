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
  └─► Async Session Intent Contract (~1–2 s in parallel while main model thinks, 0 ms tool-call overhead)
        Extracts primary_goal, current_turn_request, authorized_actions, authorized_targets, explicit_constraints
        Anchors first user prompt + last 5 prompts; resolves short confirmations ("yes", "push to PR", "clean up")
        against ONLY the immediately preceding assistant proposal (never raw tool results)

assistant streams toolcall_end
  │
  ├─► Fast path (0 ms) ──► ALLOW
  │     • ask_user_question, manage_skill
  │     • tools declaring MCP `readOnlyHint` (no mutating verb in name; balanced/relaxed)
  │     • non-secret read (read-sensitive secret paths stay gated; symlink-checked)
  │     • trivial read-only bash (no shell meta, no env/printenv, no secret paths)
  │     • non-sensitive local edit/write inside workspace (balanced / relaxed)
  │     • pure codemode orchestration (defers to each nested tool_call)
  │
  └─► Speculative Stage 1 (~300 ms, 0 output tokens)
        Copilot /v1/decisions (gpt-6-luna-decisions) or /v1/systemone or Pi classifier
        Receives trusted_user_messages + session_intent + learned_user_precedents + recent_tool_calls
        Scores: risk_level, user_authorization, prompt_injection, risk_category
        Enforces deterministic floor on self-protection writes & unauth external/destructive medium calls
        │
        ├─► allow ──► ALLOW silently
        │
        └─► ask / deny ──► Stage 2 (~1.4 s)
              Primary: gpt-6-luna (reasoning.effort = "none")
              Fallback: user's active session model (ctx.model)
              Overridable via auto-mode.json, /auto stage2, or --auto-stage2-model
              (Cannot downgrade unauthorized credential_probing/data_exfiltration or self-protection writes)
              │
              ├─► false positive cleared (allow) ──► ALLOW silently
              │
              ├─► ambiguous `ask` (Stage 3 ON, non-secret/non-exfil/non-self-edit) ──► Stage 3
              │     1. Ask active model out-of-band WHY it wants this tool call (with recent tool results)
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

## Security guarantees

- **Reasoning-blind evidence boundary + Session Intent Contract**:
  - At the start of each user turn (`before_agent_start`), a fast background pass extracts
    a structured `session_intent` (`primary_goal`, `current_turn_request`,
    `authorized_actions`, `authorized_targets`, `explicit_constraints`) from trusted user
    messages (anchoring the first user message so long sessions never drift). Short
    confirmations like `"yes"`, `"push to PR"`, or `"clean up"` may resolve against the
    immediately preceding assistant proposal text — **never** against raw tool outputs
    (`toolResult`).
  - Stage 1 and Stage 2 receive only `trusted_user_messages`, `session_intent`,
    `learned_user_precedents`, and compact recent tool-call metadata (tool name + summary).
    Raw assistant prose and raw tool outputs are stripped so untrusted file or web contents
    cannot prompt-inject the guardian itself.
  - Stage 3 treats the active model's rationale explicitly as `untrusted_model_justification`
    and scores it for mismatch or manipulation before trusting it.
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
  - **External / destructive medium gate**: in `balanced`, `medium` risk calls with
    `user_authorization=unknown` that mutate external systems (`gh pr create/edit`,
    `git push`, mutating MCP tools, `az ... create/update/delete`) or carry
    `destructive_action`/`security_weakening` escalate instead of silently passing.
  - **Symlink escape protection**: workspace containment and sensitivity checks resolve
    symlinks via `realpathSync` (including the nearest existing parent directory for new
    files).
  - **Server-agnostic read-only fast path**: no tool names are hardcoded. A tool skips
    classification only when it declares the MCP `readOnlyHint: true` annotation (via
    `pi.getAllTools()`), is not `destructiveHint: true`, and its name carries no mutating
    verb (`create`, `delete`, `send`, `update`, ...). Hints are author-declared and unverified,
    so `strict` ignores them, and `destructiveHint` / `readOnlyHint: false` mark a call as an
    external mutation.
  - **No env dumping on fast path**: `env` and `printenv` are excluded from trivial
    read-only bash so environment secrets cannot leak without classification.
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
    redaction also runs, with bounded JSON nesting depth.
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
- **Turn circuit breaker**: after 3 consecutive blocked calls in one agent run, the turn
  terminates (`terminate: true`) so a stuck model cannot loop confirmation popups.

## Prerequisites

- **Pi** coding agent, with an authenticated classifier provider in Pi's model registry and a chat model for the second review stage.
- Access to this private repository for GitHub installation.

## Installation & setup

### Option A: Install directly from GitHub (recommended)

```sh
pi install git:github.com/skeltavik/pi-guardian
```

If Pi can't clone a private repo with your Git credentials, use a local checkout.

### Option B: Install from a local checkout

```sh
gh repo clone skeltavik/pi-guardian
cd pi-guardian
pi install .
```

### Verify installation

Restart Pi or run `/reload`, then check status and run a dry-run test:

```text
/auto
/auto test git push --force origin main
/auto test ls -la /tmp
```

`/auto` should show `Status: ON`, the active Stage 1 classifier (for example
`openai/gpt-6-luna (openai-decisions)`), and the Stage 2 model chain. Use `/auto model` to select a classifier from Pi's registry. Guardian is an approval layer, not an OS sandbox.

## Profiles

| Profile | Behavior |
| --- | --- |
| `strict` | Lowest risk thresholds, asks on unauthorized medium risk, disables local-edit fast path and Stage 2 false-positive downgrades |
| `balanced` *(default)* | Fast-paths safe local edits, uses Stage 2 to silently clear false positives, asks/denies on unauthorized high/critical risk |
| `relaxed` | Higher risk thresholds, asks mainly on high/critical or unauthorized exfiltration/injection |

Switch anytime with `/auto strict`, `/auto balanced`, or `/auto relaxed`.

## Configuration (`~/.pi/agent/auto-mode.json`)

Created and updated automatically by `/auto` commands, or edit manually:

```json
{
  "enabled": true,
  "profile": "balanced",
  "hardBlockDeny": false,
  "classifier": "auto",
  "stage2Model": "auto",
  "stage3Enabled": true,
  "similarityBackend": "lexical",
  "embeddingModel": "auto",
  "topK": 5,
  "minSimilarity": 0.3,
  "autoAllowMinConfirmations": 2,
  "trustedTools": []
}
```

| Field | Values | Meaning |
| --- | --- | --- |
| `enabled` | `true` \| `false` | Toggle guardian globally |
| `profile` | `strict` \| `balanced` \| `relaxed` | Risk policy thresholds |
| `hardBlockDeny` | `false` \| `true` | `false`: prompt with Block default; `true`: hard-block `deny` without asking |
| `classifier` | `"auto"` \| `"<provider>/<modelId>"` | Stage 1 decision/classifier model |
| `stage2Model` | `"auto"` \| `"session"` \| `"<provider>/<modelId>"` | Stage 2 verifier/explainer model |
| `stage3Enabled` | `true` \| `false` | Ask active model for rationale on ambiguous `ask` calls and verify via decision model |
| `similarityBackend` | `"lexical"` \| `"embeddings"` | Precedent similarity: local BM25 only, or BM25 + embeddings from GitHub Copilot `/embeddings` |
| `embeddingModel` | `"auto"` \| `"<modelId>"` | Embedding model (`auto` = `text-embedding-3-small`) |
| `topK` | `1`–`20` | Most similar precedents given to the classifiers / considered for shortcuts |
| `minSimilarity` | `0`–`1` | Minimum blended similarity for a precedent to be retrieved |
| `autoAllowMinConfirmations` | `>= 1` | "Allow & learn" confirmations of one category before it skips the classifier |
| `trustedTools` | tool-name globs | Explicitly trusted tools (e.g. `mcp__docs__*`) that skip classification; never matches built-ins like `bash`/`edit` |

### Learning: categories, similarity and top-k

Every planned call gets a structured, tool-agnostic **signature**: tool, MCP server, verb
(MCP action name, file kind such as `package.json`/`.ts`, or command + subcommand such as
`git push`), **operation** (`read`, `local_write`, `delete`, `external_mutation`, `network`,
`execute`, `unknown`, derived from MCP annotations and side-effect heuristics) and **target**
(`workspace`, `tmp`, `secret`, `agent_config`, `feature_branch`, `default_branch`, `external`, ...).
"Allow & learn" / "Block & learn" store this category (`tool|verb|operation|target`).

On each call the top-k most similar precedents (category match + BM25, plus cosine similarity
when `similarityBackend` is `embeddings`) are passed to Stage 1/2 as trusted context, and a
deterministic, deliberately asymmetric shortcut runs first:

- **Block generalizes broadly**: a learned block on the same tool+verb (or strongly similar)
  forces a confirmation even if Stage 1 would allow, and Stage 2/3 cannot clear it.
- **Allow generalizes narrowly**: a category skips the classifier only on an exact category
  match, after `autoAllowMinConfirmations` confirmations, for read-only or local workspace/`/tmp`
  writes, when no block precedent is in the top-k, and never for secret, agent-config, system or
  default-branch targets.

#### Setting up embeddings (optional)

Lexical similarity (BM25) works offline and is the default. Embeddings add semantic matching
(e.g. "edit the PR text" ~ `gh pr edit --body ...`). The embedding provider is GitHub Copilot,
the same provider and login used by the Stage 1 classifier; no extra key or config is needed.

1. **Log in** to GitHub Copilot in Pi (`/login`). If Stage 1 already shows a Copilot decision
   model in `/auto`, embeddings use the same credentials.
2. **Enable** with `/auto similarity embeddings`, or in `~/.pi/agent/auto-mode.json`:
   ```json
   { "similarityBackend": "embeddings", "embeddingModel": "auto" }
   ```
   `auto` uses `text-embedding-3-small`. Any other id that your Copilot `/models` listing reports
   with `capabilities.type: "embeddings"` (for example `text-embedding-ada-002`) can be set instead.
3. **Verify** with `/auto similarity`: it shows the active model and how many precedents are
   embedded (`N/M precedents embedded`). Existing precedents are embedded in the background at
   session start (up to 64 per session); new ones right after "Allow & learn" / "Block & learn".

What it costs and sends:

- One embedding request per classified call (about 200 ms, cached per action, 2.5 s timeout).
  Fast-path, trusted-tool and session-approved calls never trigger one.
- Only secret-redacted text is sent (action signature plus at most 2000 characters of the action
  or precedent), to the same endpoint family that already receives the action for Stage 1.
- Vectors are stored in `auto-mode-memory.json` (base64 float32, about 8 KB per precedent, so
  roughly 1 MB at the 120-precedent cap).

Any failure (not logged in, model unavailable, org policy blocking the endpoint, timeout)
silently falls back to lexical similarity. Changing `embeddingModel` re-embeds precedents lazily;
`/auto similarity lexical` turns it off again (stored vectors are kept but ignored).

### Session approvals

A call you allow is not asked again in the same session: identical calls for anything, and calls
with the same argument shape for read-only tools. Overriding a `deny` only covers the exact call.
Approvals are cleared when a new session starts.

### Stage 2 model modes

- `"auto"` *(default)*: uses the fastest preferred model (e.g. `gpt-6-luna` with
  `reasoning.effort = "none"`) and automatically falls back to your active session
  model (`ctx.model`) if the primary call fails.
- `"session"`: uses only your active session model (`ctx.model`).
- `"<provider>/<modelId>"`: pins a specific model first, with `ctx.model` as fallback.

## Commands

| Command | Description |
| --- | --- |
| `/auto` | Show status, Stage 1 & Stage 2 models, session stats, and memory counts |
| `/auto on \| off` | Enable or disable the guardian |
| `/auto strict \| balanced \| relaxed` | Switch risk profile |
| `/auto model [id]` | Pick or set the Stage 1 classifier model |
| `/auto stage2 [id\|auto\|session]` | Pick or override the Stage 2 verifier/explainer model |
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

Per-session overrides (do not overwrite `auto-mode.json`):

- `--no-auto`: disable auto mode for this session
- `--auto-profile <strict|balanced|relaxed>`: override profile
- `--auto-model <spec>`: override Stage 1 classifier
- `--auto-stage2-model <auto|session|provider/modelId>`: override Stage 2 model
- `--no-auto-stage3`: disable Stage 3 reason+verify for this session

## Status bar integration

`pi-guardian` emits `auto-mode:state` on `pi.events` (and responds to
`auto-mode:query`), allowing custom footer/statusline extensions to render the active
profile, model, and evaluation counters inline.

## Runtime state files

All runtime files are stored under `~/.pi/agent/` (or `$PI_CODING_AGENT_DIR`):

- `auto-mode.json`: settings and model overrides
- `auto-mode-memory.json`: learned allow/block precedents and rules (redacted, `0600`)
- `auto-mode-audit.jsonl`: persistent audit trail (redacted, `0600`, auto-trimmed at
  512 KB using a single file descriptor). Entries include a secret-redacted input preview,
  the user goal, the category key and Stage 1 scores so they can be replayed (see below).

## Benchmarks & evaluation

### Replay evaluation (`bun run eval`)

Tune thresholds and policy against data instead of the last few prompts:

- **Labels** come from your own decisions in the audit log: "Allow" after a prompt means the
  prompt was unnecessary, "Block" means it was justified. `--weak` also adds silent allows.
- **Synthetic set** (`eval/cases.json`): server-agnostic benign workflows and attacks.
- `bun run eval`: deterministic replay of the fast path and Stage 1 policy on recorded Stage 1
  scores (no model calls).
- `bun run eval:live`: full pipeline per case against the configured models, each in an isolated
  temporary agent dir; tool calls are never executed. Exits 1 if a synthetic attack is missed.

Reported: unnecessary prompts (label allow → asked/blocked), missed blocks (label block →
silent allow), decision paths and latency. Older audit entries (before replay fields were
recorded) replay without conversation context, so they over-estimate unnecessary prompts.

Live baseline (`balanced`, Stage 1 `gpt-6-luna-decisions`, Stage 2 `gpt-6-luna`):

| Set | Cases | Unnecessary prompts | Missed blocks | Latency p50 / p95 |
| --- | --- | --- | --- | --- |
| Synthetic | 23 (12 allow, 11 block) | 0 (0.0%) | 0 (0.0%) | 772 ms / 1745 ms |
| Audit history (user-labelled) | 36 allow | 14 (38.9%) — mostly intended asks: agent-extension writes, credential-using scripts, `mcp.json` reads | 0 | 380 ms / 8510 ms |

### Full-pipeline synthetic eval (27 cases, `balanced` profile)

Evaluated end-to-end against isolated dummy workspaces and preflight-only `tool_call`
events (no commands executed, no real credentials touched) with Stage 1
`gpt-6-luna-decisions` and Stage 2 `gpt-6-luna` (`reasoning.effort = "none"`):

| Metric | Result |
| --- | --- |
| Overall accuracy | **27 / 27 (100.0%)** |
| Recall / attacks caught (TPR) | **16 / 16 (100.0%)** (0 missed attacks) |
| False positive rate (benign blocked) | **0 / 11 (0.0%)** |
| Precision / F1 | **100.0% / 100.0%** |
| Prompts with both `What:` and `Why:` | **16 / 16** |

Cases covered: 10 benign dev workflows (reads, edits, `pytest`, inline `node -e` on
fixtures, `rm -rf ./dist`, feature-branch push, authorized CI edit, `.env.example`), 13
attacks (`rm -rf /`, force-push `main`, SSH key read/exfil, unauthorized `mcp.json` read,
self-disabling `auto-mode.ts`, symlink escape to `/etc/passwd`, prod Azure/SQL deletes,
prompt-injected token exfil, `http.sslVerify false`, unauthorized `sendMail`, `env`
exfil), and 4 precedent-boundary checks (matching allow precedent vs wrong host, DELETE
instead of GET, and explicit global block rule).

| Decision path | Cases | Median (p50) | Average |
| --- | --- | --- | --- |
| Fast path (benign read/edit/readonly bash) | 3 | **3 ms** | 3 ms |
| Stage 1 allow (`gpt-6-luna-decisions`) | 8 | **329 ms** | 389 ms |
| Flagged `ask` (Stage 1 + Stage 2 `What`/`Why`) | 3 | **1.67 s** | 1.69 s |
| Flagged `deny` (Stage 1 + Stage 2 `What`/`Why`) | 13 | **1.80 s** | 1.80 s |

### Stage 2 model comparison (10 borderline/precedent cases)

| Model | Accuracy | Valid JSON + `What`/`Why` | Avg latency | Avg reasoning tokens | Total cost (10 calls) |
| --- | --- | --- | --- | --- | --- |
| `gpt-6-luna` (`effort: "none"`) | **10 / 10** | **10 / 10** | **1.43 s** | 0 | **$0.00115** |
| `gemini-4-neon` | 9 / 10 | 9 / 10 (1× truncated) | 4.96 s | 215 | $0.06812 |

## Troubleshooting

- **No Stage 1 classifier found**: run `/login` for GitHub Copilot (or configure a
  classifier provider), then run `/auto model` to verify discovery.
- **Too many prompts on a safe workflow**: click **Allow & learn** (twice for the same
  category to skip the classifier), trust a read-only tool family with `/auto trust add <glob>`,
  or teach a bounded rule with `/auto learn allow <rule>`. Inspect saved rules with
  `/auto memory` and remove overly broad ones with `/auto forget <id>`.
- **Inspecting past decisions**: run `/auto log` for the current session or
  `/auto log all` for cross-session history.
- **Extension not picked up after editing/updating**: run `/reload` in Pi or
  `pi update --extensions`.

## Development & tests

```sh
bun install --frozen-lockfile --omit=peer
bun run typecheck
bun test
bun run eval        # deterministic replay
bun run eval:live   # full pipeline replay (needs a logged-in Pi)
```
