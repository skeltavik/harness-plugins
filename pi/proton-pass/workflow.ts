import type { ExtensionContext } from '@earendil-works/pi-coding-agent';

import { validName, validPlan, previewText, type Plan } from './commands.ts';

// Key labels stay local. Only a separate, explicit review may release a command preview.
export const messages = Object.freeze({
  config: 'Set up a private proton-pass.json in the Pi profile. Check its permissions and SSH rules.',
  node: 'Node.js 22.18 or later is required.', cli: 'Install the official Proton Pass CLI first.',
  runtime: 'A private per-user temporary directory is required.',
  ready: 'Connected: configured vault (Viewer).', session: 'No valid scoped Proton Pass session.',
  missing: 'No saved restricted agent token.', identity: 'Wrong account type or agent name. Full accounts and regular PATs are refused.',
  scope: 'Access refused: expected only configured vault with the required role.',
  format: 'Invalid agent token format. Do not paste credentials into chat.',
  login: 'Agent login failed. Check expiry and access in Proton Pass.',
  keyring: 'Desktop credential store unavailable or access denied.',
  store: 'Could not save the scoped token. The temporary login was discarded.',
  clear: 'Local logout attempted. Could not confirm removal of the saved agent token.',
  out: 'Signed out of this extension and cleared its saved credential.',
  localOnly: 'Local session removed. Remote logout could not be confirmed.',
  agent: 'The restricted SSH agent did not start.', keys: 'No usable SSH keys returned by the restricted agent.',
  key: 'The selected key is no longer available.', signed: 'Local signing verified. No remote login attempted.',
  sign: 'Local signing failed.', connected: 'SSH authenticated and the fixed command true succeeded.',
  command: 'No matching reviewed command. Check the user, host pin, port, name and current policy.',
  executed: 'SSH command succeeded.',
  unconfirmed: 'SSH command failed or completion is unknown. Check the remote state before retrying.',
  ssh: 'SSH check failed. Verify the trusted host key, network and authorized_keys.',
  target: 'Use user@hostname or user@IPv4 and a valid port.',
  terminal: 'SSH terminal did not finish normally.', closed: 'SSH terminal closed.',
  title: 'Use an alphanumeric title with optional spaces, dots, underscores or hyphens (63 characters maximum).',
  create: 'Key creation not confirmed. Check the vault before retrying.', created: 'Ed25519 key created in configured vault.',
  copied: 'Public SSH key copied locally.', clipboard: 'Could not copy the public key.',
  cancelled: 'Cancelled. No automatic retry.', denied: 'Access denied.', failed: 'Proton Pass operation failed.',
  busy: 'A Proton Pass operation is already in progress.', tui: 'Proton Pass requires the local Pi TUI.',
  reset: 'All session approvals cleared.', listed: 'SSH key selection ready.',
});

export const modelActions = ['status', 'login', 'logout', 'ssh', 'exec', 'test', 'copy_public', 'create'] as const;
export type Status = keyof typeof messages;
export type Request = { action: string; target?: string; title?: string; port?: number; fp?: string; command?: string; revision?: string };
export type Identity = { fp: string; label: string; kind: string };
export type Reply = { code: Status; keys?: Identity[]; plan?: Plan; preview?: string };
type Call = (request: Request, signal?: AbortSignal) => Promise<Reply>;
const fpPattern = /^SHA256:[A-Za-z0-9+/]{43}$/;

export function validTarget(s: unknown, port: number): s is string {
  if (typeof s !== 'string' || /[^A-Za-z0-9_.@-]/.test(s) || !Number.isInteger(port) || port < 1 || port > 65535) return false;
  const [user, host, extra] = s.split('@');
  return extra === undefined && /^[A-Za-z_][A-Za-z0-9_.-]{0,62}$/.test(user) && !!host && host.length <= 253 &&
    host.split('.').every(part => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(part));
}

