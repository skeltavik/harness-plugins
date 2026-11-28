import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { zstdCompressSync } from 'node:zlib';
import { Session, SessionId } from '@deepseek-ai/dsh-session';
import { createUserMessage, createAssistantMessage } from '@deepseek-ai/dsh-llm';
import { sessionFormatCatalog } from '@deepseek-ai/dsh-session-format-catalog';
import { makeSummary, FORMAT, ENDPOINT } from '../state.js';

const execute = promisify(execFile);
const root = dirname(dirname(fileURLToPath(import.meta.url)));

for (const compression of ['none', 'zstd']) test(`stock V4 ${compression} persists only a private state reference and resumes/forks in a new process`, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-native-plugin-test-'));
  try {
    const items = [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Retained canonical item' }] },
      { type: 'compaction', encrypted_content: 'FAKE_OPAQUE_CHECKPOINT', future: { exact: [7, 'keep'] } }];
    const stateBytes = Buffer.from(JSON.stringify({ version: 1, items }));
    const digest = createHash('sha256').update(stateBytes).digest('hex');
    await writeFile(join(dir, digest), stateBytes, { mode: 0o600 });
    const original = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Keep the complete original request. '.repeat(100) }] });
    const session = Session.create(SessionId('native-plugin-persistence'));
    session.append('turn/start', { turn: 1 });
    const input = session.append('user/message', original, { surfaceOp: 'append' });
    session.append('step/start', { turn: 1, step: 1 });
    session.append('request/header', { header: { config: { provider: 'codex-native', model: 'gpt-6.1-sol' } }, reason: 'initial' });
    session.append('assistant/message', { turn: 1, step: 1, stream: [
      { type: 'chunk', time: 2, chunk: { type: 'block-start', index: 0, blockType: 'text' } },
      { type: 'chunk', time: 2, chunk: { type: 'block-end', index: 0, block: { type: 'text', text: 'Recent answer stays verbatim.' } } },
      { type: 'chunk', time: 2, chunk: { type: 'finish', reason: { kind: 'stop' } } },
    ], message: createAssistantMessage({
      source: { provider: 'codex-native', model: 'gpt-6.1-sol' }, content: [{ type: 'text', text: 'Recent answer stays verbatim.' }],
    }) }, { surfaceOp: 'append' });
    session.append('step/end', { turn: 1, step: 1 });
    session.append('turn/end', { turn: 1, reason: { kind: 'completed' } });
    session.append('compaction/start', { compactionId: 'compact-1', turn: null });
    const summary = makeSummary({ version: 1, format: FORMAT, endpoint: ENDPOINT, provider: 'codex-native', model: 'gpt-6.1-sol',
      tokenCount: stateBytes.length, accountScope: 'stable-account-hash',
      stateRef: { attachmentId: `sha256:${digest}`, bytes: stateBytes.length, name: 'codex-native-checkpoint.json' }, originals: [original] });
    const summarized = session.append('compaction/summary', { compactionId: 'compact-1', summary,
      shadowedRange: { start: input.seq, end: input.seq }, shadowedSeqs: [input.seq], shadowedTokenCount: 1000,
      provider: 'codex-native', model: 'gpt-6.1-sol' });
    session.append('user/message', createUserMessage({ source: { kind: 'compact-checkpoint', compactionId: 'compact-1' }, content: summary }),
      { surfaceOp: { op: 'replace', startSeq: input.seq, endSeq: input.seq }, sourceEventSeqs: [input.seq, summarized.seq] });
    session.append('compaction/end', { compactionId: 'compact-1', turn: null });
    const header = sessionFormatCatalog.encodeCurrentHeader({ ...session.header, delegationDepth: 0 }, 0);
    const text = [header, ...session.snapshotEvents().map(event => sessionFormatCatalog.encodeCurrentEvent(event))]
      .map(row => JSON.stringify(row)).join('\n') + '\n';
    assert(!text.includes('FAKE_OPAQUE_CHECKPOINT'));
    const path = join(dir, 'session.v4.jsonl' + (compression === 'zstd' ? '.zstd' : ''));
    await writeFile(path, compression === 'zstd' ? zstdCompressSync(Buffer.from(text)) : text, { mode: 0o600 });
    const child = `
      import assert from 'node:assert/strict';
      import {readFile} from 'node:fs/promises';
      import {zstdDecompressSync} from 'node:zlib';
      import {createHash} from 'node:crypto';
      import {Session,SessionId,buildForkSeed} from ${JSON.stringify(import.meta.resolve('@deepseek-ai/dsh-session'))};
      import {sessionFormatCatalog as codec} from ${JSON.stringify(import.meta.resolve('@deepseek-ai/dsh-session-format-catalog'))};
      import {nativeMeta,projectRequest} from ${JSON.stringify(new URL('../state.js', import.meta.url).href)};
      let bytes=await readFile(${JSON.stringify(path)});
      if(${JSON.stringify(compression)}==='zstd')bytes=zstdDecompressSync(bytes);
      const rows=bytes.toString('utf8').trim().split('\\n').map(row=>JSON.parse(row));
      const restore=codec.createRestore(rows[0],{recovery:'strict',validation:'current'});
      for(const row of rows.slice(1))restore.decodeRow(row);
      const artifact=restore.finish();
      const s=Session.fromRestore(SessionId(artifact.header.id),artifact.events,artifact.header,artifact.inheritedEventCount);
      const meta=nativeMeta(s.deriveMessages()[0]);assert(meta);
      assert.equal(meta.originals[0].id,${JSON.stringify(original.id)});
      const saved=await readFile(${JSON.stringify(join(dir, digest))});
      assert.equal('sha256:'+createHash('sha256').update(saved).digest('hex'),meta.stateRef.attachmentId);
      assert.equal(JSON.parse(saved).items[1].encrypted_content,'FAKE_OPAQUE_CHECKPOINT');
      assert.deepEqual(JSON.parse(saved).items[1].future,{exact:[7,'keep']});
      const projected=projectRequest({provider:'ordinary',model:'other',messages:s.deriveMessages()});
      assert.equal(projected.options.messages[0].id,${JSON.stringify(original.id)});
      assert(!JSON.stringify(projected.options.messages).includes('FAKE_OPAQUE_CHECKPOINT'));
      const events=s.snapshotEvents();const seed=buildForkSeed(events,events.at(-1).seq);
      const fork=Session.create(SessionId('native-plugin-fork'),seed);
      assert.deepEqual(nativeMeta(fork.deriveMessages()[0]).stateRef,meta.stateRef);
      console.log('resumed and forked native attachment-backed state');
    `;
    const result = await execute(process.execPath, ['--input-type=module', '-e', child], { cwd: root, timeout: 10000 });
    assert.match(result.stdout, /resumed and forked/);
    assert.deepEqual(await readFile(join(dir, digest)), stateBytes);
  } finally {
    // This exact directory was returned by mkdtemp above; no computed user/profile path is removed.
    assert(dir.startsWith(join(tmpdir(), 'dsh-native-plugin-test-')));
    await rm(dir, { recursive: true, force: true });
  }
});
