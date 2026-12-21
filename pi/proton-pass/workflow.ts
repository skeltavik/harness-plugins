import type { ExtensionContext } from '@earendil-works/pi-coding-agent';

// Only fixed messages and an active local OpenSSH profile path may reach the model.
export const messages = Object.freeze({
  config: 'Check the private proton-pass.json in the Pi profile, its permissions and SSH pins.',
  node: 'Node.js 22.18 or later is required.', cli: 'Install the official Proton Pass CLI first.',
  runtime: 'A private per-user temporary directory is required.',
  ready: 'Connected: configured vault (Viewer).', session: 'No valid scoped Proton Pass session.',
  missing: 'No saved restricted agent token.', identity: 'Wrong account type or agent name. Full accounts and regular PATs are refused.',
  scope: 'Access refused: expected only the configured vault with the required role.',
  format: 'Invalid agent token format. Do not paste credentials into chat.',
  login: 'Agent login failed. Check expiry and access in Proton Pass.',
  keyring: 'Desktop credential store unavailable or access denied.',
  store: 'Could not save the scoped token. The temporary login was discarded.',
  clear: 'Local logout attempted. Could not confirm removal of the saved agent token.',
  out: 'Signed out of this extension and cleared its saved credential.',
  localOnly: 'Local session removed. Remote logout could not be confirmed.',
  agent: 'The restricted SSH agent did not start.', keys: 'No usable SSH keys returned by the restricted agent.',
  key: 'The selected key is no longer available.', signed: 'Local signing verified. No remote login attempted.',
  sign: 'Local signing failed.', connected: 'SSH authenticated. Use the existing connection only for the selected destination.',
  disconnected: 'SSH connection closed.', active: 'A different SSH account is connected. Disconnect before switching destinations.',
  ssh: 'SSH authentication failed. Verify the trusted host key, network and authorized_keys.',
  target: 'Use user@hostname or user@IPv4 and a valid port.',
  title: 'Use an alphanumeric title with optional spaces, dots, underscores or hyphens (63 characters maximum).',
  create: 'Key creation not confirmed. Check the vault before retrying.', created: 'Ed25519 key created in configured vault.',
  copied: 'Public SSH key copied locally.', clipboard: 'Could not copy the public key.',
  cancelled: 'Cancelled. No automatic retry.', denied: 'Access denied.', failed: 'Proton Pass operation failed.',
  busy: 'A Proton Pass operation is already in progress.', tui: 'Proton Pass requires the local Pi TUI.',
  listed: 'SSH key selection ready.',
});

export const modelActions = ['status', 'login', 'ssh', 'disconnect', 'logout', 'test', 'copy_public', 'create'] as const;
export type Status = keyof typeof messages;
export type Request = { action: string; target?: string; title?: string; port?: number; fp?: string };
export type Identity = { fp: string; label: string; kind: string };
export type Reply = { code: Status; keys?: Identity[]; profile?: string };
export type Call = (request: Request, signal?: AbortSignal) => Promise<Reply>;
const fpPattern = /^SHA256:[A-Za-z0-9+/]{43}$/;

export function validTarget(s: unknown, port: number): s is string {
  if (typeof s !== 'string' || /[^A-Za-z0-9_.@-]/.test(s) || !Number.isInteger(port) || port < 1 || port > 65535) return false;
  const [user, host, extra] = s.split('@');
  return extra === undefined && /^[A-Za-z_][A-Za-z0-9_.-]{0,62}$/.test(user) && !!host && host.length <= 253 &&
    host.split('.').every(part => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(part));
}

