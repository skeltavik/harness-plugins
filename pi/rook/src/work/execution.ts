import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createModels, type Models } from '@earendil-works/pi-ai/models';
import type { Api, Model, AssistantMessage } from '@earendil-works/pi-ai';
import { AssistantEntry, createRegistry, Harness, type Registry } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { measure } from '../context/bounds.ts';

type Source = Pick<Models, 'streamSimple' | 'completeSimple'>;
export type Job = {
  source: Source;
  model: Model<Api>;
  database: string;
  prompt: string;
  requestId: string;
  signal: AbortSignal;
  registry?: Registry;
  charge: (usage: number) => void;
  admit: () => void;
  onIntent: (id: string) => void;
  onReceipt: (receipt: string, requestId?: string) => void;
};

// The provider is supplied by the interactive session, never rediscovered in the project.
// Guard both generation and summarization. Do not rely on a Pi extension hook throwing.
export function guarded(job: Job) {
  const { source, model, signal } = job;
  const models = createModels();
  models.getModel = (provider, id) => (provider === model.provider && id === model.id ? model : undefined);
  const account = (m: AssistantMessage) => {
    const u = m.usage;
    job.charge(u.totalTokens || u.input + u.output + u.cacheRead + u.cacheWrite);
    return m;
  };
  function check(messages: readonly unknown[]) {
    signal.throwIfAborted();
    const { bytes } = measure(messages);
    // Conservative UTF-8 upper estimate for text, including serialized tool data.
    const room = model.contextWindow - bytes - 4096;
    if (room < Math.min(8192, model.maxTokens)) throw Error('Insufficient context for a safe request');
    job.admit();
    return Math.min(room, model.maxTokens);
  }
  models.streamSimple = (m, c, o) => {
    const cap = check(c.messages);
    const stream = source.streamSimple(m, c, {
      ...o,
      maxRetries: 0,
      maxTokens: Math.min(cap, o?.maxTokens ?? cap),
      signal: o?.signal ? AbortSignal.any([signal, o.signal]) : signal,
    });
    // Durable awaits result() after reading the stream. Account exactly once.
    const result = stream.result.bind(stream);
    let pending: Promise<AssistantMessage> | undefined;
    stream.result = () => (pending ??= result().then(account));
    return stream;
  };
  models.completeSimple = async (m, c, o) => {
    const cap = check(c.messages);
    return account(
      await source.completeSimple(m, c, {
        ...o,
        maxRetries: 0,
        maxTokens: Math.min(cap, o?.maxTokens ?? cap),
        signal: o?.signal ? AbortSignal.any([signal, o.signal]) : signal,
      }),
    );
  };
  return models;
}

export async function execute(job: Job) {
  job.signal.throwIfAborted();
  const model = job.model;
  const h = await Harness.open(
    await openNodeSqliteStorage(job.database),
    {
      registry: job.registry ?? createRegistry(),
      models: guarded(job),
      settings: {
        retry: { enabled: false, maxRetries: 0 },
        restartLimit: 2,
        compaction: {
          enabled: true,
          reserveTokens: Math.ceil(model.contextWindow / 4),
          keepRecentTokens: Math.min(20000, Math.floor(model.contextWindow / 8)),
          backgroundTokens: 0,
        },
      },
    },
    ctx,
  );
  try {
    const root = await h.root(ctx, {
      agent: { model: { provider: model.provider, modelId: model.id }, maxTurns: 12 },
    });
    const abort = () => {
      void root.abort(ctx, { background: true }).catch(() => {});
    };
    job.signal.addEventListener('abort', abort, { once: true });
    try {
      job.signal.throwIfAborted();
      job.onIntent(job.requestId);
      const submission = await root.submit(
        { type: 'input', requestId: job.requestId, content: job.prompt },
        ctx,
      );
      const result = await submission.wait(ctx);
      if (result.status !== 'done' || result.type !== 'input') throw Error('Unanswered Durable submission');
      const entry = await root.commit((tx) => tx.entry(AssistantEntry, result.answer), ctx);
      const answer = entry?.model?.[0];
      if (answer?.role !== 'assistant' || answer.stopReason !== 'stop') throw Error('No completed answer');
      const text = answer.content
        .flatMap((c) => (c.type === 'text' ? [c.text] : []))
        .join('\n')
        .trim();
      if (!text) throw Error('Empty answer');
      job.signal.throwIfAborted();
      job.onReceipt(JSON.stringify({ submission: submission.id, entry: result.answer }));
      return text;
    } finally {
      job.signal.removeEventListener('abort', abort);
    }
  } finally {
    await h.close(ctx);
  }
}
