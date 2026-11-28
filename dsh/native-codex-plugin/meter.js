import TokenMeter from '@deepseek-ai/dsh-token-meter';
import { estimateMessage, estimateContent, estimateToolsTokens } from '@deepseek-ai/dsh-token-meter/estimate';
import { deepFreeze } from '@deepseek-ai/dsh-util-values';
import { nativeMeta, expandOriginals, isCompatible, policyContext } from './state.js';

/** Public serializer faces only; no access to the stock meter's folds or usage anchors. */
function priceOriginals(ctx, originals, header) {
  const llm = ctx.get('llm');
  const route = header?.config;
  const pricing = route === undefined ? undefined : llm?.imageRequestPricing(route.provider, route.model);
  let total = 0;
  for (const original of expandOriginals(originals)) {
    const content = original.content.map(block => block.type === 'file' && llm !== undefined
      ? { type: 'text', text: llm.fileRequestText(block.attachment) } : block);
    if (pricing === undefined) {
      total += estimateMessage({ ...original, content });
      continue;
    }
    const images = content.filter(block => block.type === 'image');
    const prices = pricing.priceImages(images);
    if (prices.length !== images.length) throw new Error('Native Codex: image pricing returned an inconsistent occurrence count');
    total += estimateMessage({ ...original, content: content.filter(block => block.type !== 'image') });
    for (const price of prices) total += price.visualTokens + estimateContent([{ type: 'text', text: price.text }]);
  }
  return total;
}

/** Route-aware estimated pressure; the stock fixed heuristic remains the durable shadow-price vocabulary. */
export default class NativeTokenMeter extends TokenMeter {
  measure(session, requestHeader) {
    const base = super.measure(session, requestHeader);
    const header = requestHeader ?? session.requestHeader();
    let found = false;
    const nodes = base.nodes.map(node => {
      const event = session.eventAt(node.seq);
      const message = session.deriveEventMessage(event);
      const meta = nativeMeta(message);
      if (meta === undefined) return node;
      found = true;
      const compatible = policyContext.getStore()?.portable !== true
        && isCompatible(meta, header?.config.provider, header?.config.model);
      const tokens = compatible ? meta.tokenCount : priceOriginals(this.ctx, meta.originals, header);
      // Keep the stock heuristic price: scalar projections append the real portable
      // transcript, not the adapter's native window. Its shadow claim must match.
      return { ...node, tokens };
    });
    if (!found) return base;
    const surfaceTokens = nodes.reduce((tokens, node) => tokens + node.tokens, 0);
    const totalTokens = surfaceTokens + estimateToolsTokens(header);
    // The stock usage anchor was priced using portable JSON; subtracting a native
    // delta from it is unsound. Start a clearly labelled estimated baseline instead.
    return deepFreeze({
      logRevision: base.logRevision,
      baseline: { kind: 'estimated', tokens: totalTokens },
      surfaceDeltaTokens: 0,
      totalTokens,
      surfaceTokens,
      nodes,
    });
  }

  estimateMessage(message) {
    return nativeMeta(message)?.tokenCount ?? super.estimateMessage(message);
  }
}
