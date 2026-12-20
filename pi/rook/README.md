# Rook for Pi

Rook is an experimental, agent-operated harness. Ask Pi for an outcome, e.g. “Review the parser with two readers. Show me their evidence and don't change the source.” The agent calls the **rook** tool. There are **no custom slash commands**. A request to review, load changed code, change permissions or integrate a patch is not approval for the agent to accept its own work.

The [plan](PLAN.md) is historical. Two later requirements supersede its command examples: every control is callable by an agent, and replacing Rook modules must not require reloading Pi. [Acceptance and remaining gaps](docs/acceptance.md) distinguish the offline checks from release acceptance. Do not switch a production profile yet.

## Isolation and verification

Use Node 26, Pi 1.10.0 and the repository's root package, not the Rook subdirectory alone. From the repository root, install the locked dependencies in this checkout, not in an active Pi profile:

```sh
npm ci --legacy-peer-deps --ignore-scripts --no-audit --no-fund
for dir in $(node pi/compat/plugin-dirs.mjs); do
  bun install --cwd "$dir" --frozen-lockfile --ignore-scripts
done
```

Run the following checks in a disposable environment. Use the physical temporary directory on macOS so that managed storage paths do not traverse symlinks.

```sh
(
  set -eu
  scratch=$(realpath "$(mktemp -d)")
  trap 'rm -rf "$scratch"' EXIT
  env -i PATH="$PATH" HOME="$scratch" TMPDIR="$scratch" \
    PI_CODING_AGENT_DIR="$scratch/agent" PI_TELEMETRY=0 PI_SKIP_VERSION_CHECK=1 \
    npm_config_update_notifier=false sh -ec '
      npm run check -- pi
      npm run check:inventory
      npm run test:inventory
      bun run --cwd pi/pi-guardian eval
      node pi/pi-guardian/eval/host-smoke.mjs --pi-version=1.10.0 \
        --sdk-dist="$PWD/pi/rook/node_modules/@earendil-works" --mcp-authority
      node pi/rook/tests/stress/rollback.mjs
      node --test pi/rook/tests/stress/crash.mjs pi/rook/tests/stress/lease.mjs
      node --max-old-space-size=256 pi/rook/tests/stress/large.mjs
      node --max-old-space-size=384 pi/rook/tests/stress/soak.mjs --smoke
    '
)
```

The host smoke installs a Git archive of HEAD in an empty workspace, not a local uncommitted overlay. The rollback test needs the baseline object `7d250418d7212b9c96ef99b9e41a12f2055ac830` and a clean package tree. For a narrow incident regression, run `node --test pi/rook/tests/solo.test.mjs` inside the same environment. For a full soak, replace `--smoke` with `--24h`, pass `ROOK_TEST_REVISION` set to the tested commit, and retain the output outside Git. Keep the machine awake. `--accelerated` is a volume test, never a 24-hour result. Validate the unedited stdout log with `node pi/rook/tests/stress/verify-soak.mjs <log> <40-character-runtime-sha>`. Review the actual run provenance separately; a file alone cannot prove elapsed time.

## Agent interface

The public schema is [src/pi/actions.ts](src/pi/actions.ts). Values below are tool arguments, **not** terminal input. An agent should inspect status first and avoid resubmitting uncertain work.

```json
[
  {"action":"goal","objective":"Review the parser without modifying it"},
  {"action":"add","taskId":"read","title":"Identify edge cases"},
  {"action":"add","taskId":"verify","title":"Check the findings","after":["read"]},
  {"action":"review","files":["src/parser.ts"]},
  {"action":"report","offset":0}
]
```

| Action | Behavior |
| --- | --- |
| health, status, context, doctor, workers | Inspect generation and rollback availability, goal ID and evidence, observed context sizes and usage, detected competing commands, worker receipts. |
| goal, goals, open | Create a paused objective, list recent project goals, or explicitly link a runId in a clean conversation. No implicit resumption. |
| add, run, resume, pause, stop | Add a dependent task. Run one bounded job or resume an eligible task. Pause aborts active work; stop cancels the goal. The parent tool's abort signal reaches the jobs. |
| review, report, propose | Two isolated readers; bounded report excerpts; one replacement proposal for one clean tracked text file. Files are explicit, workspace-relative, space-free grants. Grant no secrets. No shell, recursion or open filesystem tool. |
| diff, integrate, discard | Read a patchId from offset 0. Follow each `Next offset` until `Digest` appears. The digest covers the exact concatenated diff, excluding the page footers. Integration requires that digest and operator confirmation. Changed bases, extra edits or an uncertain intent require inspection. Never forcibly delete an operator's checkout. |
| accept, reject, inspected | Record evidence for a taskId. Acceptance needs an operator. Inspection records a note against an uncertain actionId, not a success receipt. Inspect the database and worktree before deciding. |
| import | Preview the selected branch's legacy objective, usage, task order, prior status and dependencies. Optional selection contains string IDs including all prerequisites. apply requires confirmation. Imported completion is not proof. |
| modules, settings | Inspect feature switches or request an approved session-only switch with feature and enabled. Use component guardian, memory, footer or suggestions with a setting string, default status. These adapters do not publish their legacy commands. |
| codex, compact | Inspect optional checkpoint acceleration, enable with a non-secret accountLabel on the supported OAuth route, or disable it. Explicit compact requests a bounded Pi boundary. No credentials in the label. |
| reload, rollback | Stage trusted installed code and profile settings or return to the previous in-memory generation. These actions never restart Pi or replay a turn. |

