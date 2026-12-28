import type { Login } from './logins.ts';
import type { UseLogin } from './use-login.ts';
import { accountFor, address, matches, parseHint, type Account, type hostBook, type Hint } from './hosts.ts';
export { validTarget } from './hosts.ts';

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
  out: 'Signed out of the selected role and cleared its saved credential.',
  signedOut: 'Signed out of the selected role. Saved credentials were not removed.',
  editorReady: 'Editor authorized for the configured vault.',
  apiProfile: 'No matching API profile. Configure a named binding in private proton-pass.json first.',
  apiItem: 'No unique eligible API key verified. Nothing submitted.',
  apiDiagList: 'Could not verify a complete, correctly scoped list of active vault items. Check the CLI and Viewer grant.',
  apiDiagMissing: 'No matching active item in the configured vault. Check the profile title and vault.',
  apiDiagDuplicate: 'Multiple active items match this title, including spelling variants. Use a unique title.',
  apiDiagTitle: 'The item title differs in case, whitespace or Unicode spelling. The profile requires an exact title.',
  apiDiagType: 'The matching item did not appear in the login filter. Only login items are supported.',
  apiDiagFilter: 'Could not verify the login filter result from the Proton Pass CLI.',
  apiDiagUsernameRead: 'The CLI could not read the username field. A missing field is not proof of an empty username.',
  apiDiagUsername: 'The CLI reported a nonempty username. The API profile requires an empty username.',
  apiDiagFieldRead: 'The CLI could not read the password field of the selected login.',
  apiDiagEmpty: 'The password field is empty. This profile requires the API key in that field.',
  apiDiagFormat: 'The password field is not in the supported single-line API key format.',
  apiDiagChanged: 'The item identity or username could not be reconfirmed. No API request made.',
  apiDiagReady: 'One exact login, empty username and usable field format verified. No API request made; key validity not tested.',
  apiRejected: 'API returned HTTP 401 or 403. No automatic retry.',
  apiUncertain: 'No valid API result. Check the destination and TLS privately. Do not retry automatically.',
  apiSites: 'UniFi API: at least one site visible. No site details returned.',
  apiEmpty: 'UniFi API: no sites visible.',
  apiGitHub: 'GitHub API: authenticated account confirmed. No account details returned.',
  loginPrompt: 'Unexpected login prompt or echo. Password not sent. Check the trusted session before continuing.',
  loginStopped: 'Private login stopped. Check the session. No automatic retry.',
  loginSent: 'Password submitted once. Authentication not confirmed. Private channel closed. Do not retry automatically.',
  loginUncertain: 'Login submission uncertain. Check the trusted session privately. Do not retry.',
  noConnection: 'Select an SSH account in this Pi session first.',
  metadata: 'Invalid non-sensitive login metadata.', policy: 'Choose a length from 16 to 128 and enough character classes for at least 96 bits.',
  duplicate: 'Duplicate title or ambiguous selection. Nothing was overwritten. Choose a unique title.',
  lookup: 'Could not verify the vault item. No password sent.',
  localOnly: 'Local session removed. Remote logout could not be confirmed.',
  agent: 'The restricted SSH agent did not start.', keys: 'No usable SSH keys returned by the restricted agent.',
  key: 'The selected key is no longer available.', signed: 'Local signing verified. No remote login attempted.',
  sign: 'Local signing failed.', connected: 'SSH authenticated. Use the existing connection only for the selected destination.',
  disconnected: 'SSH connection closed.', active: 'A different SSH account is connected. Disconnect before switching destinations.',
  ssh: 'SSH authentication failed. Verify the trusted host key, network and authorized_keys.',
  target: 'Use a valid host or user@host and an optional port.',
  hosts: 'Could not access private SSH history. Check ssh-hosts.json and its permissions.',
  forgotten: 'Removed the selected saved SSH destination. No credentials or connections changed.',
  noMatch: 'No matching saved SSH destination.',
  itemInput: 'Provide a title, a nonempty value and, if used, an HTTP(S) website without credentials.',
  itemTemplate: 'This Proton Pass CLI does not provide a supported note template. Nothing was saved.',
  itemWrite: 'Could not confirm item creation. Check Proton Pass before trying again.',
  saved: 'New item saved in the configured Proton Pass vault.',
  title: 'Use an alphanumeric title with optional spaces, dots, underscores or hyphens (63 characters maximum).',
  create: 'Key creation not confirmed. Check the vault before retrying.', created: 'Ed25519 key created in configured vault.',
  copied: 'Public SSH key copied locally.', clipboard: 'Could not copy the public key.',
  dialog: 'Private Pi dialog unavailable. No automatic retry.',
  dialogTimeout: 'Private Pi dialog timed out. No automatic retry.',
  cancelled: 'Cancelled. No automatic retry.', denied: 'Access denied.', failed: 'Proton Pass operation failed.',
  busy: 'A Proton Pass operation is already in progress.', tui: 'Proton Pass requires the local Pi TUI.',
  listed: 'SSH key selection ready.',
});