function stop(code: Status): never { throw new Error(code); }
function parseDestination(value: string) {
  if (typeof value !== 'string') stop('target');
  const [target, rawPort, extra] = value.split(':');
  const port = Number(rawPort ?? 22);
  if (extra !== undefined || (rawPort !== undefined && !/^\d{1,5}$/.test(rawPort)) || !validTarget(target, port)) stop('target');
  return {target, port};
}
const format = (k: Identity) => `${k.label} (${k.kind}) ${k.fp}`;
export function workflow(call: Call, connected: () => boolean) {
  let busy = false;
  let closed = false;
  let selected: ReturnType<typeof parseDestination> | undefined;
  async function perform(action: string, ctx: ExtensionContext, signal?: AbortSignal, destination?: string): Promise<Status> {
    if (closed || !ctx.hasUI || ctx.mode !== 'tui') return 'tui';
    if (busy) return 'busy';
    busy = true;
    function check() { if (closed || signal?.aborted) stop('cancelled'); }
    async function run(action: string, args: Omit<Request, 'action'> = {}) {
      check();
      const result = await call({ action, ...args }, signal);
      check();
      if (!['ready','listed','signed','connected','disconnected','copied','created','out'].includes(result.code)) {
        stop(result.code);
      }
      return result;
    }
    async function pick(title: string, items: string[]) {
      check();
      const answer = await ctx.ui.select(title, items, {signal, timeout:90000});
      check();
      if (!answer || !items.includes(answer)) stop('cancelled');
      return answer;
    }
    async function ensure() {
      try { await run('status'); return; } catch (e) { if (!(e instanceof Error) || e.message !== 'session') throw e; }
      try { await run('resume'); } catch (e) {
        if (!(e instanceof Error) || e.message !== 'missing') throw e;
        const choice = await pick('Proton Pass | Viewer token in the separate private prompt, never in chat.',
          ['Sign in once', 'Remember restricted token in the desktop keyring']);
        await run(choice === 'Sign in once' ? 'login' : 'remember');
      }
    }
    try {
      check();
      if (!modelActions.some(name => name === action) || (destination !== undefined && action !== 'ssh')) return 'denied';
      if (action === 'disconnect' || action === 'logout') {
        selected = undefined;
        return (await run(action)).code;
      }
      if (action === 'status') return connected() ? 'connected' : (await run('status')).code;
      if (action === 'login') { await ensure(); return 'ready'; }
      if (action === 'create') {
        const title = await ctx.ui.input('Create an Ed25519 key with a one-use Editor token. Public label:');
        if (!title) return 'cancelled';
        if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,62}$/.test(title)) return 'title';
        return (await run('create', {title})).code;
      }
      let account: ReturnType<typeof parseDestination> | undefined;
      if (action === 'ssh') {
        if (destination !== undefined) account = parseDestination(destination);
        if (connected()) {
          return !account || (selected?.target === account.target && selected.port === account.port) ? 'connected' : 'active';
        }
        // Select the account once per connection, never per command.
        const title = 'SSH destination for this Pi session (full account access until disconnect)';
        if (destination !== undefined) {
          if (await pick(title, [destination, 'Cancel']) === 'Cancel') return 'cancelled';
        } else {
          const dest = await ctx.ui.input(title, 'user@host[:port]', {signal});
          if (!dest) return 'cancelled';
          account = parseDestination(dest);
        }
      }
      await ensure();
      const {keys} = await run('list', account);
      if (!Array.isArray(keys) || !keys.length || keys.some(k => !fpPattern.test(k.fp) ||
          !/^[A-Za-z0-9 ._@+:/-]{1,55}$/.test(k.label) || !/^[a-zA-Z0-9.@_-]{1,90}$/.test(k.kind))) return 'keys';
      let key = keys.length === 1 && action !== 'copy_public' ? keys[0] : undefined;
      if (!key) {
        const choice = await pick(action === 'copy_public' ? 'Copy public key to clipboard' : 'Select an SSH identity', keys.map(format));
        key = keys.find(k => format(k) === choice);
      }
      if (!key) return 'key';
      const result = await run(action === 'copy_public' ? 'copy' : action, {...account, fp:key.fp});
      if (result.code === 'connected') selected = account;
      return result.code;
    } catch (e) {
      return e instanceof Error && Object.hasOwn(messages, e.message) ? e.message as Status : 'failed';
    } finally { busy = false; }
  }
  return {perform, close: () => { closed = true; }};
}
