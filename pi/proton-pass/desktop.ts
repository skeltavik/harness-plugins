import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { check, reader } from './policy.ts';
import type { Status } from './workflow.ts';

export type Run = (file: string, args: string[], options?: {
  env?: NodeJS.ProcessEnv; input?: string; timeout?: number; error?: Status; missingExit?: number;
}) => Promise<string>;

const dialog = `on run argv
  set agentName to item 1 of argv
  return text returned of (display dialog ("Proton Pass | " & agentName & " agent token") default answer "" with hidden answer buttons {"Cancel", "Sign in"} default button "Sign in" cancel button "Cancel")
end run`;
const quote = (arg: string) => "'" + arg.replaceAll("'", "'\\''") + "'";

export function desktop(mac: boolean, run: Run) {
  const attributes = ['service', 'proton-pass', 'application', reader, 'purpose', 'viewer-agent'];
  const account = ['-s', 'pi-proton-pass.viewer', '-a', reader];
  return {
    prompt(name: string) {
      const opts = {timeout: 180000, error: 'cancelled'} as const;
      return mac ? run('/usr/bin/osascript', ['-e', dialog, name], opts)
        : run('/usr/bin/zenity', ['--password', '--title=Proton Pass | ' + name + ' agent token'], opts);
    },
    lookup() {
      // Keychain errSecItemNotFound (-25300) has exit status 44. Denial is not a cache miss.
      return mac ? run('/usr/bin/security', ['find-generic-password', ...account, '-w'], {error:'keyring', missingExit:44})
        : run('/usr/bin/secret-tool', ['lookup', ...attributes], {error:'missing'});
    },
    async store(token: string) {
      if (!mac) {
        await run('/usr/bin/secret-tool', ['store', '--label=Pi Proton Pass - restricted SSH agent', ...attributes], {input:token, error:'store'});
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
    async terminal(dir: string, args: string[], signal: AbortSignal) {
      if (!mac) {
        await run('/usr/bin/foot', ['--hold', '--title=Proton Pass SSH', '/usr/bin/ssh', ...args], {timeout:7200000, error:'terminal'});
        return;
      }
      // Terminal.app launches a private file, not a command in an existing shell.
      // Only a manually approved, fixed SSH invocation with public arguments goes here.
      const launcher = join(dir, 'SSH.command');
      const started = join(dir, 'started');
      const script = `#!/bin/sh\numask 077\necho "$$" > ${quote(started)}\nexec /usr/bin/ssh ${args.map(quote).join(' ')}\n`;
      writeFileSync(launcher, script, {flag:'wx', mode:0o700});
      await run('/usr/bin/open', ['-a', 'Terminal', launcher], {error:'terminal'});
      const deadline = Date.now() + 30000;
      while (!existsSync(started) || !readFileSync(started, 'utf8').trim()) {
        check(Date.now() < deadline, 'terminal');
        await sleep(100, undefined, {signal});
      }
      rmSync(launcher);
      const pid = Number(readFileSync(started, 'utf8'));
      check(Number.isSafeInteger(pid) && pid > 1, 'terminal');
      // exec preserves the PID. Stop the scoped agent even if the user closed the window.
      while (true) {
        try { process.kill(pid, 0); } catch { return; }
        await sleep(250, undefined, {signal});
      }
    },
  };
}
