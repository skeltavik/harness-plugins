import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import piSsh from '../index.ts';
import { channel, channelArgs, remoteFileOps } from '../transport.ts';

const profile = '/tmp/pi-ssh-fixture/config';
const ctx = {mode:'tui', hasUI:true, sessionManager:{getSessionId:() => 'fixture'}};
const connection = {profile, signal:new AbortController().signal};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'pi-ssh-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  return dir;
}

test('adds only remote tools and rejects missing, ambiguous, expired and headless sessions', async () => {
  const tools = new Map();
  let replies = [];
  piSsh({registerTool:tool => tools.set(tool.name, tool), events:{emit(name, request) {
    assert.equal(name, 'harness:proton-pass:ssh');
    assert.equal(request.sessionId, 'fixture');
    replies.forEach(request.accept);
  }}});
  assert.deepEqual([...tools.keys()].sort(), ['proxmox_console','ssh_bash','ssh_edit','ssh_read','ssh_write']);
  for (const tool of tools.values()) {
    assert.equal(tool.executionMode, 'sequential');
    for (const key of ['profile','host','password','port','key','token']) assert.ok(!(key in tool.parameters.properties));
    const run = context => tool.execute('fixture', {command:'false',path:'/fixture'}, undefined, undefined, context);
    replies = [];
    await assert.rejects(run(ctx), /No active SSH/);
    replies = [connection, connection];
    await assert.rejects(run(ctx), /No active SSH/);
    replies = [{profile, signal:AbortSignal.abort()}];
    await assert.rejects(run(ctx), /No active SSH/);
    replies = [connection];
    await assert.rejects(run({...ctx,mode:'rpc'}), /local Pi TUI/);
  }
});

test('Proxmox uses only a session-bound capability with a stable title and no raw credential fields',async()=>{
  let tool;
  const jobs = [];
  const active = {...connection, async console(job,signal) {
    assert.equal(signal,connection.signal);
    jobs.push(job);
    return {ok:true,message:'Done'};
  }};
  piSsh({registerTool:def=>{if(def.name==='proxmox_console')tool=def;},events:{emit:(_name,request)=>request.accept(active)}});
  const metadata={operation:'provision',vmid:123,name:'demo-vm',username:'root'};
  const result=await tool.execute('fixture',metadata,undefined,undefined,ctx);
  assert.deepEqual(jobs,[{...metadata,title:'root@demo-vm'}]);
  assert.deepEqual(result.details,{ok:true});
  assert.equal(result.content[0].text,'Done');
});

test('OpenSSH receives one literal command, no independent master or login fallback', t => {
  const dir = fixture(t);
  const config = join(dir,'config');
  const socket = join(dir,'mux');
  writeFileSync(config, `Host session\n  ControlPath ${socket}\n`, {mode:0o600});
  // OpenSSH also parses options after a host unless explicitly stopped.
  const command = '-V';
  const args = channelArgs(config, command);
  assert.deepEqual(args.slice(-3), ['--','session',command]);
  assert.ok(!args.includes('-M'));
  const result = spawnSync('/usr/bin/ssh', ['-G', ...args], {encoding:'utf8'});
  assert.equal(result.status, 0, result.stderr);
  for (const line of ['controlpath '+socket,'identityagent none','proxycommand /usr/bin/false','batchmode yes','forwardagent no']) {
    assert.ok(result.stdout.split('\n').includes(line), line);
  }
  assert.match(result.stdout, /^host session$/m);
  assert.match(result.stdout, /^controlmaster (false|no)$/m);
  for (const path of ['-F', '/tmp/config','/tmp/../pi-ssh-a/config']) assert.throws(() => channelArgs(path, command));
});

test('aborted connection cannot start another channel', async () => {
  await assert.rejects(channel({profile:'invalid',signal:AbortSignal.abort()}, 'false'), /aborted/);
});

test('exact remote paths and stdin bytes survive shell quoting; short uploads do not overwrite', async t => {
  const dir = fixture(t);
  const path = join(dir, "space ' $(false)\n\" ; *", 'notes.txt');
  const content = "one\n' $HOME `false`\nπ\n";
  let interrupt = false;
  const run = async (active, script, {input}) => {
    assert.equal(active, connection);
    assert.ok(!script.includes(content));
    const result = spawnSync('/bin/sh', ['-c', script], {cwd:dir, input:interrupt ? input.slice(1) : input});
    if (result.status !== 0) throw new Error('transfer failed');
    return {output:result.stdout, exitCode:0};
  };
  const {read, edit, write} = remoteFileOps(connection, path, run);
  await write.mkdir('/ignored');
  await write.writeFile('/ignored', content);
  await read.access('/ignored');
  assert.equal((await read.readFile('/ignored')).toString(), content);
  await edit.access('/ignored');
  await edit.writeFile('/ignored','');
  assert.equal((await read.readFile('/ignored')).length, 0);
  await write.writeFile('/ignored', content);
  interrupt = true;
  await assert.rejects(edit.writeFile('/ignored','updated'), /transfer failed/);
  assert.equal(readFileSync(path,'utf8'), content);
  for (const file of ['relative','~/file','/path\0']) assert.throws(() => remoteFileOps(connection,file), /absolute/);
  const noisy = remoteFileOps(connection, path, async () => ({output:Buffer.from('banner\0text')}));
  await assert.rejects(noisy.edit.readFile(path), /Unexpected SSH shell output/);
});
