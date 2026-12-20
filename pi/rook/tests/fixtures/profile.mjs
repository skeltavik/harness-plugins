import { discoverAndLoadExtensions } from '@earendil-works/pi-coding-agent';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const catalog = JSON.parse(readFileSync(resolve(repo, 'package.json'), 'utf8')).pi.extensions;
const legacy = ['nerd-footer', 'pi-guardian', 'next-prompt', 'auto-learn', 'codex-compact'].map(
  (name) => 'pi/' + name + '/src/index.ts',
);
const paths = process.argv[2] === 'rollback' ? legacy : catalog;
globalThis.fetch = () => {
  throw Error('Network disabled for profile smoke test');
};
const x = await discoverAndLoadExtensions(
  paths.map((p) => resolve(repo, p)),
  process.cwd(),
  process.env.PI_CODING_AGENT_DIR,
);
assert.deepEqual(x.errors, []);
console.log(
  JSON.stringify({
    entries: x.extensions.length,
    commands: x.extensions.flatMap((e) => [...e.commands.keys()]),
    tools: x.extensions.flatMap((e) => [...e.tools.keys()]),
  }),
);
