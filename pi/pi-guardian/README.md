# Pi Guardian

Guardian reviews Pi tool calls against your current request. It uses a fast classifier, a second model for review and explanations, and (optionally) the active model’s rationale for ambiguous calls.

## Install and verify

Install through the [catalog](../../README.md#pi), or from the checkout root:

```sh
pi install ./pi/pi-guardian
```

Restart Pi or use `/reload`. Run `/auto` to check status, `/auto model` to choose a configured classifier, and `/auto test ls -la /tmp` to check a classification without running the command. A verifier uses your session model if the preferred model is unavailable; `/auto stage2 session` uses only the session model. The latest stable Pi host is exercised in [CI](../../.github/workflows/pi-plugins.yml).

Use `/auto` completions to discover settings and commands. `/auto strict` reviews more than the default `balanced` profile; `/auto relaxed` interrupts less. `/auto deny-block` blocks `deny` verdicts without asking. Headless sessions block when a confirmation is required.

## Data and approvals

Guardian is **not a sandbox**. Approve only providers allowed to process your workspace and prompts. Review models can receive redacted user text, recent action metadata and relevant precedents. Review does not include raw tool results, but scrubbed tool output still enters Pi’s normal conversation. Redaction recognizes common secret formats; it does not identify arbitrary confidential data. Filesystem checks at dispatch do not protect against concurrent changes by other processes.

- **Allow once** applies only to the pending call. **Allow & learn** saves a precedent; it is not blanket authorization for related connector actions. Review or remove saved precedents with `/auto memory` and `/auto forget`.
- **Allow in … this turn**, when offered, covers qualifying local `edit` / `write` calls in the shown folder; it does not authorize shell calls, sensitive paths, or actions outside that scope. Calls still undergo review. The next user message, settled run, or new session clears the approval. Reuse appears in the audit as `allowed_turn_grant`.
- An explicit `/auto trust` glob can bypass classification for matching extension tools. Use it only where you are comfortable skipping review.

## Optional embeddings

Local lexical matching is the default. Embeddings add semantic matching and are independent of the classifier selected in Pi.

- **Local (oMLX):** Start oMLX on `127.0.0.1:8000` with an embedding model, and add these fields to `auto-mode.json` in your Pi profile (use the exact model ID shown in oMLX):

  ```json
  {
    "similarityBackend": "embeddings",
    "embeddingModel": "omlx/harrier-oss-v1-0.6b-MLX-8bit"
  }
  ```

  Guardian sends embedding inputs only to `http://127.0.0.1:8000/v1/embeddings` and never follows redirects. It uses `OMLX_API_KEY` or the key from `~/.omlx/settings.json` if present. Reload Pi after editing the config.
- **GitHub Copilot:** Log in to GitHub Copilot in Pi (`/login`) and use an unqualified Copilot embedding model ID, such as `text-embedding-3-small`.
- **Other providers:** Use a qualified model ID, such as `openai/text-embedding-3-large`, for a Pi provider with an OpenAI-compatible endpoint.

`/auto similarity` reports how many precedents have vectors. Embeddings can add a request for a classified call when precedents exist. At most 2,000 characters of secret-redacted text per action or precedent go to the selected embedding provider. The oMLX setting does not change where classification runs. Embedding failures fall back to lexical matching, not another provider. Changing the provider or model refreshes vectors lazily; `/auto similarity lexical` stops using them without deleting them.

## State and diagnostics

Settings (`auto-mode.json`), precedents (`auto-mode-memory.json`) and the audit log (`auto-mode-audit.jsonl`) are stored in the Pi agent directory. `/auto log` shows recent decisions; `/auto log all` includes persisted decisions. Audit writes are bounded and asynchronous, so the file is not a complete record. An approval says the user allowed that call, not that review was unnecessary.

See [Contributing](../../CONTRIBUTING.md) for standard checks. From this package, `bun run eval` runs synthetic offline replay; `bun run eval:live` uses configured providers and measures only preflight (no tools run). `bun eval/bash-preflight-bench.ts` measures synthetic warm-cache preflight, not production command mix or classifier latency. It may skip fixtures with unsupported local Git configuration or missing ripgrep.
