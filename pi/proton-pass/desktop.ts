import { check, reader, writer } from './policy.ts';
import type { Status } from './workflow.ts';

export type Run = (file: string, args: string[], options?: {
  env?: NodeJS.ProcessEnv; input?: string; timeout?: number; error?: Status; missingExit?: number;
}) => Promise<string>;

const dialog = `on run argv
  set agentName to item 1 of argv
  return text returned of (display dialog ("Proton Pass | " & agentName & " agent token") default answer "" with hidden answer buttons {"Cancel", "Sign in"} default button "Sign in" cancel button "Cancel")
end run`;

export function desktop(mac: boolean, run: Run, editor = false) {
  const role = editor ? 'editor' : 'viewer';
  const name = editor ? writer : reader;
  const attributes = ['service', 'proton-pass', 'application', name, 'purpose', role + '-agent'];
  const account = ['-s', 'pi-proton-pass.' + role, '-a', name];
  return {
    prompt(name: string) {
      const opts = {timeout: 180000, error: 'cancelled'} as const;
      return mac ? run('/usr/bin/osascript', ['-e', dialog, name], opts)
        : run('/usr/bin/zenity', ['--password', '--title=Proton Pass | ' + name + ' agent token'], opts);
    },
    async editorToken() {
      const opts = {timeout:180000, error:'cancelled'} as const;
      const title = 'Proton Pass | pi-proton-pass-create Editor token';
      if (mac) {
        const script = 'set resultDialog to display dialog "' + title + '" default answer "" with hidden answer buttons {"Cancel", "Remember", "Session only"} default button "Session only" cancel button "Cancel"\nreturn (button returned of resultDialog) & linefeed & (text returned of resultDialog)';
        const [button, token, ...extra] = (await run('/usr/bin/osascript',['-e',script],opts)).replace(/\n$/,'').split('\n');
        check(!extra.length && token && ['Session only','Remember'].includes(button), 'format');
        return {token,remember:button === 'Remember'};
      }
      const output = await run('/usr/bin/zenity',['--forms','--title=' + title,'--add-password=Editor token',
        '--add-combo=Remember in desktop keyring?','--combo-values=Session only|Remember','--separator=\x1f'],opts);
      const [token, choice, ...extra] = output.replace(/\n$/,'').split('\x1f');
      check(!extra.length && token && ['', 'Session only','Remember'].includes(choice), 'format');
      return {token,remember:choice === 'Remember'};
    },
    async approve(message: string) {
      const opts = {timeout:90000,error:'cancelled'} as const;
      if (mac) {
        await run('/usr/bin/osascript',['-e','on run argv\ndisplay dialog (item 1 of argv) with title "Pi | Proton Pass" buttons {"Cancel","Authorize"} default button "Cancel" cancel button "Cancel"\nend run',message],opts);
      } else {
        await run('/usr/bin/zenity',['--question','--no-markup','--default-cancel','--title=Pi | Proton Pass','--ok-label=Authorize','--text='+message],opts);
      }
    },
    lookup() {
      // Keychain errSecItemNotFound (-25300) has exit status 44. Denial is not a cache miss.
      return mac ? run('/usr/bin/security', ['find-generic-password', ...account, '-w'], {error:'keyring', missingExit:44})
        : run('/usr/bin/secret-tool', ['lookup', ...attributes], {error:'missing'});
    },
    async store(token: string) {
      if (!mac) {
        await run('/usr/bin/secret-tool', ['store', '--label=Pi Proton Pass - restricted ' + role, ...attributes], {input:token, error:'store'});
        return;
      }
      // security -i reads commands from a private pipe, never argv. -X accepts only hex.
      const input = `add-generic-password -U ${account.join(' ')} -X ${Buffer.from(token).toString('hex')}\n`;
      check(input.length < 4096, 'store');
      await run('/usr/bin/security', ['-i'], {input, error:'store'});
    },
    clear() {
      return mac ? run('/usr/bin/security', ['delete-generic-password', ...account], {error:'clear'})
        : run('/usr/bin/secret-tool', ['clear', ...attributes], {error:'clear'});
    },
    copy(publicKey: string) {
      return run(mac ? '/usr/bin/pbcopy' : '/usr/bin/wl-copy', [], {input:publicKey, error:'clipboard'});
    },
  };
}
