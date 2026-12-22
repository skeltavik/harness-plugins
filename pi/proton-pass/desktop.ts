import { check, reader, writer } from './policy.ts';
import type { Status } from './workflow.ts';

export type Run = (file: string, args: string[], options?: {
  env?: NodeJS.ProcessEnv; input?: string; timeout?: number; error?: Status; missingExit?: number;
}) => Promise<string>;

export function desktop(mac: boolean, run: Run, editor = false) {
  const role = editor ? 'editor' : 'viewer';
  // The keyring and clipboard stay platform-specific; all prompts live in Pi.
  const name = editor ? writer : reader;
  const attributes = ['service', 'proton-pass', 'application', name, 'purpose', role + '-agent'];
  const account = ['-s', 'pi-proton-pass.' + role, '-a', name];
  return {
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
