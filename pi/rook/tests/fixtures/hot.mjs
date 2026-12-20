import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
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
  // Pi treats tools: [] as an explicit deny-all. Allow only these test tools;
  // manage_skill must stay excluded even when the memory module is enabled.
  tools: ['rook', 'ask_user_question', 'load_skill', 'web_search', 'recall_facts'],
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
  if (action === 'settings') {
    args.component = first;
    if (tail.length) args.setting = tail.join(' ');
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
      ui: {
        ...ctx.ui,
        theme: { fg: (_, x) => x },
        confirm: typeof approve === 'function' ? approve : async () => approve,
      },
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
  const maintenance = async (result) => {
    assert.match(await command('compact'), /Compaction requested/);
    for (let i = 0; i < 100; i++) {
      const health = await command('health');
      if (!health.includes('compaction requested')) {
        assert.match(health, result);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail('Agent maintenance never settled');
  };
  await maintenance(/recovery blocked .*compaction failed/);
  assert.equal(summaries, 0);
  assert.match(await command('status'), /blocked/);
  writeFileSync(projection, working);
  assert.match(await command('reload'), /generation 3 active/);
  assert.match(await command('status'), /blocked/);
  assert.equal(f.requests.length, 1);
  await maintenance(/ready .*compacted/);
  assert.ok(summaries > 0);
  assert.equal(f.manager.getEntries().filter((e) => e.type === 'compaction').length, 1);
  assert.match(await command('status'), /✓ a/);
  assert.equal(f.requests.length, 1);
  writeFileSync(file, original);
  assert.match(await command('reload'), /generation 4 active/);
  assert.match(await command('add a duplicate'), /Invalid task/);
  writeFileSync(settings, 'invalid');
  assert.match(await command('reload'), /rejected/);
  // No configuration change: a headless control agent can still recover.
  assert.match(await command('rollback', false), /generation 5 active/);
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
  const active = (name) => session.getActiveToolNames().includes(name);
  assert.equal(active('web_search'), true);
  const stale = runner.getAllRegisteredTools().find((t) => t.definition.name === 'web_search').definition;
  assert.match(await command('modules search off'), /generation 9 active/);
  assert.equal(JSON.parse(await command('modules')).search, false);
  assert.equal(readFileSync(settings, 'utf8'), config);
  assert.equal(active('web_search'), false);
  await assert.rejects(stale.execute('old', { query: 'fixture' }), /Stale/);
  assert.match(await command('rollback', false), /approval/);
  assert.match(await command('health'), /generation 9 .*ready/);
  assert.equal(JSON.parse(await command('modules')).search, false);
  assert.equal(active('web_search'), false);
  assert.deepEqual(runner.getRegisteredCommands(), []);
  assert.equal(f.requests.length, 2);
  // Exercise the real component adapters, not just registration counts.
  assert.match(await command('settings guardian', false), /Auto Mode Safety Guardian\s+Status: ON/);
  for (const [name, pattern] of [
    ['footer', /Style: .*Context bar:/],
    ['suggestions', /Next prompt: off/],
    ['memory', /mode=off/],
  ]) {
    assert.match(await command('settings ' + name), /unavailable/);
    assert.match(await command('modules ' + name + ' on'), /generation \d+ active/);
    assert.match(await command('settings ' + name, false), pattern);
    if (name === 'memory') {
      assert.equal(active('recall_facts'), true);
      assert.equal(active('manage_skill'), false);
      const exportFile = join(profile, 'v2.json');
      const data = JSON.stringify({
        version: 2,
        facts: ['Use test runner violet.', { scope: 'elsewhere', content: 'private row' }],
      });
      writeFileSync(exportFile, data);
      const preview = 'settings memory migrate dry-run ' + exportFile;
      assert.match(await command(preview, false), /approval/);
      const output = await command(preview);
      assert.match(output, /V2 dry-run[\s\S]*ready[\s\S]*foreign/);
      assert.doesNotMatch(output, /violet|private row/);
      assert.equal(readFileSync(exportFile, 'utf8'), data);
      assert.match(await command('settings memory', false), /pending=0/);
    }
    assert.match(await command('modules ' + name + ' off'), /generation \d+ active/);
    if (name === 'memory') {
      assert.match(await command('rollback', false), /approval/);
      assert.equal(JSON.parse(await command('modules')).memory, false);
      assert.equal(active('recall_facts'), false);
    }
    assert.match(await command('settings ' + name), /unavailable/);
    assert.match(await command('status'), /✓ a/);
  }
  for (const key of ['AUTOLEARN_HOME', 'AUTOLEARN_SKILLS_DIR']) {
    process.env[key] = join(profile, 'unapproved-root');
    try {
      assert.match(await command('modules memory on'), /rejected/);
      assert.equal(JSON.parse(await command('modules')).memory, false);
      assert.equal(existsSync(process.env[key]), false);
    } finally {
      delete process.env[key];
    }
  }
  for (const [name, initial] of [
    ['questions', true],
    ['dynamicContext', true],
    ['diagnostics', false],
  ]) {
    for (const enabled of [!initial, initial]) {
      assert.match(await command('modules ' + name + (enabled ? ' on' : ' off')), /generation \d+ active/);
      assert.equal(JSON.parse(await command('modules'))[name], enabled);
      if (name === 'questions') assert.equal(active('ask_user_question'), enabled);
      if (name === 'dynamicContext') assert.equal(active('load_skill'), enabled);
      assert.match(await command('health'), /ready/);
      assert.match(await command('status'), /✓ a/);
    }
  }
  assert.equal(f.manager.getSessionId(), sessionId);
  assert.equal(runner, session.extensionRunner);
  let prompt;
  assert.match(
    await command('rollback', async (_, message) => {
      prompt = message;
      return true;
    }),
    /generation \d+ active/,
  );
  assert.match(prompt, /diagnostics=true/);
  assert.equal(JSON.parse(await command('modules')).diagnostics, true);
  // A second agent's approved change supersedes an outstanding consent dialog.
  assert.match(
    await command('rollback', async () => {
      assert.match(await command('modules search on'), /generation \d+ active/);
      return true;
    }),
    /Session changed/,
  );
  assert.equal(JSON.parse(await command('modules')).search, true);
  assert.match(await command('status'), /✓ a/);
  assert.equal(f.requests.length, 2);
  assert.equal(readFileSync(settings, 'utf8'), config);
  assert.deepEqual(runner.getRegisteredCommands(), []);
  assert.deepEqual(f.errors, []);
  console.log('HOT PASS');
} finally {
  await session.extensionRunner.emit({ type: 'session_shutdown', reason: 'quit' });
  for (const fn of cleanup.reverse()) await fn();
}
