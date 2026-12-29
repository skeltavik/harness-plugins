import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(import.meta.url);
const search = process.argv.includes('--web-search');
const version = process.argv.find(arg => arg.startsWith('--pi-version='))?.split('=')[1];
assert.match(version ?? '', /^\d+\.\d+\.\d+$/);
if (process.argv[2] !== '--isolated') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'catalog-test-')));
  try {
    const repo = resolve(dirname(here), '../../..');
    const archive = join(root, 'catalog.tar');
    mkdirSync(join(root, 'package'));
    mkdirSync(join(root, 'workspace'));
    execFileSync('git', ['archive', '--output', archive, 'HEAD', 'package.json', 'pi'], { cwd: repo });
    execFileSync('tar', ['-xf', archive, '-C', join(root, 'package')]);
    execFileSync(process.execPath, [here, '--isolated', ...process.argv.slice(2)], {
      // The cold SDK import, local install and catalog checks share this watchdog.
      // Hosted Intel macOS can approach 20s even when every assertion passes.
      cwd: join(root, 'workspace'), timeout: 60000, stdio: 'inherit',
      env: {
        PATH: [dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
        HOME: root, TMPDIR: root, PI_CODING_AGENT_DIR: join(root, 'profile'),
        PI_OFFLINE: '1', PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0',
      },
    });
  } finally { rmSync(root, { recursive:true, force:true }); }
} else {
  let fetches = 0;
  globalThis.fetch = () => { fetches++; throw Error('Offline test'); };
  const sdk = '@earendil-works/pi-coding-agent';
  const { VERSION } = await import(sdk);
  const { fixture } = await import('./fixture.mjs');
  assert.equal(VERSION, version);
  const cli = join(dirname(fileURLToPath(import.meta.resolve(sdk))), 'cli.js');
  const root = process.env.HOME;
  const source = join(root, 'package', search ? 'pi/codex-web-search' : '');
  const cleanup = [];
  const f = await fixture({ after: fn => cleanup.push(fn) }, ['stop'], {
    disk:{root},
    install() {
      execFileSync(process.execPath, [cli, 'install', source], {timeout:8000});
      return [];
    },
  });
  const runner=f.session.extensionRunner;
  try {
    const tools = runner.getAllRegisteredTools().map(t => t.definition);
    assert.equal(runner.getCommand('auto'),undefined);
    assert.equal(runner.getCommand('rook'),undefined);
    assert.ok(!tools.some(t => t.name === 'rook'));
    const matches = tools.filter(t => t.name === 'web_search');
    assert.equal(matches.length, 1);
    assert.equal(matches[0].parameters.properties.query.type, 'string');
    if (!search) {
      for (const name of ['codex-compact','next-prompt','footer','autolearn']) assert.ok(runner.getCommand(name), name);
      assert.equal(tools.filter(t => t.name === 'secure_input').length, process.platform === 'linux' ? 1 : 0);
      await f.session.prompt('Offline fixture');
      assert.equal(f.requests.length, 1);
    }
    assert.deepEqual(f.errors, []);
    assert.equal(fetches,0);
    console.log('Pi '+VERSION+' clean install passed: '+(search ? 'standalone search' : 'default catalog'));
  } finally {
    await runner.emit({type:'session_shutdown',reason:'quit'});
    for (const fn of cleanup.reverse()) await fn();
  }
}
