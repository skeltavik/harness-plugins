import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from '@earendil-works/pi-coding-agent';
function observe(pi, record) {
  for (const name of ['session_start', 'agent_start', 'turn_start', 'agent_end', 'turn_end',
    'session_before_compact', 'session_compact', 'session_compact_failed', 'agent_before_settle', 'agent_settled'])
    pi.on(name, () => { record(name); });
}

export const model = {
  id: 'fixture',
  name: 'fixture',
  api: 'openai-responses',
  provider: 'openai',
  baseUrl: 'https://invalid.invalid',
  reasoning: false,
  input: ['text'],
  contextWindow: 32000,
  maxTokens: 4096,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};

export async function fixture(
  t,
  script,
  { extensions = [], tools = [], settings = {}, autoBind = true, disk, install } = {},
) {
  const root = disk?.root ?? mkdtempSync(join(tmpdir(), 'compact-test-'));
  const cwd = join(root, 'workspace'),
    agentDir = join(root, 'profile');
  mkdirSync(cwd, { recursive: true });
  mkdirSync(agentDir, { recursive: true });
  const trace = [],
    requests = [],
    errors = [];
  const runtime = await ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: null,
    modelsStorePath: join(agentDir, 'models.json'),
    refreshOnCreate: false,
    allowModelNetwork: false,
  });
  await runtime.setRuntimeApiKey('openai', 'inert');
  runtime.streamSimple = () => {
    throw Error('Live transport disabled');
  };
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    noExtensions: !install,
    additionalExtensionPaths: install?.(agentDir),
    noSkills: true,
    noThemes: true,
    noPromptTemplates: true,
    noContextFiles: true,
    extensionFactories: [
      (pi) => observe(pi, (e) => trace.push(e)),
      ...extensions.map((fn) => (pi) => fn(pi, agentDir)),
    ],
  });
  await loader.reload();
  if (loader.getExtensions().errors.length) throw Error(JSON.stringify(loader.getExtensions().errors));
  const settingsManager = SettingsManager.inMemory({
    retry: { enabled: false },
    compaction: {
      enabled: true,
      reserveTokens: 4096,
      keepRecentTokens: 1,
    },
    ...settings,
  });
  const sessions = join(agentDir, 'sessions');
  const manager = !disk
    ? SessionManager.inMemory(cwd)
    : disk.file
      ? SessionManager.open(disk.file, sessions, cwd)
      : SessionManager.create(cwd, sessions);
  const { session } = await createAgentSession({
    model,
    modelRuntime: runtime,
    resourceLoader: loader,
    settingsManager,
    cwd,
    agentDir,
    tools,
    sessionManager: manager,
    thinkingLevel: 'off',
  });
  t.after(() => {
    session.dispose();
    // A disk fixture is owned by the parent test across process exits.
    if (!disk) rmSync(root, { recursive: true, force: true });
  });
  const bind = () =>
    session.bindExtensions({
      onError: (e) => errors.push(String(e.error ?? e.message)),
      abortHandler: () => {
        void session.abort();
      },
    });
  if (autoBind) await bind();

  // Pi controls scheduling and compaction. Only the transport is substituted.
  session.agent.streamFunction = async (m, c, o) => {
    let body = { input: c.messages, model: m.id };
    body = (await o.onPayload?.(body, m)) ?? body;
    const stream = createAssistantMessageEventStream();
    let next = 'aborted';
    if (!o.signal?.aborted) {
      requests.push(body);
      if (requests.length > 10) { void session.abort(); throw Error('Fixture request limit exceeded'); }
      next = script.shift() ?? 'error';
      if (typeof next === 'function') next = await next({ session, signal: o.signal, body });
    }
    const reason = typeof next === 'string' ? next : next.reason;
    const usage = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { ...m.cost, total: 0 },
    };
    const msg = {
      role: 'assistant',
      api: m.api,
      provider: m.provider,
      model: m.id,
      timestamp: Date.now(),
      stopReason: reason,
      usage,
      content: next.content ?? (reason === 'stop' ? [{ type: 'text', text: 'ok' }] : []),
      ...(reason === 'error' ? { errorMessage: 'Bad Request' } : {}),
      ...(reason === 'length' ? { rawStopReason: 'incomplete.max_output_tokens' } : {}),
    };
    stream.push({ type: 'start', partial: msg });
    stream.push(
      ['error', 'aborted'].includes(reason)
        ? { type: 'error', reason, error: msg }
        : { type: 'done', reason, message: msg },
    );
    stream.end(msg);
    return stream;
  };
  return { trace, requests, errors, runtime, session, root, agentDir, cwd, bind, manager };
}
