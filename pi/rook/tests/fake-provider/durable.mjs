import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { createModels } from '@earendil-works/pi-ai/models';
import { createRegistry, Harness } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';

export { ctx };
const model = {
  id: 'offline',
  provider: 'fixture',
  api: 'openai-responses',
  baseUrl: 'https://invalid.invalid',
  name: 'test',
  contextWindow: 32000,
  maxTokens: 4096,
  reasoning: false,
  input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
export const request = { type: 'input', content: 'synthetic question', requestId: 'rook-1' };
function response(reason, tokens = 20, text = 'synthetic answer') {
  return {
    role: 'assistant',
    api: model.api,
    provider: model.provider,
    model: model.id,
    timestamp: Date.now(),
    usage: {
      input: tokens,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: tokens,
      cost: { ...model.cost, total: 0 },
    },
    stopReason: reason,
    ...(reason === 'error' ? { errorMessage: 'Bad Request' } : {}),
    content: reason === 'stop' ? [{ type: 'text', text }] : [],
  };
}
export function fake({ tokens = 20, stall = false, crash = false, reason = 'stop', text, tools = [] } = {}) {
  const calls = [],
    started = Promise.withResolvers();
  return {
    calls,
    started: started.promise,
    models: Object.assign(createModels(), {
      getModel: () => model,
      streamSimple(_m, _context, options) {
        calls.push('generate');
        if (crash) process.exit(77); // child fixture only, after generation was durably admitted
        const stream = createAssistantMessageEventStream();
        const finish = (r) => {
          const msg = response(r, tokens, text);
          if (r === 'toolUse') msg.content = [tools.shift()];
          stream.push(
            ['error', 'aborted'].includes(r)
              ? { type: 'error', reason: r, error: msg }
              : { type: 'done', reason: r, message: msg },
          );
          stream.end(msg);
        };
        started.resolve();
        if (stall) options.signal.addEventListener('abort', () => finish('aborted'), { once: true });
        else finish(tools.length ? 'toolUse' : reason);
        return stream;
      },
      async completeSimple() {
        calls.push('compact');
        return response('error');
      },
    }),
  };
}
export async function pilot(file, options = {}) {
  const f = fake(options);
  const h = await Harness.open(
    await openNodeSqliteStorage(file),
    {
      registry: createRegistry(),
      models: f.models,
      settings: {
        retry: { enabled: false, maxRetries: 0 },
        restartLimit: 2,
        compaction: {
          enabled: true,
          reserveTokens: 4096,
          backgroundTokens: 0,
          keepRecentTokens: 1,
        },
      },
    },
    ctx,
  );
  const root = await h.root(ctx, { agent: { model: { provider: model.provider, modelId: model.id } } });
  return { ...f, h, root, close: () => h.close(ctx) };
}
