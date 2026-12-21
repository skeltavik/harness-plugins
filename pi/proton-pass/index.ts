import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { basename, join } from 'node:path';
import { Type } from 'typebox';
import { StringEnum } from '@earendil-works/pi-ai';
import { getAgentDir, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { messages, modelActions, workflow, type Request, type Reply } from './workflow.ts';

const home = homedir();
const helper = fileURLToPath(new URL('./bridge.ts', import.meta.url));
const node = basename(process.execPath) === 'node' ? process.execPath :
  ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node'].find(path => existsSync(path));
const success = new Set(['ready', 'out', 'connected', 'disconnected', 'signed', 'created', 'copied']);
const actions = [...modelActions, 'logout'];

type Connection = { profile: string; signal: AbortSignal; close: () => Promise<void> };

function sessionBridge() {
  const session = randomBytes(16).toString('hex');
  let current: Connection | undefined;
  let used = false;

  function launch(request: Request, signal?: AbortSignal): Promise<Reply> {
    return new Promise(resolve => {
      if (!node) return resolve({code:'node'});
      if (signal?.aborted) return resolve({code:'cancelled'});
      const env: NodeJS.ProcessEnv = { HOME: home, PATH:'/usr/bin', LANG:'C.UTF-8' };
      for (const key of ['WAYLAND_DISPLAY','DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS']) {
        if (process.env[key]) env[key] = process.env[key];
      }
      // Fixed launcher only; no shell interpolation of user input.
      const child = spawn('/bin/sh', ['-c', 'ulimit -c 0 && exec "$@"', 'proton-pass', node,
        helper, join(getAgentDir(), 'proton-pass.json')], {
        env, cwd: home, detached: true, stdio: ['pipe', 'pipe', 'ignore'],
      });
      let output = '';
      let cancelled = false;
      let connection: Connection | undefined;
      const stop = () => {
        cancelled = true;
        if (child.pid) { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already stopped */ } }
      };
      const timer = setTimeout(stop, 300000);
      signal?.addEventListener('abort', stop, {once:true});
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', stop);
      };
      const closed = new Promise<void>(done => child.once('close', () => done()));
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        if (output.length + chunk.length > 65536) return stop();
        output += chunk;
        if (!output.endsWith('\n') || cancelled || signal?.aborted) return;
        try {
          const parsed = JSON.parse(output);
          if (!Object.hasOwn(messages, parsed.code)) return stop();
          if (parsed.code === 'connected') {
            if (request.action !== 'ssh' || typeof parsed.profile !== 'string' ||
                !/^\/[A-Za-z0-9_./-]+\/pi-ssh-[a-zA-Z0-9]+\/config$/.test(parsed.profile)) return stop();
            // Keep the pipe, not an SSH agent, alive across tool calls. Closing Pi also closes the pipe.
            const lifetime = new AbortController();
            child.once('close', () => lifetime.abort());
            connection = {
              profile: parsed.profile, signal: lifetime.signal,
              close: async () => { lifetime.abort(); child.stdin.end(); await closed; },
            };
            current = connection;
          } else if (request.action === 'ssh') child.stdin.end();
          cleanup();
          resolve(parsed);
        } catch { stop(); }
      });
      child.stdin.on('error', () => {});
      child.on('error', () => resolve({code:'failed'}));
      child.on('close', () => {
        cleanup();
        if (connection && current === connection) current = undefined;
        resolve({code:cancelled || signal?.aborted ? 'cancelled' : 'failed'});
      });
      child.stdin.write(JSON.stringify({...request, session}) + '\n');
      if (request.action !== 'ssh') child.stdin.end();
    });
  }

  async function call(req: Request, signal?: AbortSignal): Promise<Reply> {
    if (['disconnect','logout','shutdown'].includes(req.action)) {
      await current?.close();
      if (req.action === 'disconnect' || !used && req.action === 'shutdown') return {code:'disconnected'};
    }
    used = true;
    return launch(req, signal);
  }
  return {call, connection: () => current?.signal.aborted ? undefined : current};
}

export default function protonPass(pi: ExtensionAPI) {
  if (process.platform !== 'linux' && process.platform !== 'darwin') return;
  const bridge = sessionBridge();
  const lifetime = new AbortController();
  const runner = workflow(bridge.call, () => !!bridge.connection());
  const combined = (signal?: AbortSignal) => signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal;
  const message = (code: Reply['code']) => {
    const profile = bridge.connection()?.profile;
    return code === 'connected' && profile ? `${messages.connected} OpenSSH: ssh -F ${profile} session` : messages[code];
  };
  // Share only the current OpenSSH profile and its lifetime, never the vault or agent.
  let unsubscribe: (() => void) | undefined;
  pi.on('session_start', (_event, ctx) => {
    unsubscribe?.();
    if (ctx.mode !== 'tui' || !ctx.hasUI) return;
    const sessionId = ctx.sessionManager.getSessionId();
    unsubscribe = pi.events.on('harness:proton-pass:ssh', request => {
      const active = bridge.connection();
      if (!active || !request || typeof request !== 'object' ||
          !('sessionId' in request) || request.sessionId !== sessionId ||
          !('accept' in request) || typeof request.accept !== 'function') return;
      request.accept({profile:active.profile, signal:active.signal});
    });
  });
  pi.on('session_shutdown', async () => {
    unsubscribe?.();
    runner.close();
    lifetime.abort();
    await bridge.call({action:'shutdown'});
  });
  pi.registerCommand('pass', {
    description: 'Proton Pass | SSH authentication and key management. Never supply secrets.',
    getArgumentCompletions: prefix => actions.filter(c => c.startsWith(prefix)).map(value => ({value, label:value})),
    handler: async (args, ctx) => {
      if (ctx.mode !== 'tui' || !ctx.hasUI) return;
      const [action, destination, extra] = (args.trim() || await ctx.ui.select('Proton Pass | SSH', actions) || '').split(/\s+/);
      if (!action) return;
      if (!actions.includes(action) || extra || (destination && action !== 'ssh')) {
        return ctx.ui.notify('Use /pass ssh [user@host:port], disconnect, status, login, test, copy_public, create or logout.', 'warning');
      }
      const code = await runner.perform(action, ctx, combined(ctx.signal), true, destination);
      ctx.ui.notify(message(code), success.has(code) ? 'info' : 'warning');
    },
  });
  pi.registerTool({
    name: 'proton_pass',
    label: 'Proton Pass',
    description: 'SSH authentication and key management only. ssh reuses the active OpenSSH connection or asks the user locally for the destination. Never supply secrets.',
    promptSnippet: 'Authenticate once with Proton Pass for a reusable local OpenSSH profile. No remote execution in this tool.',
    promptGuidelines: [
      'Use proton_pass ssh for requested SSH authentication. The returned OpenSSH profile is bound to the selected account. Reuse it for that destination only. Use disconnect before switching. Never request tokens in chat or tool arguments. Stop on cancellation.',
    ],
    parameters: Type.Object({action: StringEnum([...modelActions])}, {additionalProperties:false}),
    executionMode: 'sequential',
    async execute(_id, args, signal, _update, ctx) {
      const code = typeof args.action === 'string' && Object.keys(args).length === 1
        ? await runner.perform(args.action, ctx, combined(signal)) : 'denied';
      return {content:[{type:'text' as const, text:message(code)}], details:{code}, isError:!success.has(code)};
    },
  });
}
