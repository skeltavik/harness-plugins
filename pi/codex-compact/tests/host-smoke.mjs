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
      assert.equal(tools.filter(t => t.name === 'load_skill').length, 1);
      assert.equal(tools.filter(t => t.name === 'secure_input').length, process.platform === 'linux' ? 1 : 0);
      if (['linux','darwin'].includes(process.platform)) {
        assert.equal(runner.getCommand('pass'), undefined);
        for (const name of ['ssh_bash','ssh_read','ssh_edit','ssh_write']) {
          const remote = tools.filter(t => t.name === name);
          assert.equal(remote.length, 1, name);
          assert.ok(!('host' in remote[0].parameters.properties));
          await assert.rejects(() => remote[0].execute('fixture', {path:'/fixture',command:'true'}, undefined, undefined,
            {mode:'tui', hasUI:true, sessionManager:{getSessionId:() => 'fixture'}}), /No active SSH connection/);
        }
        const pass = tools.filter(t => t.name === 'proton_pass');
        assert.equal(pass.length, 1);
        assert.deepEqual(Object.keys(pass[0].parameters.properties), ['action','title','username','loginHost','socketPath','website','policy','destination']);
        assert.deepEqual(pass[0].parameters.properties.action.enum, ['status','login','ssh','disconnect','logout','forget_host','test','copy_public','create','save_login','save_secret','save_note','generate_login','editor_login','editor_logout','viewer_logout','forget_editor','forget_viewer','use_login','use_api_key','diagnose_api_key','identify_api_item']);
        const denied = await pass[0].execute('fixture', {action:'exec', command:'version'}, undefined, undefined, {mode:'tui', hasUI:true});
        assert.deepEqual(denied.details, {code:'denied'});
        const tui = {mode:'tui', hasUI:true, ui:{select:async (_title, options) => {
          assert.deepEqual(options, ['user@server.example.test','Cancel']);
          return options[1];
        }}};
        const destination = 'user@server.example.test';
        const use = {action:'use_login',title:'Example',username:'demo',loginHost:'node',socketPath:'/run/demo.sock'};
        const disconnected = await pass[0].execute('fixture', use, undefined, undefined, tui);
        assert.deepEqual(disconnected.details,{code:'noConnection'});
        for (const args of [{...use,command:'test'}, {...use,destination}, {...use,password:'fixture'}, {action:'use_login'},
          {action:'identify_api_item',title:'ignored'}, {action:'identify_api_item',destination}, {action:'identify_api_item',binding:'sites'},
          {action:'diagnose_api_key',title:'ignored'}, {action:'diagnose_api_key',destination}, {action:'diagnose_api_key',binding:'sites'},
          {action:'use_api_key',title:'ignored'}, {action:'use_api_key',destination}, {action:'use_api_key',binding:'sites'},
          {action:'ssh',destination:123}, {action:'logout',destination}, {action:'save_login',destination}, {action:'save_secret',value:'fixture'}, {action:'generate_login',password:'fixture'}, {action:'ssh',extra:true}]) {
          const invalid = await pass[0].execute('fixture', args, undefined, undefined, tui);
          assert.deepEqual(invalid.details, {code:'denied'});
        }
        const cancelled = await pass[0].execute('fixture', {action:'ssh',destination}, undefined, undefined, tui);
        assert.deepEqual(cancelled.details, {code:'cancelled'});
        const headless = await pass[0].execute('fixture', {action:'ssh'}, undefined, undefined, {mode:'rpc', hasUI:true});
        assert.deepEqual(headless.details, {code:'tui'});
        // The status workflow requires an actual dialog interface, not just hasUI.
        // Reuse the inert TUI fixture; no real user, credentials or bridge connection.
        const status = await pass[0].execute('fixture', {action:'status'}, undefined, undefined, tui);
        assert.deepEqual(status.details, {code:'config'}); // bridge found via the installed package, no credentials
      }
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
