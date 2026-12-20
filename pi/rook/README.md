# Rook

Experimental Pi harness. The interactive Pi conversation remains separate from explicitly started, bounded [Pi Durable](docs/adr/002-durable-pilot.md) jobs. A Durable job gets only the objective, task and **files you name**. It has no shell, arbitrary filesystem access or permission to approve its own results.

## Try it in isolation

Use Node 26 and Pi 1.10.0. From the repository root:

```sh
bun install --cwd pi/rook --frozen-lockfile --ignore-scripts
npm run check -- pi/rook
```

All test conversations are synthetic. Do not point the harness at a production profile. For an interactive smoke test use a disposable profile and workspace with just the Rook extension. Never load a separate goal, subagent or compaction plugin alongside it.

## Operator workflow

```text
/rook goal Review a parser change
/rook add inspect Identify edge cases
/rook add verify after:inspect Check the proposed cases against the parser
/rook status
/rook run src/parser.ts
/rook accept inspect Confirmed the missing empty-string case in parser.ts
/rook run src/parser.ts
/rook reject verify Missing duplicate-key coverage
```

`run` and `resume` call the selected model and can consume quota. They are explicit actions, not part of the test suite. Paths are workspace-relative, space-separated and restricted to regular source files; grant no secrets. A job may take multiple model/tool turns, but the next task requires operator review. `accept` records operator evidence; it does not execute the quoted check. `pause` requests cancellation, `stop` ends a goal, and `doctor` reports known competing commands. An uncertain submission blocks further execution; inspect it rather than replaying writes.

State lives under the selected Pi profile's `rook/` directory, keyed by workspace. Treat the SQLite databases and artifact store as sensitive. The Pi session references the run. Reload does not start work. See [the plan](PLAN.md) and [boundary measurements](docs/adr/001-pi-boundary.md).
