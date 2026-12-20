# rook-oi — Rust / Goose OI Kit pilot

A standalone, offline experiment. It does **not** drive Rook or launch another agent loop. Rust 1.95+ is required; the commands use an installed toolchain without changing the default.

```sh
cd pi/rook/experiments/rook-oi
cargo +1.99.1 test --locked
cargo +1.99.1 run --locked -- demo
printf '%s' '{"user_intent":["Repair recovery"],"next_step":"Verify restart"}' | cargo +1.99.1 run --locked -- render
```

The first build downloads dependencies. Subsequent runs can add `--offline` before `--`. No provider credentials are needed. `render` accepts a single structured handoff up to 128 KiB from stdin. Never pipe a raw session or secrets into it.

`demo` runs the **actual** `oi-kit-context-management` alpha.16 summarizer with a synthetic model. With no tool responses an overflow fails after one request. With ten tool results and a model that overflows until every result is omitted, the library makes five calls; a persistent overflow then fails. Four tests cover these bounds, handoff rendering and malformed input. These are not measurements of hosted model quality or latency.

**Decision:** keep the renderer available for evaluation. Do not layer the library's five potential requests on top of Durable recovery, or assume a summary that omits all tool evidence can verify a Rook task. Keep task evidence outside model-generated summaries.
