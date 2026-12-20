import { createJiti } from 'jiti';
import { fileURLToPath } from 'node:url';
import * as sdk from '@earendil-works/pi-coding-agent';
import * as ai from '@earendil-works/pi-ai';
import * as models from '@earendil-works/pi-ai/models';
import * as tui from '@earendil-works/pi-tui';
import * as durable from '@earendil-works/pi-durable';
import * as sqlite from '@earendil-works/pi-durable/storage/sqlite/node';
import * as chord from '@earendil-works/chord/context';
import * as schema from '@earendil-works/pi-schema';
import * as typebox from 'typebox';
import * as value from 'typebox/value';
import { supervise, type Factory } from './pi/supervisor.ts';

// Only the resident bridge and host dependencies keep their identity across generations.
// Never discover code in the workspace or accept an import path from a command.
export async function fresh() {
  const loader = createJiti(import.meta.url, {
    moduleCache: false,
    fsCache: false,
    tryNative: false,
    virtualModules: {
      '@earendil-works/pi-coding-agent': sdk,
      '@earendil-works/pi-ai': ai,
      '@earendil-works/pi-ai/models': models,
      '@earendil-works/pi-tui': tui,
      '@earendil-works/pi-durable': durable,
      '@earendil-works/pi-durable/storage/sqlite/node': sqlite,
      '@earendil-works/chord/context': chord,
      '@earendil-works/pi-schema': schema,
      typebox: typebox,
      'typebox/value': value,
    },
  });
  const configure = await loader.import<() => Factory>(
    fileURLToPath(new URL('./catalog.ts', import.meta.url)),
    { default: true },
  );
  return configure();
}
export default async function rook(pi: sdk.ExtensionAPI) {
  await supervise(pi, fresh);
}
