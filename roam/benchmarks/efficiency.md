# Efficiency: what changes per task?

Local SDK fixture, Pi Roam 1.12.0, Node 26.15.1, Apple M3 Max, macOS 27.3. The server stages this checkout in a disposable profile. The worker uses all repository plugins (without Efficiency for control cases), the same built-in fixtures, a local folder and a scripted faux provider. No live credentials or billable model. See [the switches and limits](../efficiency/README.md).

20 measured tasks per case after one warm-up per case, alternating forward/reverse order. Each task has a fresh worker. The timer wraps submission to settlement, excluding test harness construction. These timings **do not model provider latency**. Calls are scripted, not observed model decisions. The assertions check the returned text, not the quality of a generated answer.

Tool text in the last request and summed across requests, encoded per result with tiktoken 0.12.0 `o200k_base`, first measured sample. This excludes prompts, tool calls, output generation, protocol wrapping and cache discounts. The fixture's Code Mode index separately went from 670 to 701 tokens (+31 per request); no new direct tool. A different catalog may truncate namespace descriptions differently.

| Workload | Model calls | Last tool tokens | Sum tool tokens | Median / p95 ms |
| --- | ---: | ---: | ---: | ---: |
| Four files, separate full reads | 5 | 11,512 | 28,780 | 22.4 / 27.1 |
| Four files, parallel full reads | 2 | 11,512 | 11,512 | 15.0 / 18.2 |
| Custom Code Mode filter | 2 | 66 | 66 | 36.1 / 41.4 |
| Same filter, Efficiency loaded | 2 | 66 | 66 | 36.0 / 40.7 |
| Efficiency scan, known API | 2 | 311 | 311 | 38.2 / 44.0 |
| First discover scan, then scan | 3 | 496 | 681 | 61.9 / 67.7 |
| Two rounds of distinct reads | 3 | 11,512 | 17,268 | 17.0 / 20.4 |
| Same, Efficiency loaded | 3 | 11,512 | 17,268 | 17.8 / 20.4 |
| Two overlapping ranges | 3 | 3,923 | 5,746 | 16.4 / 18.8 |
| Same, Efficiency loaded | 3 | 2,937 | 4,760 | 16.2 / 19.2 |
| Four identical reads | 5 | 11,512 | 28,780 | 21.4 / 27.2 |
| Same, Efficiency loaded | 5 | 2,935 | 11,626 | 21.3 / 23.8 |

**Interpretation.** These are three separate experiments, not interchangeable speedups:

- **Choosing a workflow.** Find one release tag in each of four 240-line files. Every method returns all four tags in order. A known batch API needs fewer trips than serial reads, not fewer than parallel reads. The dedicated script is leanest when just the matches suffice. The scan trades some text and local time for numbered context, omission counts, bounded concurrency and explicit status. Parallel native reads are locally fastest here. Choose ordinary reads for short files or full text, and keep an existing good filter.
- **Automatic projection.** With identical scripted calls, distinct results are unchanged. Reading lines 1–150 and 66–240 reduces cumulative tool text by 17% here; four identical reads reduce it by 60%. This is data-dependent. No tool execution was avoided by the projection. No evidence that it lowers actual cost on all workloads.
- **Model advice.** Unit tests check price, provider, level, context and draft guards. The browser test checks opt-in, cancellation on desktop, confirmation on phone and an intact draft. This measures neither model quality nor savings. No model or thinking-level change without confirmation.

## Reproduce

From `roam/` in a checkout with the locked development dependencies. The optional Python step uses an existing tiktoken installation with the encoding available. `--text` includes the synthetic results and synthetic namespace index, not a session export. Omit it for just the sizes and timings. Omit `--full` for two measured samples per case.

```sh
out="$(mktemp)"
node --import @earendil-works/pi-roam/v1/testing/register benchmarks/efficiency.mjs --full --text > "$out"
python3 - "$out" <<'PY'
import json, sys, tiktoken
enc = tiktoken.get_encoding("o200k_base")
def tokens(s):
    return len(enc.encode_ordinary(s))
for case, row in json.load(open(sys.argv[1]))["rows"].items():
    print(case, row["calls"], sum(map(tokens, row["last"])),
          sum(map(tokens, row["cumulative"])), tokens(row["index"]),
          round(row["medMs"], 1), round(row["p95Ms"], 1))
PY
rm "$out"
```
