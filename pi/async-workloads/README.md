# Async Workloads

Run shell commands, installed Pi tools and independent Pi agents after the launching Pi exits. No server, listener or daemon to install. Linux with /proc, Node.js 22+ and util-linux flock; tested with Node 26 and Pi 1.10.0.

Install separately from the repository root with `pi install ./pi/async-workloads`, then use `/reload`. Alternatively, link this directory under `~/.pi/agent/extensions/async-workloads`. Use one method, not both.

## Ask Pi in chat

- “Draai de tests op de achtergrond en vat eventuele fouten samen als ze klaar zijn.”
- “Welke taken lopen er nog? Stop alleen de frontendtests.”
- “Laat me weten wanneer de build klaar is.” / “Je hoeft de build niet meer te volgen.”
- “Laat een aparte agent de diff controleren terwijl wij verder werken.”

Pi picks the action and gives jobs short names. It can look up jobs by name or internal ID, including after opening another Pi in the same folder. Ambiguous names cannot cancel multiple jobs. No slash command or ID is needed from the user.

## Optional shortcuts

```text
/jobs shell npm test
/jobs tool read {"path":"README.md","limit":10}
/jobs agent Review the current diff for regressions. Do not edit files.
/jobs
/jobs show 12ab34cd56
/jobs cancel 12ab34cd56
```

Open Pi in the **same working directory and profile** to see a previous run. A status indicator counts outstanding jobs; completion notifications include the ID. Use `/jobs show` for the latest available text, not an interactive terminal. Cancellation requests stop queued work or signal the owning Pi worker. This cannot undo side effects or guarantee stopping independently detached descendants.

The model can use `async_workload` with actions `shell`, `tool`, `agent`, `list`, `show`, and `cancel`. The plugin adds no modal confirmation. Like other Pi tools, it relies on Pi's configured permissions and tool hooks. Setting `wake: true` on start or show asks the open chat to continue and summarize the result on completion; `wake: false` on show stops that follow-up without cancelling the job. Closing the chat discards that wake-up, not the job. Opening Pi later does not automatically spend tokens to resume the conversation. Manual slash commands are explicit requests and do not require a second confirmation.

## Boundaries

- Two concurrent jobs per directory, with up to 16 outstanding at admission. Waiting jobs compete for available slots; no strict FIFO. Jobs share the working tree. Avoid concurrent edits to the same files.
- Each job starts a separate headless Pi using the current profile. It is not a sandbox. Persistent configuration and installed extensions apply, but transient flags, in-memory tools, temporary project trust and current chat history are not copied. Interactive tools and approval dialogs are not supported inside the worker.
- Shell jobs use Pi's bash tool. Tool jobs require an active direct tool available from the same source in the child. Pi AI's local scripted provider issues one exact call through Pi's validation and tool hooks without an LLM deciding the arguments. Tools or other extensions may themselves access the network. Only text output is retained.
- Agent jobs use the chosen model and thinking level in a fresh session with the parent's active tool names as a CLI allowlist. They can incur model costs. Give them a complete assignment. They do not inherit chat history or transient extension state. A CLI tool filter is not a sandbox.
- Persistence covers closing Pi and the terminal, **not** logout, reboot or worker crashes. A detached Node supervisor owns each job. Lost supervisors appear as interrupted; jobs are never automatically replayed. This does not use the separate Pi Durable harness.
- Local job directories under `<agent-dir>/async-workloads/<cwd-hash>/` are private to the account, not encrypted. They contain status, a short label, temporary inputs and bounded output (~64K characters; show displays the last 24K). Old completed jobs are pruned on subsequent submissions, keeping about 50. Do not submit secrets. Delete finished job directories manually if necessary.

## Offline tests

From the repository root, install development dependencies using `bun install --cwd pi/async-workloads --frozen-lockfile --ignore-scripts`. Run `npm run check -- pi/async-workloads`. To test the packaged executable instead of the npm CLI use `ASYNC_TEST_PI=/usr/bin/pi bun run --cwd pi/async-workloads test`. All integration tests use temporary profiles and a local scripted model.
