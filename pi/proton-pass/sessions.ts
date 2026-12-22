import { existsSync, lstatSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { desktop, type Run } from './desktop.ts';
import type { Ask } from './dialogs.ts';
import { check, Refused, verifyAgent, verifyVault } from './policy.ts';

export function privateDir(dir: string) {
  const st = lstatSync(dir, {throwIfNoEntry:false});
  check(st?.isDirectory() && st.uid === process.getuid!() && !(st.mode & 0o077), 'runtime');
}

// One credential store entry and one private CLI session directory per role. No role fallback.
export function scopedSession(editor: boolean, runtime: string, session: string, vault: string | undefined,
    env: NodeJS.ProcessEnv, mac: boolean, run: Run, findCli: () => string, ask: Ask) {
  const dir = join(runtime, (editor ? 'pi-pp-editor-' : 'pi-proton-pass-') + session);
  const ui = desktop(mac,run,editor);
  const scoped = {...env, PROTON_PASS_SESSION_DIR:dir,
    PROTON_PASS_AGENT_REASON:editor ? 'Authorized vault creation in Pi' : 'SSH and approved login authentication in Pi'};
  async function logout(forget = false) {
    let ok = true;
    if (existsSync(dir)) {
      privateDir(dir);
      try { await run(findCli(), ['logout','--force'], {env:scoped,timeout:12000}); }
      catch { ok = false; }
      finally { rmSync(dir,{recursive:true,force:true}); }
    }
    if (forget) await ui.clear();
    return ok ? (forget ? 'out' : 'signedOut') : 'localOnly';
  }
  async function authorize() {
    check(vault, 'config');
    check(existsSync(dir), 'session');
    privateDir(dir);
    const cli = findCli();
    const info = await run(cli,['info','--output','json'],{env:scoped,error:'session'});
    verifyAgent(JSON.parse(info),editor);
    // Do not filter away unexpected item grants.
    const data = await run(cli,['share','list','--output','json'],{env:scoped,error:'scope'});
    return verifyVault(JSON.parse(data).shares,vault,editor);
  }
  async function login(mode: 'login'|'resume'|'remember') {
    check(vault, 'config');
    let raw: string;
    let remember = mode === 'remember';
    if (mode === 'resume') raw = await ui.lookup();
    else {
      const answer = await ask({kind: editor ? 'editor' : 'viewer', vault});
      check(answer.length === (editor ? 2 : 1), 'format');
      raw = answer[0];
      if (editor) {
        check(['Session only','Remember'].includes(answer[1]), 'format');
        remember = answer[1] === 'Remember';
      }
    }
    const token = raw.trim().replace(/^PROTON_PASS_PERSONAL_ACCESS_TOKEN=/,'');
    check(/^pst_[^:\s\0]+::[^:\s\0]+$/.test(token), 'format');
    await logout();
    mkdirSync(dir,{mode:0o700});
    try {
      await run(findCli(),['login'],{env:{...scoped,PROTON_PASS_PERSONAL_ACCESS_TOKEN:token},timeout:55000,error:'login'});
      const id = await authorize();
      if (remember) await ui.store(token);
      return id;
    } catch (error) { await logout(); throw error; }
  }
  async function ensure() {
    try { return await authorize(); }
    catch (error) { if (!(error instanceof Refused && error.code === 'session')) throw error; }
    try { return await login('resume'); }
    catch (error) { if (!(error instanceof Refused && error.code === 'missing')) throw error; }
    // Viewer opt-in is handled by the existing Pi chooser. Never solicit a Viewer token for a write.
    check(editor, 'missing');
    return login('login');
  }
  return {env:scoped,authorize,login,ensure,logout};
}
