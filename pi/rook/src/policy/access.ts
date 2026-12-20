import { realpathSync, readFileSync, statSync } from 'node:fs';
import { relative, resolve, isAbsolute, sep } from 'node:path';
import { defineExtension, defineTool, createRegistry } from '@earendil-works/pi-durable';
import { obj, str } from '@earendil-works/pi-schema';

// Source files are explicitly granted by the operator. Capture immutable snapshots
// before execution so a later symlink or worker edit cannot redirect a read.
export function snapshot(cwd: string, files: string[]) {
  const root = realpathSync(cwd),
    sources = new Map<string, string>();
  if (files.length > 32) throw Error('Select at most 32 source files');
  for (const name of files) {
    const file = realpathSync(resolve(root, name)),
      path = relative(root, file);
    if (
      isAbsolute(path) ||
      path.split(sep).some((s) => s.startsWith('.')) ||
      path !== name ||
      /\.(pem|key|p12)$|(^|\/)(auth|credentials)\.json$/i.test(path)
    )
      throw Error('Path not permitted');
    const info = statSync(file);
    if (!info.isFile() || info.size > 256 * 1024) throw Error('Expected a regular file up to 256 KiB');
    sources.set(path, readFileSync(file, 'utf8'));
  }
  return sources;
}
export function readRegistry(files: ReadonlyMap<string, string>) {
  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: 'rook-reader',
      tools: [
        defineTool({
          name: 'read_source',
          description: 'Read an approved source snapshot, up to 12k characters.',
          parameters: obj({ path: str() }),
          replay: 'safe',
          execute: async ({ path }) => {
            const content = files.get(path);
            if (content === undefined) throw Error('Source not granted');
            return { output: [{ type: 'text', text: content.slice(0, 12000) }] };
          },
        }),
      ],
    }),
  );
  return registry;
}
