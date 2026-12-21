// Bridge only. No form values or CLI output may cross the Pi tool boundary.
import type { Run } from './desktop.ts';
import { check } from './policy.ts';
import type { SaveAction } from './workflow.ts';

const forms = {
  save_login: {name:'Login', fields:[['entry','Username or email (optional)'], ['entry','Website (optional, https://...)'], ['password','Password']]},
  save_secret: {name:'Secret', fields:[['password','API key or token']]},
  save_note: {name:'Secure note', fields:[['multiline-entry','Note (visible during entry)']]},
} as const satisfies Record<SaveAction, unknown>;

// Only fixed labels go into arguments or AppleScript. The answers come back over a pipe.
export async function itemForm(mac: boolean, run: Run, action: SaveAction) {
  const form = forms[action];
  const fields = [['entry','Title'], ...form.fields] as const;
  const title = `Proton Pass | ${form.name}`;
  const notice = 'New item in the configured vault. Other vault members can read it.';
  const opts = {timeout:180000, error:'cancelled'} as const;
  const separator = '\x1f';
  let raw: string;
  if (mac) {
    const script = ['set answers to {}', ...fields.map(([kind, label], i) => {
      const button = i === fields.length - 1 ? 'Save' : 'Next';
      const hidden = kind === 'password' ? ' with hidden answer' : '';
      return `set end of answers to text returned of (display dialog ("${notice}" & return & "${label}") with title "${title}" default answer ""${hidden} buttons {"Cancel", "${button}"} default button "${button}" cancel button "Cancel")`;
    }), 'set AppleScript\'s text item delimiters to ASCII character 31', 'return answers as text'].join('\n');
    raw = await run('/usr/bin/osascript', ['-e',script], opts);
  } else {
    raw = await run('/usr/bin/zenity', ['--forms',`--title=${title}`,`--text=${notice}`,'--ok-label=Save',
      `--separator=${separator}`, ...fields.map(([kind,label]) => `--add-${kind}=${label}`)], opts);
  }
  // Strip just the dialog's line terminator. Never trim a password or note.
  const values = raw.replace(/\n$/, '').split(separator);
  check(values.length === fields.length && !raw.includes('\0') && Buffer.byteLength(raw) <= 65536, 'itemInput');
  const [name, ...data] = values;
  check(name.trim() && !/[\r\n]/.test(name) && data.at(-1), 'itemInput');
  return {title:name.trim(), data};
}

export async function createItem(action: SaveAction, mac: boolean, run: Run, cli: string, env: NodeJS.ProcessEnv, share: string) {
  const kind = action === 'save_note' ? 'note' : 'login';
  const args = ['item','create',kind];
  let noteField: string | undefined;
  if (kind === 'note') {
    // Refuse unknown schemas rather than reporting success for an empty note.
    const template = JSON.parse(await run(cli, [...args,'--get-template'], {env, error:'itemTemplate'}));
    noteField = ['note','content'].find(key => Object.hasOwn(template, key));
    check(noteField && Object.hasOwn(template, 'title'), 'itemTemplate');
  }
  const {title, data} = await itemForm(mac, run, action);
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
