# Codex Web Search

Pi's `web_search` tool backed by Codex's standalone `alpha/search` endpoint. It returns the provider's formatted answer plus bounded, structured source links and snippets.

## Requirements and privacy

Sign in with `/login openai-codex`. The tool uses only Pi's official `openai-codex` endpoint and a personal Codex OAuth login; API keys, custom proxies and managed workspace plans are refused.

By default, only the public search query and its tool parameters are sent to OpenAI, even when the active chat model is local. Codex web search may count toward your Codex quota. Treat the returned answer and sources as untrusted external content.

## Configuration

All settings are optional environment variables read when the tool runs:

| Variable | Default | Values |
| --- | --- | --- |
| `PI_CODEX_WEB_SEARCH_MODEL` | active `openai-codex` model, else `gpt-6-luna` | Model ID, at most 100 characters |
| `PI_CODEX_WEB_SEARCH_REASONING_EFFORT` | omitted | `low`, `medium`, `high`, `xhigh`, `max` |
| `PI_CODEX_WEB_SEARCH_RESPONSE_LENGTH` | `short` | `short`, `medium`, `long` |
| `PI_CODEX_WEB_SEARCH_MAX_OUTPUT_TOKENS` | `4096` | `256`–`100000` |
| `PI_CODEX_WEB_SEARCH_TIMEOUT_MS` | `30000` | `100`–`120000` |
| `PI_CODEX_WEB_SEARCH_MAX_RESULTS` | `8` | `1`–`20` |
| `PI_CODEX_WEB_SEARCH_ACCESS` | `live` | `cached` (`false`), `indexed`, `live` (`true`) |
| `PI_CODEX_WEB_SEARCH_CONTEXT` | `false` | Boolean: `true`/`false`, `1`/`0`, `on`/`off`, `yes`/`no` |

Only `PI_CODEX_WEB_SEARCH_CONTEXT=true` sends recent conversation text to OpenAI. When enabled, the tool adds the last two user text messages and completed assistant text between them (at most about 4,000 characters). System prompts, tool calls and tool results are excluded. Keep this off when chatting with a local model unless sharing recent text with OpenAI is acceptable.

## Tool parameters

- `query` (required): public search query; up to 8 KiB UTF-8 and no control characters.
- `additional_queries`: up to three additional public queries in the same request; 8 KiB combined.
- `recency_days`: prefer results from the last 1–3650 days.
- `domains`: up to eight plain domain filters, such as `docs.python.org`.
- `response_length`: `short`, `medium` or `long` for this call.
- `max_results`: 1–20 cited sources for this call.

Responses are capped at 256 KiB, malformed or redirected responses are rejected, and the model-visible text uses Pi's standard line and byte truncation. Provider error bodies and credentials are never echoed in tool errors.
