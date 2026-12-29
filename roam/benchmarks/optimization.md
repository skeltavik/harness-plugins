# Roam optimization: fixed context and local work

Compared Foundation `60f7ab8` with `5d248e2` on macOS arm64, Node 26.15.1, Bun 1.4.4, SDK 1.12.0. All 14 repository plugins were loaded in the catalog fixture. No live profiles, provider requests or paid evaluations.

## Context

| Scripted fixture | Before | After | Reduction |
|---|---:|---:|---:|
| Compatible direct tools, UTF-8 bytes | 19,565 | 15,877 | 18.8% |
| Compatible direct tools, tokens | 4,446 | 3,729 | 16.1% |
| Compatible tools + two sections, tokens | 5,438 | 4,615 | 15.1% |
| Compact direct tools, UTF-8 bytes | 13,421 | 11,723 | 12.7% |
| Compact direct tools, tokens | 3,080 | 2,767 | 10.2% |
| Compact tools + two sections, tokens | 4,097 | 3,678 | 10.2% |

The direct count sums the serialized `{name,description,parameters}` of the 12 plugin tools, excluding the host's read/write/edit/bash/codemode. The two sections are Proton Pass and the entire Code Mode index (including host text). The index itself did not change. At 0, 1 and 3 scripted tool rounds, the catalog had the same byte totals. With descriptions removed, parsed parameter schemas matched the baseline in both profiles. Compatible remains the default; compact requires a live Code Mode switch. See [routing and rollback](tools.md).

Token counts are sums of independently encoded strings with tiktoken 0.12.0, `o200k_base`. They are **not** a complete provider prompt, cache accounting, a prediction of cost per turn, or a measurement of model tool-selection quality.

| Plugin | Compatible direct tokens | Change |
|---|---:|---|
| Ask User Question | 267 → 237 | Keep visibility, cancellation and free-text guidance. |
| Async Workloads | 314 → 260 | Shorter job and wake instructions; preserve opt-in and non-interactive restrictions. |
| Auto-Learn | 1,720 → 1,383 | Shorten guidance and reminders. Parse at most 128 eligible inputs after checking every submission's author. |
| Auto Title | — | Optional system prompt 91 → 72 tokens; keep language, redaction and plain output. |
| Codex Compact | 257 → 216 | Skip inactive reads and avoid setting timers until needed. Revalidate actual maintenance/reuse. |
| Codex Web Search | 283 → 238 | Remove redundant schema descriptions, retain public-only and citation rules. |
| Dynamic Context | 46 → 41 | Reuse one compact index for identical rendered text in one conversation. Recheck grants and resolve skill paths afresh. |
| Goal | 250 → 226 | Defer decoding the newest page until reduction; skip argument signatures when unguarded. Preserve old signature keys. |
| Inline Screenshots | 137 → 106 | Keep inspection distinct from sharing. |
| Intelligent UI | 613 → 514 | Two tools. Share the profile switch with memory; live disable now restores the full guide too. |
| Nerd Footer | — | Reuse locale formatters; avoid DOM observation with both figure customizations off. No timing spans when metrics are disabled. |
| Next Prompt | — | Skip stale reply processing after revocation, share model identity checks with titles. |
| Proton Pass | 391 → 354 | Separate prompt 322 → 216. Retain owner input, trusted receiver and no-retry rules. |
| Todos | 168 → 154 | Keep replacement, verification and compaction recovery semantics. |

Additional independent samples, not counted above: the active Goal prompt for “Check the tests” fell from 126 to 90 tokens; the corresponding serialized read stayed 72. Auto-Learn's successful explicit-draft notice dropped from 38 to 26, preference cue from 53 to 39 and single-fact wrapper (“Project Aurora uses Python.”) from 53 to 44. These are synthetic inputs, not production averages.

## Local replay

Five warm-ups and 30 measured batches. Times in ms per **batch**, median / p95. These microbenchmarks isolate in-memory plugin work, not end-to-end chat latency or model generation.

| Batch | Before | After |
|---|---:|---:|
| 300 tool rounds, no Goal | 18.281 / 20.254 | 0.174 / 0.255 |
| 300 tool rounds, active Goal, guard off | 17.976 / 19.081 | 0.340 / 0.425 |
| 300 tool rounds, active Goal, guard pause | 17.982 / 19.107 | 15.050 / 16.248 |
| 100 index renders, 200 identical skills | 14.436 / 15.487 | 3.555 / 3.707 |

The tool fixture deliberately uses long repeated arguments. Older pages are still eagerly summarized to bound retained messages. For 100 small requests without reusable checkpoints, Codex Compact history reads and agent lookups each fell from 200 to 100 with an account, 100 to 0 without one. The legacy cutoff still freezes. The existing 100,000 + 33 row restart result for both readers stayed at two pages, 34 rows and zero writes.

## Reproduce

Use the historical checkout at `5d248e2` for these results. From `roam/` with the locked development dependencies and a disposable HOME:

```sh
register=@earendil-works/pi-roam/v1/testing/register
node --import "$register" benchmarks/requests.mjs
for p in compatible compact; do
  HARNESS_TOOL_PROFILE="$p" node --import "$register" benchmarks/measure.mjs --full --token-sample > "$TMPDIR/$p.json"
done
python3 - "$TMPDIR/compatible.json" "$TMPDIR/compact.json" <<'PY'
import json, sys, tiktoken
enc = tiktoken.get_encoding("o200k_base")
for path in sys.argv[1:]:
    with open(path) as f:
        sample = json.load(f)["sample"]
    counts = {k: len(enc.encode_ordinary(v)) for k, v in sample.items()}
    direct = sum(n for k,n in counts.items() if k not in ("proton-pass", "index"))
    print(path, counts, direct, sum(counts.values()))
PY
```

For the baseline copy just the two benchmark scripts into a disposable checkout of `60f7ab8`; keep the same SDK and tokenizer. The tokenizer is only needed for the final offline count, not the plugin runtime. Compare JSON with `node benchmarks/compare.mjs BEFORE AFTER`.

Checks: inventory 9 passed, TypeScript, plugin check (existing naming and package metadata warnings), 166 Node tests, 7 UI tests and 14 Chrome cases passed. Optional Mac translation checks were not enabled. Also exercised Goal, Compact and host tests with metrics, projections and checkpoints disabled. Scripted checks cover consent, person/session isolation, stale responses, guard behavior, live profile fallback and restart, not the subjective quality of generated titles or answers.
