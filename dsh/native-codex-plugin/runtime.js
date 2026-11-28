import LlmRuntime, { isAgentLoopRequest, markAgentLoopRequest } from '@deepseek-ai/dsh-llm';
import { deepFreeze } from '@deepseek-ai/dsh-util-values';
import { projectRequest, replayContext } from './state.js';

/** Scope a detached, log-derived adapter representation across lazy iterator steps. */
function dispatch(options, invoke) {
  const projected = projectRequest(options);
  if (projected.options === options) return invoke(options);
  const input = deepFreeze(projected.options);
  if (isAgentLoopRequest(options)) markAgentLoopRequest(input);
  const parent = replayContext.getStore();
  const replays = new Map(parent?.replays ?? []);
  for (const [marker, meta] of projected.replays) replays.set(marker, meta);
  const context = { ...parent, replays };
  return (async function* () {
    const iterator = replayContext.run(context, () => invoke(input)[Symbol.asyncIterator]());
    let complete = false;
    try {
      while (true) {
        const item = await replayContext.run(context, () => iterator.next());
        if (item.done) { complete = true; return; }
        yield item.value;
      }
    } finally {
      if (!complete && iterator.return !== undefined) await replayContext.run(context, () => iterator.return());
    }
  })();
}

/** Replacement provider, not a patch to the installed service or its prototype. */
export default class NativeLlmRuntime extends LlmRuntime {
  stream(options) {
    return dispatch(options, input => super.stream(input));
  }

  async prepareCall(...args) {
    const prepared = await super.prepareCall(...args);
    return { ...prepared, stream: options => dispatch(options, input => prepared.stream(input)) };
  }
}
