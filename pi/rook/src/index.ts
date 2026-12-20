import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { attach } from './pi/runtime.ts';
export default function rook(pi: ExtensionAPI) {
  attach(pi);
}