const saveActions = ['save_login', 'save_secret', 'save_note'] as const;
export type SaveAction = typeof saveActions[number];
export function isSaveAction(action: string): action is SaveAction {
  return saveActions.some(name => name === action);
}
export const modelActions = ['status', 'login', 'ssh', 'disconnect', 'logout', 'forget_host', 'test', 'copy_public', 'create', ...saveActions, 'generate_login','editor_login','editor_logout','viewer_logout','forget_editor','forget_viewer','use_login','use_api_key','diagnose_api_key'] as const;
export function isApiAction(action:unknown): action is 'use_api_key' | 'diagnose_api_key' {
  return action === 'use_api_key' || action === 'diagnose_api_key';
}
export type Status = keyof typeof messages;
export type Request = { action: string; target?: string; title?: string; port?: number; fp?: string; login?: Login; use?: UseLogin };
export type Identity = { fp: string; label: string; kind: string };
export type Reply = { code: Status; keys?: Identity[]; profile?: string };
export type Call<C = unknown> = (request: Request, signal?: AbortSignal, ctx?: C) => Promise<Reply>;

/** What the workflow asks a person, apart from the host it runs in. */
export type WorkflowUi = {
  pick(title: string, items: string[], signal?: AbortSignal): Promise<string | undefined>;
  input(title: string, placeholder: string | undefined, signal?: AbortSignal): Promise<string | undefined>;
  notify(message: string, kind: string): void;
};

/** The Pi TUI's dialogs, as a `WorkflowUi`: unavailable outside the local TUI. */
export function tuiUi(ctx: unknown): WorkflowUi | undefined {
  const ui = (ctx as { mode?: string; hasUI?: boolean; ui?: {
    select?: (title: string, items: string[], options?: { signal?: AbortSignal; timeout?: number }) => Promise<string | undefined>;
    input?: (title: string, placeholder?: string, options?: { signal?: AbortSignal }) => Promise<string | undefined>;
    notify?: (message: string, kind?: string) => void;
  } } | undefined);
  if (!ui || ui.hasUI !== true || ui.mode !== 'tui' || !ui.ui) return undefined;
  const dialogs = ui.ui;
  return {
    pick: (title, items, signal) =>
      dialogs.select ? dialogs.select(title, items, { signal, timeout: 90000 }) : Promise.resolve(undefined),
    input: (title, placeholder, signal) =>
      dialogs.input ? dialogs.input(title, placeholder, { signal }) : Promise.resolve(undefined),
    notify: (message, kind) => dialogs.notify?.(message, kind),
  };
}

const fpPattern = /^SHA256:[A-Za-z0-9+/]{43}$/;

