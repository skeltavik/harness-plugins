// Bridge only. No form values or CLI output may cross the Pi tool boundary.
import type { Run } from './desktop.ts';
import { check } from './policy.ts';
import type { SaveAction } from './workflow.ts';
import type { Ask } from './dialogs.ts';

export async function itemForm(ask: Ask, vault: string, action: SaveAction) {
  const values = await ask({kind:action, vault});
  check(values.length === (action === 'save_login' ? 4 : 2) &&
    values.every(v => !/[\x00\x1f]/.test(v)) && Buffer.byteLength(values.join('\x1f')) <= 65536, 'itemInput');
  const [name, ...data] = values;
  check(name.trim() && !/[\r\n]/.test(name) && data.at(-1), 'itemInput');
  return {title:name.trim(), data};
}

export async function createItem(action: SaveAction, ask: Ask, vault: string, run: Run, cli: string, env: NodeJS.ProcessEnv, share: string) {
  const kind = action === 'save_note' ? 'note' : 'login';
  const args = ['item','create',kind];
  let noteField: string | undefined;
  if (kind === 'note') {
    // Refuse unknown schemas rather than reporting success for an empty note.
    const template = JSON.parse(await run(cli, [...args,'--get-template'], {env, error:'itemTemplate'}));
    noteField = ['note','content'].find(key => Object.hasOwn(template, key));
    check(noteField && Object.hasOwn(template, 'title'), 'itemTemplate');
  }
  const {title, data} = await itemForm(ask, vault, action);
  let item;
  if (noteField) {
    item = {title, [noteField]:data[0]};
  } else {
    const [username, website, password] = action === 'save_login' ? data : ['', '', data[0]];
    check(!/[\r\n]/.test(password), 'itemInput');
    const urls: string[] = [];
    if (website) {
      const url = URL.parse(website);
      check(url && ['https:','http:'].includes(url.protocol) && !url.username && !url.password, 'itemInput');
      urls.push(url.href);
    }
    item = {title, username:username || undefined, password, urls};
  }
  await run(cli, [...args,'--share-id',share,'--from-template','-'], {env, input:JSON.stringify(item), error:'itemWrite'});
}
