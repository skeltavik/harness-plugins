# Does conversational feedback prevent a second correction?

A useful learner should answer a fresh question about a previously corrected routing decision and leave project memory alone when the user changes subject. This paired pilot exercises both outcomes with a local instruction model and the real Pi session, tool dispatch, SQLite store and retrieval implementation.

## Protocol

Each language has two isolated project stores. Both start with the same two reviewed facts, the same lexical retrieval and the same available tools. Only observation of conversational feedback changes. The model chooses its own tool calls. No scorer or fixture supplies a tool decision. The model sees each correction as a normal user message in that conversation. Neither a proposal writer nor a classifier is configured, so the trial exercises associations with existing facts.

Each arm contains three independent chat sessions. The user asks for a destination, supplies the correct route, and follows up with either a request to rephrase, an unrelated arithmetic question, or a translation containing quoted corrective language. Two further sessions ask about the route without the previous chat history. One varies the day in a familiar question. The other rephrases the task. All six arms use the fixtures committed in [live-cases.json](../eval/live-cases.json). The harness checks that none of the training or probe questions initially retrieves the target fact through lexical search.

The primary counts are held-out answers requiring another correction and ordinary follow-ups that change the persisted recall examples. A correct answer must contain exactly the expected routing code after trimming outer whitespace. Each non-correction is also checked for model-issued feedback actions. We report the number of correct new associations to distinguish interpretation failures from retrieval failures. The arm order alternates across languages.

## Reproduction

Start a local llama.cpp server with a tool-capable model, one slot, an 8192-token context, seed 41, temperature zero and its Jinja chat template enabled. Install the plugin's development dependencies, then run `node pi/auto-learn/eval/live.mjs` with Node 24 or later. It connects to the loopback server on port 8080. Set `AUTOLEARN_EVAL_PORT` to select another port. Per-arm progress goes to stderr and the complete JSON result to stdout. Disposable project data is removed on exit. This opt-in evaluator runs separately from offline CI.
