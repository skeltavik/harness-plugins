// Fork of pi-ssh 0.4.0 (MIT, see LICENSE). Local Pi tools are never overridden.
import {
  createBashTool, createEditTool, createReadTool, createWriteTool,
  type ExtensionAPI, type ExtensionContext,
} from '@earendil-works/pi-coding-agent';
import { createRemoteBashOps, remoteFileOps, type Connection } from './transport.ts';

export default function piSsh(pi: ExtensionAPI) {
  if (process.platform !== 'linux' && process.platform !== 'darwin') return;

  function connect(ctx: ExtensionContext, signal?: AbortSignal): Connection {
    if (ctx.mode !== 'tui' || !ctx.hasUI) throw new Error('SSH requires the local Pi TUI');
    const replies: Connection[] = [];
    pi.events.emit('harness:proton-pass:ssh', {
      sessionId: ctx.sessionManager.getSessionId(),
      accept: (connection: Connection) => replies.push(connection),
    });
    if (replies.length !== 1 || replies[0].signal.aborted) {
      throw new Error('No active SSH connection. Authenticate with Proton Pass first.');
    }
    const active = replies[0];
    return {profile:active.profile, signal:signal ? AbortSignal.any([signal, active.signal]) : active.signal};
  }

  pi.registerTool({
    name:'ssh_bash', label:'SSH Bash', executionMode:'sequential',
    description:'Run a command on the active SSH account in a fresh noninteractive login-directory shell. Timeout in seconds (default 300).',
    promptSnippet:'Execute a remote command on the current Proton Pass SSH connection.',
    promptGuidelines:[
      'For requested remote work, authenticate once with proton_pass ssh, then use ssh_bash, ssh_read, ssh_edit and ssh_write only for the selected destination. Local tools stay local. Stop on disconnect or cancellation; never retry locally.',
    ],
    parameters:createBashTool('/').parameters,
    async execute(id, args, signal, update, ctx) {
      const active = connect(ctx, signal);
      const tool = createBashTool('/', {operations:createRemoteBashOps(active), exposeSessionEnvironment:false});
      return tool.execute(id, args, active.signal, update);
    },
  });
  pi.registerTool({
    name:'ssh_read', label:'SSH Read', executionMode:'sequential',
    description:'Read a remote file by absolute path via SSH. Supports offset and limit in lines.',
    promptSnippet:'Read a remote file via SSH.',
    parameters:createReadTool('/').parameters,
    async execute(id, args, signal, update, ctx) {
      const active = connect(ctx, signal);
      const tool = createReadTool('/', {operations:remoteFileOps(active, args.path).read});
      // Pi probes local filename variants for read. Never probe a supplied remote path locally.
      return tool.execute(id, {...args, path:'/'}, active.signal, update);
    },
  });
  pi.registerTool({
    name:'ssh_edit', label:'SSH Edit', executionMode:'sequential',
    description:'Edit one remote file by absolute path via SSH. Each oldText must match exactly once.',
    promptSnippet:'Make precise replacements in a remote file via SSH.',
    parameters:createEditTool('/').parameters,
    async execute(id, args, signal, update, ctx) {
      const active = connect(ctx, signal);
      const tool = createEditTool('/', {operations:remoteFileOps(active, args.path).edit});
      return tool.execute(id, args, active.signal, update);
    },
  });
  pi.registerTool({
    name:'ssh_write', label:'SSH Write', executionMode:'sequential',
    description:'Create or overwrite a remote file by absolute path via SSH, creating parent directories.',
    promptSnippet:'Write a remote file via SSH.',
    parameters:createWriteTool('/').parameters,
    async execute(id, args, signal, update, ctx) {
      const active = connect(ctx, signal);
      const tool = createWriteTool('/', {operations:remoteFileOps(active, args.path).write});
      return tool.execute(id, args, active.signal, update);
    },
  });
}
