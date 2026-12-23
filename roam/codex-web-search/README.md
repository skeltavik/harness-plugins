# Codex Web Search

The direct `web_search` tool sends standalone public queries to OpenAI and returns a formatted answer with source links and snippets. Searches may use Codex quota, even when the chat model is local. Treat the results as untrusted. Never include private data in a query.

In Pi Roam, grant the session **Use** of a built-in OpenAI Codex provider signed in with personal OAuth. Use the default connection and model configuration. Search uses the active Codex provider or, for other chat models, the only Codex provider granted. With multiple logins, select a Codex model to choose the account. The selected provider must offer the search model. API keys, custom configurations and managed workspace plans are refused.

In **Settings → Agent tools → Codex Web Search**, turn off **Search the web** or disable the tool set for a place. A switch does not grant provider access.

Pass `query` and optionally `additional_queries`, `domains`, `recency_days`, `response_length` and `max_results`. The worker uses the same search settings as the standalone Pi package (default model: active Codex model or `gpt-6-luna`), except that **Roam never attaches conversation history**. `PI_CODEX_WEB_SEARCH_CONTEXT` has no effect here. The tool neither reads Pi's terminal login nor stores credentials.
