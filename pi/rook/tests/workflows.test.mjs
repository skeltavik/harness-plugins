import test from 'node:test';
import assert from 'node:assert/strict';
import { questions } from '../src/ui/questions.ts';
import { loadout } from '../src/context/loadout.ts';
import search from '../../codex-web-search/src/index.ts';
import { attach } from '../src/pi/runtime.ts';
import { fixture } from './fake-provider/index.mjs';
import { compactText } from '../src/context/projection.ts';

function tool(factory) {
  const events = {};
  let definition;
  factory({
    registerTool: (def) => {
      definition = def;
    },
    on(name, fn) {
      events[name] = fn;
    },
  });
  return { definition, events };
}
const q = {
  question: 'Choose?',
  options: [
    { label: 'A', description: 'First', preview: 'example' },
    { label: 'B', description: 'Second' },
  ],
};
test('multiple questions support previews, toggling, custom input and cancellation without partial answers', async () => {
  const wait = [];
  const { definition: d } = tool((pi) => questions(pi, (reason) => wait.push(reason)));
  const choices = [0, 1, 0, 3, 2, 0];
  const ctx = {
    hasUI: true,
    abort() {
      wait.push('aborted');
    },
    ui: {
      select: async (_, items) => {
        assert.match(items[0], /example/);
        return items[choices.shift()];
      },
      input: async () => 'custom',
    },
  };
  const result = await d.execute(
    'id',
    { questions: [{ ...q, multiSelect: true }, q, q] },
    undefined,
    undefined,
    ctx,
  );
  assert.deepEqual(
    JSON.parse(result.content[0].text).map((a) => a.response),
    [['B'], ['custom'], ['A']],
  );
  assert.deepEqual(wait, []);
  choices.push(0);
  await assert.rejects(d.execute('id', { questions: [q, q] }, undefined, undefined, ctx), /Waiting/);
  assert.deepEqual(wait, ['aborted', q.question]);
});
test('loadout hides only direct optional tools when codemode is visible; indexed skills must pass nested read', async () => {
  const { definition: d, events } = tool(loadout);
  const input = {
    declared: [],
    callable: [{ name: 'read' }, { name: 'recall_facts' }],
    getExposure: () => 'direct',
  };
  assert.equal(d.prepareLoadout(input), undefined);
  input.declared.push({ name: 'codemode' });
  assert.deepEqual(d.prepareLoadout(input).hiddenDeclarations, ['recall_facts']);
  const systemPromptOptions = {
    selectedTools: ['load_skill', 'read', 'codemode'],
    hiddenTools: ['recall_facts'],
    sections: {},
    promptGuidelines: [],
    toolGuidelines: {},
    skills: [
      { name: 'fixture', description: 'A', baseDir: '/fixture', filePath: '/fixture/SKILL.md' },
      { name: 'hidden', description: 'B', disableModelInvocation: true },
    ],
  };
  events.before_agent_start({ systemPromptOptions });
  assert.match(systemPromptOptions.sections.skills, /fixture: A/);
  assert.doesNotMatch(systemPromptOptions.sections.skills, /hidden/);
  const calls = [];
  const read = (name) =>
    d.execute('id', { name }, undefined, undefined, {
      executeTool: async (tool, args) => {
        calls.push([tool, args]);
        return { isError: true };
      },
    });
  await assert.rejects(read('hidden'), /disabled/);
  await assert.rejects(read('fixture'), /failed/);
  assert.deepEqual(calls, [['read', { path: '/fixture/SKILL.md' }]]);
});
test('Rook search denies missing, negative and failed approval before auth or transport', async () => {
  const { definition: d } = tool((pi) => search(pi, true));
  let touches = 0;
  for (const confirm of [
    undefined,
    async () => false,
    async () => {
      throw Error('Cancelled');
    },
  ]) {
    const ctx = {
      hasUI: !!confirm,
      ui: { confirm },
      get modelRegistry() {
        touches++;
        throw Error('No registry access expected');
      },
    };
    await assert.rejects(
      d.execute('id', { query: 'fixture' }, undefined, undefined, ctx),
      /approval|Cancelled/,
    );
  }
  assert.equal(touches, 0);
});
test('direct Bad Request is terminal and does not create a goal prompt or dispatch on reload', async (t) => {
  const script = ['error', 'stop'];
  let api;
  const f = await fixture(t, script, {
    extensions: [
      (pi, dir) => {
        api = attach(pi, dir);
      },
    ],
  });
  await api.handle('goal direct failure', f.session.extensionRunner.createContext());
  await f.session.prompt('bad');
  await f.session.reload();
  assert.equal(f.requests.length, 1);
  assert.deepEqual(script, ['stop']);
  assert.equal(api.state().phase, 'blocked');
  assert.match(api.state().reason, /settled with error/);
  assert.deepEqual(f.errors, []);
  assert.equal(f.manager.getEntries().filter((e) => e.type === 'custom_message').length, 0);
});
test('text compaction cancels between chunks if the provider or branch changes under the same model ID', async () => {
  for (const change of ['provider', 'leaf', 'oauth']) {
    const event = {
      signal: new AbortController().signal,
      preparation: {
        firstKeptEntryId: 'cut',
        tokensBefore: 32000,
        turnPrefixMessages: [],
        messagesToSummarize: [0, 1].map((timestamp) => ({
          role: 'user',
          content: 'a'.repeat(16000),
          timestamp,
        })),
      },
    };
    let requests = 0;
    const ctx = {
      model: { id: 'fixture', provider: 'first', contextWindow: 32000 },
      sessionManager: { getSessionId: () => 'session', getLeafId: () => 'cut' },
      modelRegistry: {
        isUsingOAuth: () => false,
        streamSimple: () => ({
          result: async () => {
            requests++;
            if (change === 'provider') ctx.model.provider = 'second';
            if (change === 'leaf') ctx.sessionManager.getLeafId = () => 'other';
            if (change === 'oauth') ctx.modelRegistry.isUsingOAuth = () => true;
            return { stopReason: 'stop', content: [{ type: 'text', text: 'handoff' }] };
          },
        }),
      },
    };
    assert.deepEqual(await compactText(event, ctx), { cancel: true }, change);
    assert.equal(requests, 1);
  }
});
test('bounded text recovery rejects invalid output, oversized input and disconnected maintenance', async () => {
  const event = {
    signal: new AbortController().signal,
    preparation: {
      firstKeptEntryId: 'cut',
      tokensBefore: 100,
      messagesToSummarize: [{ role: 'user', content: 'synthetic', timestamp: 0 }],
      turnPrefixMessages: [],
    },
  };
  const ctx = {
    model: { id: 'fixture', contextWindow: 32000 },
    sessionManager: { getSessionId: () => 'fixture', getLeafId: () => 'cut' },
    modelRegistry: { isUsingOAuth: () => false },
  };
  let requests = 0;
  const provide = (text) => {
    ctx.modelRegistry.streamSimple = () => {
      requests++;
      return { result: async () => ({ stopReason: 'stop', content: [{ type: 'text', text }] }) };
    };
  };
  provide(' ');
  assert.deepEqual(await compactText(event, ctx), { cancel: true });
  provide('z'.repeat(25000));
  assert.deepEqual(await compactText(event, ctx), { cancel: true });
  ctx.modelRegistry.streamSimple = () => {
    requests++;
    throw Error('disconnected');
  };
  await assert.rejects(compactText(event, ctx), /disconnected/);
  event.preparation.messagesToSummarize[0].content = 'x'.repeat(25000);
  await assert.rejects(compactText(event, ctx), /budget/);
  assert.equal(requests, 3);
});
