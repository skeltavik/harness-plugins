import { cpSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { fixture } from '../fake-provider/index.mjs';

globalThis.fetch = () => {
  throw Error('Network disabled');
};
const pi = fileURLToPath(new URL('../../../', import.meta.url));
const root = join(process.cwd(), 'copy');
const src = join(root, 'rook/src');
for (const part of [
  'rook',
  'codex-compact',
  'codex-web-search',
  'pi-guardian',
  'auto-learn',
  'next-prompt',
  'nerd-footer',
])
  cpSync(join(pi, part, 'src'), join(root, part, 'src'), { recursive: true });
symlinkSync(join(pi, 'rook/node_modules'), join(root, 'node_modules'), 'dir');
const profile = process.env.PI_CODING_AGENT_DIR;
mkdirSync(profile);
const settings = join(profile, 'rook.json');
const config = JSON.stringify({ version: 1, memory: false, footer: false, suggestions: false });
writeFileSync(settings, config);
const entry = await import(pathToFileURL(join(src, 'index.ts')).href);
const cleanup = [];
const f = await fixture({ after: (fn) => cleanup.push(fn) }, ['stop', 'stop'], {
  extensions: [entry.default],
});
const session = f.session,
  runner = session.extensionRunner,
  sessionId = f.manager.getSessionId();
const command = async (input, approve = true) => {
  const ctx = runner.createContext();
  const [action, first, ...tail] = input.split(' ');
  const args = { action };
  if (action === 'modules' && first) {
    args.feature = first;
    args.enabled = tail[0] === 'on';
  }
  if (action === 'goal') args.objective = first;
  if (action === 'add') {
    args.taskId = first;
    args.title = tail.at(-1);
    if (tail.length > 1) args.after = ['a'];
  }
  if (action === 'accept') {
    args.taskId = first;
    args.evidence = tail.join(' ');
  }
  const tool = runner.getAllRegisteredTools().find((t) => t.definition.name === 'rook').definition;
  try {
    const result = await tool.execute('fixture', args, undefined, undefined, {
      ...ctx,
      hasUI: true,
      ui: { ...ctx.ui, theme: { fg: (_, x) => x }, confirm: async () => approve },
    });
    return result.content[0].text;
  } catch (e) {
    return e.message;
  }
};
const file = join(src, 'kernel/run.ts'),
  original = readFileSync(file, 'utf8');
const projection = join(src, 'context/projection.ts'),
  working = readFileSync(projection, 'utf8');
try {
  assert.match(await command('health'), /generation 1 .*ready/);
  await command('goal fixture');
  await command('add a First');
  await command('add b after:a Second');
  await command('accept a verified');
  const status = await command('status');
  assert.match(status, /✓ a/);
  writeFileSync(file, 'invalid code ={');
  await command('reload', false);
  assert.match(await command('health'), /generation 1 .*ready/);
  assert.match(await command('reload'), /rejected/);
  assert.equal(await command('status'), status);
  writeFileSync(file, original.replace('Invalid task or prerequisite', 'new kernel active'));
  writeFileSync(
    projection,
    working.replace(
      'const p = event.preparation',
      "throw Error('broken compactor'); const p = event.preparation",
    ),
  );
  assert.match(await command('reload'), /generation 2 active/);
  assert.match(await command('add a duplicate'), /new kernel active/);
  assert.equal(await command('status'), status);
  await session.prompt('A'.repeat(14000));
  let summaries = 0;
  f.runtime.streamSimple = () => ({
    result: async () => {
      summaries++;
      return { content: [{ type: 'text', text: 'repair handoff' }], stopReason: 'stop' };
    },
  });
  await assert.rejects(session.compact());
  assert.equal(summaries, 0);
  assert.match(await command('status'), /blocked/);
  writeFileSync(projection, working);
  assert.match(await command('reload'), /generation 3 active/);
  assert.match(await command('status'), /blocked/);
  assert.equal(f.requests.length, 1);
  await session.compact();
  assert.ok(summaries > 0);
  assert.equal(f.manager.getEntries().filter((e) => e.type === 'compaction').length, 1);
  assert.match(await command('status'), /✓ a/);
  assert.equal(f.requests.length, 1);
  writeFileSync(file, original);
  assert.match(await command('reload'), /generation 4 active/);
  assert.match(await command('add a duplicate'), /Invalid task/);
  writeFileSync(settings, 'invalid');
  assert.match(await command('reload'), /rejected/);
  assert.match(await command('rollback'), /generation 5 active/);
  assert.match(await command('add a duplicate'), /new kernel active/);
  writeFileSync(settings, config);
  const runtime = join(src, 'pi/runtime.ts');
  const good = readFileSync(runtime, 'utf8');
  writeFileSync(runtime, good.replace('await controller?.close();', "throw Error('broken activation');"));
  assert.match(await command('reload'), /rejected/);
  assert.match(await command('status'), /✓ a/);
  writeFileSync(
    runtime,
    good.replace('terminal = undefined;\n    codex.start();', "throw Error('broken turn');"),
  );
  assert.match(await command('reload'), /generation 6 active/);
  await session.prompt('fault');
  assert.match(await command('health'), /paused/);
  assert.equal(f.requests.length, 1);
  writeFileSync(runtime, good);
  assert.match(await command('reload'), /generation 7 active/);
  await session.prompt('healthy');
  assert.equal(f.requests.length, 2);
  assert.equal(f.manager.getSessionId(), sessionId);
  assert.equal(f.trace.filter((e) => e === 'session_start').length, 1);
  assert.equal(runner, session.extensionRunner);
  assert.deepEqual(runner.getRegisteredCommands(), []);
  assert.equal(JSON.parse(await command('modules')).search, false);
  assert.match(await command('modules search on', false), /approval/);
  assert.equal(JSON.parse(await command('modules')).search, false);
  assert.match(await command('modules search on'), /generation 8 active/);
  assert.equal(JSON.parse(await command('modules')).search, true);
  const stale = runner.getAllRegisteredTools().find((t) => t.definition.name === 'web_search').definition;
  assert.match(await command('modules search off'), /generation 9 active/);
  assert.equal(JSON.parse(await command('modules')).search, false);
  assert.equal(readFileSync(settings, 'utf8'), config);
  await assert.rejects(stale.execute('old', { query: 'fixture' }), /Stale/);
  assert.deepEqual(runner.getRegisteredCommands(), []);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.errors, []);
  console.log('HOT PASS');
} finally {
  await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
  for (const fn of cleanup.reverse()) await fn();
}