Other tools include `todo`, `ask_user_question`, `read_artifact`, `load_skill`, optional reviewed knowledge tools and a single opt-in `web_search`. Questions and sensitive actions fail closed without an approval surface. Learning and suggestions default to off. When memory is enabled, both `AUTOLEARN_HOME` and `AUTOLEARN_SKILLS_DIR` must be unset so the module uses only its selected profile. Module availability is not consent to learn. Search requires explicit query approval. These features may consume quota outside the offline tests.

## Hot recovery

The stable [supervisor](src/pi/supervisor.ts) loads the [catalog](src/catalog.ts), not workspace extensions. It stages the replacement, checks required registrations, unsubscribes old handlers and runs Rook's own cleanup/startup against the same Pi session. Invalid imports leave the old code installed; failed activation attempts to reconstruct the old generation. An approved update from a tool turn is deferred until settlement, never sent as another message. Aborts, queued messages or active jobs can veto the change. Verify the resulting generation with health. A full reload rereads profile settings; session-only toggles do not edit the profile. Rolling back to different module settings asks for explicit approval and lists the changes. If a separate update wins while confirmation is open, the old approval expires. Code-only rollback with identical switches still works headlessly. Rolling back code does **not** undo files, schema changes or already transmitted requests.

For a compaction fault, keep the run paused, repair the installed module or roll back, then request one bounded compact and verify the persisted boundary before resuming. A code swap alone does not clear a recovery block. Before appending the Pi marker, Rook records the session and branch leaf in SQLite. An interruption between the writes therefore still blocks generation after restart. A newer Pi compaction on that branch clears the request guard, not the goal pause. Switching back behind that boundary reinstates the guard. For a fault that prevents inference, a trusted **in-process** SDK integration can use `pi.events.emit("rook:control", {action, reply})` with a callback receiving `{ok,value?,error?}`. Allowed actions: health, pause, stop, reload, rollback, compact. Bus requests for reload, rollback or compaction require an idle Pi session: a busy refusal is final, not queued for an unrelated future turn. No external server or second model loop. This is not a remote endpoint, an approval bypass or a promise that a blocked foreground model can send another request.

Compaction pins the provider, API, model, base URL, OAuth mode, account label, session and branch leaf for one recovery. If these change, inspect the selected route and branch before requesting another compact. A provider that routes a virtual model to a different destination can trigger this guard. The account label is not authenticated identity: Pi does not expose a stable account ID through this interface. Leave Codex acceleration off when the account could change unnoticed.

The bootstrap, supervisor, control schema, SDK/native dependencies and Pi process itself remain resident. A process exit or a fault in those components requires a host restart. Trusted code runs in-process, not in a sandbox. No automatic filesystem watcher executes generated code.

## Persistence and rollback

The selected Pi profile stores project state under `rook/<workspace-hash>/`. Protect it like a transcript. SQLite schema 3 migrates schemas 1 and 2; newer versions fail closed. Back up the stopped test profile before upgrading. A schema-2 generation cannot open a schema-3 database; use the matching code and snapshot together. Reports and session artifacts have checksums and quotas; do not prune live references. A large tool result can leave a preview and a session-scoped artifact ID in Pi's JSONL. The agent can request an 8,192-character excerpt with `read_artifact` using that ID and an offset. Excerpts become ordinary tool results and can be persisted or sent to the model. A different session cannot use the ID. Private tool `details` are checked separately: oversized or unsupported metadata is replaced with a bounded marker, not copied into a readable artifact. The conservative 64,000-byte metadata budget may remove optional renderer information. The default limits per goal are 30 minutes from creation, 60 generation/maintenance admissions, 500,000 reported tokens and two concurrent workers. Worker deadlines are 120 seconds. Ordinary Pi requests and independent plugin work are **not** charged to this counter.

Rook renews a 30-second execution lease while work is active. A missed lease cannot be revived by the old heartbeat. If a stalled session loses ownership, inspect status and workers before deciding whether work can resume. A missing receipt is not a failed operation, and a receipt alone is not task evidence. Integration checks a separate, longer workspace lease around the intent and apply steps. If ownership is lost after intent, inspect the worktree and workspace instead of reapplying or discarding.

Use separate profiles for old and new packages. Never copy credentials or edit old JSONL in place. Preview goal/task records only in an isolated copy. For knowledge, use settings with component memory and setting `migrate dry-run <absolute-export-path>`, then review only selected records. Never restore permissions or pending executions from an export. To roll back, ask the agent to pause or stop, inspect workers and unknown outcomes, preserve unmerged worktrees and private state, then return to the prior isolated profile. Verify old handlers and the workspace before resuming; never enable both catalogs together.

See the [migration inventory](docs/compatibility.md), [Pi boundaries](docs/adr/001-pi-boundary.md) and [Durable ownership](docs/adr/002-durable-pilot.md).