function stop(code: Status): never { throw new Error(code); }
const format = (k: Identity) => `${k.label} (${k.kind}) ${k.fp}`;
const protect = (code: string): Status => Object.hasOwn(messages, code) ? code as Status : 'failed';
export function workflow(call: Call) {
  const grants = new Map<string, string>();
  let busy = false;
  let closed = false;
  async function perform(req: Request, ctx: ExtensionContext, signal?: AbortSignal, manual = false,
      share?: (text: string) => void): Promise<Status> {
    if (closed || !ctx.hasUI || ctx.mode !== 'tui') return 'tui';
    if (busy) return 'busy';
    busy = true;
    function check() { if (closed || signal?.aborted) stop('cancelled'); }
    async function run(action: string, args: Omit<Request, 'action'> = {}) {
      check();
      const result = await call({ action, ...args }, signal);
      check();
      if (!['ready', 'listed', 'signed', 'connected', 'copied', 'created', 'out', 'closed', 'executed'].includes(result.code)) {
        stop(protect(result.code));
      }
      return result;
    }
    const pick = async (title: string, items: string[]) => {
      check();
      const answer = await ctx.ui.select(title, items, { signal, timeout: 90000 });
      check();
      if (!answer || !items.includes(answer)) stop('cancelled');
      if (answer === 'Deny') stop('denied');
      return answer;
    };
    async function login() {
      grants.clear();
      const choice = await pick('Proton Pass | configured vault only (Viewer)\nUse the pi-proton-pass token in the separate private prompt. Never put it in chat.',
        ['Deny', 'Sign in once', 'Remember restricted token in the desktop keyring']);
      return (await run(choice === 'Sign in once' ? 'login' : 'remember')).code;
    }
    async function ensure() {
      try { await run('status'); return; } catch (e) { if (!(e instanceof Error) || e.message !== 'session') throw e; }
      grants.clear();
      try { await run('resume'); } catch (e) {
        if (!(e instanceof Error) || e.message !== 'missing') throw e;
        await login();
      }
    }
    try {
      check();
      let {action, target, port = 22, title} = req;
      if (!manual && !modelActions.some(name => name === action)) return 'denied';
      if (action === 'status') return (await run('status')).code;
      if (action === 'reset') { grants.clear(); return 'reset'; }
      if (action === 'logout') {
        await pick('Sign out and forget the stored restricted token on this desktop?', ['Deny', 'Sign out']);
        grants.clear();
        return (await run('logout')).code;
      }
      if (action === 'login') { await ensure(); return 'ready'; }
      if (action === 'create') {
        if (manual) title = await ctx.ui.input('New Ed25519 key title (public label only)');
        if (!title) return 'cancelled';
        if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,62}$/.test(title) || /[\r\n]/.test(title)) return 'title';
        await pick(`Create Ed25519 key: ${title}\nConfigured vault only. Requires a separate pi-proton-pass-create Editor token, used once.`, ['Deny', 'Create key']);
        return (await run('create', {title})).code;
      }
      const command = req.command;
      if ((action === 'ssh' || action === 'exec') && !validTarget(target, port)) return 'target';
      if (action === 'exec' && !validName(command)) return 'command';
      if (!['ssh', 'exec', 'select', 'test', 'copy_public'].includes(action)) return 'denied';
      await ensure();
      if (action === 'select') {
        const task = await pick('Proton Pass | SSH', ['Check local signing', 'Copy public key', 'Test SSH login', 'Open SSH terminal']);
        action = ({'Check local signing':'test','Copy public key':'copy_public','Test SSH login':'ssh','Open SSH terminal':'terminal'})[task] ?? '';
        if (action === 'ssh' || action === 'terminal') {
          const dest = await ctx.ui.input('SSH destination', 'user@host[:port]');
          if (!dest) return 'cancelled';
          const parts = dest.split(':');
          if (parts.length > 2 || (parts.length === 2 && !/^\d{1,5}$/.test(parts[1]))) return 'target';
          target = parts[0]; port = Number(parts[1] ?? 22);
          if (!validTarget(target, port)) return 'target';
        }
      }
      const remote = action === 'ssh' || action === 'terminal' || action === 'exec';
      const grant = remote ? `${target}:${port}` : '';
      const args = remote ? {target, port} : {};
      if (action === 'ssh' && grants.has(grant)) {
        try { return (await run('ssh', {...args, fp: grants.get(grant)})).code; }
        catch (e) { grants.delete(grant); throw e; }
      }
      const {keys, plan} = await run('list', action === 'exec' ? {...args, command} : args);
      if (!Array.isArray(keys) || !keys.length || keys.some(k => !fpPattern.test(k.fp) ||
          !/^[A-Za-z0-9 ._@+:/-]{1,55}$/.test(k.label) || !/^[a-zA-Z0-9.@_-]{1,90}$/.test(k.kind))) return 'keys';
      let key = keys.length === 1 ? keys[0] : undefined;
      if (!key) {
        const selected = await pick(`Proton Pass | Select an SSH identity${remote ? ' for ' + grant : ''}`, keys.map(format));
        key = keys.find(k => format(k) === selected);
      }
      if (!key) return 'key';
      if (action === 'exec') {
        if (!validPlan(plan)) return 'command';
        const {line, revision, preview} = plan;
        const output = preview ? 'Optional local output review after success' : 'Status only';
        const fp = key.fp;
        await pick(`Proton Pass | Run once on ${grant}\nKey: ${fp}\n${output}\nCommand: ${line}`,
          ['Deny', 'Run once']);
        const result = await run('exec', {...args, fp, command, revision});
        if (result.code !== 'executed') return 'unconfirmed';
        // Sharing is a distinct consent decision; cancelling it must not imply a failed command.
        const text = preview && share && previewText(result.preview);
        if (text) {
          const quoted = text.split('\n').map(s => '| ' + s).join('\n');
          const choice = await ctx.ui.select(`Command succeeded on ${grant}. Untrusted output:\n${quoted}\nShare these lines with the model and save them in chat? Never share secrets.`,
            ['Keep private', 'Share once'], {signal, timeout:90000});
          if (choice === 'Share once' && !closed && !signal?.aborted) share(quoted);
        }
        return 'executed';
      }
      const label = {ssh: 'SSH login check (true)', terminal: 'Interactive SSH in a separate terminal', test: 'Local signing test', copy_public: 'Copy public key to the clipboard'}[action];
      const choices = ['Deny', 'Allow once'];
      if (action === 'ssh') choices.push('Allow this key and target for this Pi session');
      const choice = await pick(`Proton Pass | configured vault\n${label}${remote ? ' → ' + grant : ''}\n${format(key)}`, choices);
      const result = await run(action === 'copy_public' ? 'copy' : action, {...args, fp:key.fp});
      if (action === 'ssh' && choice === choices[2] && result.code === 'connected') grants.set(grant, key.fp);
      return result.code;
    } catch (e) {
      return e instanceof Error ? protect(e.message) : 'failed';
    } finally { busy = false; }
  }
  return {perform, close: () => { closed = true; grants.clear(); }};
}