function stop(code: Status): never { throw new Error(code); }
const format = (k: Identity) => `${k.label} (${k.kind}) ${k.fp}`;
export function workflow<C = unknown>(
  call: Call<C>, connected: () => boolean, hosts?: ReturnType<typeof hostBook>,
  uiOf: (ctx: C) => WorkflowUi | undefined = tuiUi as (ctx: C) => WorkflowUi | undefined,
) {
  let busy = false;
  let closed = false;
  let selected: Account | undefined;
  async function perform(action: string, ctx: C, signal?: AbortSignal, destination?: string, login?: Login, use?: UseLogin): Promise<Status> {
    const found = uiOf(ctx);
    if (closed || !found) return 'tui';
    const ui = found;
    if (busy) return 'busy';
    busy = true;
    function check() { if (closed || signal?.aborted) stop('cancelled'); }
    async function run(action: string, args: Omit<Request, 'action'> = {}) {
      check();
      const result = await call({ action, ...args }, signal, ctx);
      check();
      if (!['ready','listed','signed','connected','disconnected','copied','created','saved','out','signedOut','editorReady','apiSites','apiEmpty','apiGitHub','apiDiagReady'].includes(result.code)) {
        stop(result.code);
      }
      return result;
    }
    async function pick(title: string, items: string[]) {
      check();
      const answer = await ui.pick(title, items, signal);
      check();
      if (!answer || !items.includes(answer)) stop('cancelled');
      return answer;
    }
    function saved(hint?: Hint) {
      try { return (hosts?.list() ?? []).filter(item => !hint || matches(item, hint)); }
      catch { stop('hosts'); }
    }
    async function chooseAccount(hint?: Hint) {
      const title = 'SSH destination for this Pi session (full account access until disconnect)';
      const options = saved(hint).map(address);
      if (hint?.user) {
        const proposed = address(accountFor(hint));
        if (!options.includes(proposed)) options.push(proposed);
      }
      if (options.length) {
        const other = hint ? 'Use another username' : 'Enter a new destination';
        if (!hint?.user) options.push(other);
        const choice = await pick(title, [...options, 'Cancel']);
        if (choice === 'Cancel') stop('cancelled');
        if (choice !== other) return accountFor(parseHint(choice));
      }
      if (hint) {
        const user = await ui.input(`SSH username for ${hint.host}:${hint.port ?? 22} (full account access until disconnect)`, 'username', signal);
        if (!user) stop('cancelled');
        return accountFor({...hint, user});
      }
      const dest = await ui.input(title, 'user@host[:port]', signal);
      if (!dest) stop('cancelled');
      return accountFor(parseHint(dest));
    }
    async function ensure() {
      try { await run('status'); return; } catch (e) { if (!(e instanceof Error) || e.message !== 'session') throw e; }
      try { await run('resume'); } catch (e) {
        if (!(e instanceof Error) || e.message !== 'missing') throw e;
        const choice = await pick('Proton Pass | Viewer token in the masked Pi overlay, never in chat.',
          ['Sign in once', 'Remember restricted token in the desktop keyring']);
        await run(choice === 'Sign in once' ? 'login' : 'remember');
      }
    }
    try {
      check();
      if (!modelActions.some(name => name === action) ||
          (destination !== undefined && action !== 'ssh' && action !== 'forget_host')) return 'denied';
      if (action === 'use_login') {
        if (login || !use) return 'denied';
        if (!selected || !connected()) return 'noConnection';
        return (await call({action,use},signal,ctx)).code;
      }
      if (use) return 'denied';
      if (action === 'generate_login') return login ? (await run(action,{login})).code : 'denied';
      if (login) return 'denied';
      if (isApiAction(action)) {
        await ensure();
        return (await run(action)).code;
      }
      if (action === 'editor_login' || action === 'editor_logout' || action === 'forget_editor') return (await run(action)).code;
      const hint = destination === undefined ? undefined : parseHint(destination);
      if (action === 'forget_host') {
        const items = saved(hint);
        if (!items.length || !hosts) return 'noMatch';
        const choice = await pick('Remove a saved SSH destination', [...items.map(address), 'Cancel']);
        if (choice === 'Cancel') return 'cancelled';
        try { hosts.forget(accountFor(parseHint(choice))); } catch { return 'hosts'; }
        return 'forgotten';
      }
      if (['disconnect','logout','viewer_logout','forget_viewer'].includes(action)) {
        selected = undefined;
        return (await run(action)).code;
      }
      if (action === 'status') return connected() ? 'connected' : (await run('status')).code;
      if (action === 'login') { await ensure(); return 'ready'; }
      if (isSaveAction(action)) return (await run(action)).code;
      if (action === 'create') {
        const title = await ui.input('Create an Ed25519 key using the dedicated Editor. Public label:', undefined, signal);
        if (!title) return 'cancelled';
        if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,62}$/.test(title)) return 'title';
        return (await run('create', {title})).code;
      }
      let account: Account | undefined;
      if (action === 'ssh') {
        if (connected()) return !hint || (selected && matches(selected, hint)) ? 'connected' : 'active';
        account = await chooseAccount(hint);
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
      if (result.code === 'connected' && account) {
        selected = account;
        try { hosts?.remember(account); }
        catch { ui.notify('SSH connected, but the destination could not be saved.', 'warning'); }
      }
      return result.code;
    } catch (e) {
      return e instanceof Error && Object.hasOwn(messages, e.message) ? e.message as Status : 'failed';
    } finally { busy = false; }
  }
  return {perform, close: () => { closed = true; }};
}
