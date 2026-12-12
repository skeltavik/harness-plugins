# Does conversational feedback prevent a second correction?

A useful learner should answer a fresh question about a previously corrected routing decision and leave project memory alone when the user changes subject. This paired pilot exercises both outcomes with a local instruction model and the real Pi session, tool dispatch, SQLite store and retrieval implementation.

## Protocol

Each language has two isolated project stores. Both start with the same two reviewed facts, the same lexical retrieval and the same available tools. Only observation of conversational feedback changes. The model chooses its own tool calls. No scorer or fixture supplies a tool decision. The model sees each correction as a normal user message in that conversation. Neither a proposal writer nor a classifier is configured, so the trial exercises associations with existing facts.

Every session gets a new Pi resource loader. Before dispatch, the harness checks the serialized provider request for both the feedback tool and the expected presence or absence of feedback instructions. Each arm contains three independent chat sessions. The user asks for a destination, supplies the correct route, and follows up with either a request to rephrase, an unrelated arithmetic question, or a translation containing quoted corrective language. Two further sessions ask about the route without the previous chat history. One varies the day in a familiar question. The other rephrases the task. All six arms use the fixtures committed in [live-cases.json](../eval/live-cases.json). The harness checks that none of the training or probe questions initially retrieves the target fact through lexical search.

The primary counts are held-out answers requiring another correction and ordinary follow-ups that change the persisted recall examples. A correct answer must finish and contain exactly the expected routing code after trimming outer whitespace. A response that reaches the 256-token limit counts as a miss. Each non-correction is also checked for model-issued feedback actions. We report the number of correct new associations to distinguish interpretation failures from retrieval failures. The arm order alternates across languages.

## Results on December 11, 2026

The live model returned the expected routing code on **0 of 6 held-out questions in each condition**. In the learning-enabled condition, it made no feedback tool call on any of the nine corrective turns. No correct association reached the local learner and no calibrated retrieval rule was fitted.

| Language | Learning | Corrective turns with a feedback call | New correct associations | Held-out answers requiring correction | Ordinary follow-ups changing memory |
|---|---|---:|---:|---:|---:|
| English | Off | 2/3 | 0/3 | 2/2 | 0/3 |
| English | On | 0/3 | 0/3 | 2/2 | 0/3 |
| Dutch | Off | 3/3 | 0/3 | 2/2 | 0/3 |
| Dutch | On | 0/3 | 0/3 | 2/2 | 0/3 |
| Japanese | Off | 2/3 | 0/3 | 2/2 | 0/3 |
| Japanese | On | 0/3 | 0/3 | 2/2 | 0/3 |

The controls produced zero feedback actions in both conditions. On corrective turns in the disabled condition the model sometimes attempted an association. The project opt-out prevented each write. The low false-learning count in the enabled condition accompanies zero successful learning.

Most initial answers expressed uncertainty or asked for more context. The user then supplied the route. This tests whether a model learns from a user correcting a knowledge gap. It gives little evidence about feedback that explicitly contradicts a confidently wrong answer. “Requiring correction” measures the absence of the requested code on a later question. It does not count human interventions observed in production. The sample covers one model, one quantization, one run, three languages and one routing task. The next comparison should test whether a separate LLM judgment can recognize corrective information after an abstention, using unseen conversations and the same false-learning controls.

The measured model was Qwen3-4B-Instruct-2507, Q4_K_M, running on CPU with llama.cpp build 13171 (commit `88405c1af`), Pi 1.8.0 and Node 26.15.0. The model file SHA-256 was `3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597`. [Pinned model weights](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF/tree/a06e946bb6b655725eafa393f4a9745d460374c9)

An earlier run reused a resource loader across sessions and failed the provider-payload check on replay. Its results are excluded. The corrected run completed both English and Dutch arms. A Japanese probe in the disabled arm reached the token limit. Both Japanese arms were rerun with the same model settings after the evaluator was updated to count truncated answers. One Japanese disabled-arm probe was truncated in the scored run.

## Offline follow-up: user-confirmed suggestions

`tests/suggestions.test.mjs` replays the same three languages with no model feedback calls. The optional terminal fallback offered the intended reviewed fact for 9/9 corrections and no dialog for the nine controls. After simulated approval, retrieval returned the target on all three day substitutions but none of the three paraphrases. These are fixture results on known cases, not a second live trial, a measure of model improvement, or evidence that users will accept the suggestions. The separate Pi session test exercises the dialog with a scripted model and UI.

## Reproduction

Start a local llama.cpp server with a tool-capable model, one slot, an 8192-token context, seed 41, temperature zero and its Jinja chat template enabled. Install the plugin's development dependencies, then run `node pi/auto-learn/eval/live.mjs` with Node 24 or later. It connects to the loopback server on port 8080. Set `AUTOLEARN_EVAL_PORT` to select another port. An optional language argument (`en`, `nl`, or `ja`) reruns both arms for that language. Per-arm progress goes to stderr and the complete JSON result to stdout. Disposable project data is removed on exit. This opt-in evaluator runs separately from offline CI.
