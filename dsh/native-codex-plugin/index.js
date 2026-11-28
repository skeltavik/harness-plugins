import z from '@deepseek-ai/schemastery';
import { Service } from '@deepseek-ai/cordis';
import { createNativeAdapter } from './adapter.js';
import { NATIVE_PROVIDER } from './state.js';

export const name = 'native-codex-adapter';
export const inject = ['llm', 'credentials', 'attachments'];
export const Config = z.object({
  timeoutMs: z.number().step(1).min(1000).default(120000),
  maxStateBytes: z.number().step(1).min(1024).default(67108864),
});

class NativeCapability extends Service {
  constructor(ctx, adapter) { super(ctx, 'nativeCodex'); this.adapter = adapter; }
  compact(options) { return this.adapter.compact(options); }
  supportsNative(provider, model) { return this.adapter.supportsNative(provider, model); }
}

export function apply(ctx, config = {}) {
  const adapter = createNativeAdapter(ctx, {
    timeoutMs: config.timeoutMs ?? 120000,
    maxStateBytes: config.maxStateBytes ?? 67108864,
    streamIdleTimeoutMs: 120000,
    cacheRetention: 'short',
    transport: 'sse',
    maxRequestImageBytes: 20971520,
    maxRequestImages: 100,
    imageOffloadCountQuantum: 10,
    requestImagePixelBudget: 2000000,
    requestImageMaxBytes: 5242880,
    headers: {},
  });
  new NativeCapability(ctx, adapter);
  ctx.llm.registerAdapter([NATIVE_PROVIDER], adapter);
}
