import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { observe } from './pi/adapter.ts';

export default function rook(pi: ExtensionAPI) {
  let phase = 'idle';
  observe(pi, event => { phase = event; });
  pi.registerCommand('rook', { description: 'Rook lifecycle', handler: async (_, ctx) => {
    ctx.ui.notify('Rook: ' + phase, 'info');
  } });
}
