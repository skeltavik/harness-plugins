import type { ExtensionContext } from '@earendil-works/pi-coding-agent';
import { decodePrintableKey, isKeyRelease, matchesKey, truncateToWidth, visibleWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui';
import { itemTypeText } from './item-types.ts';
import type { Dialog } from './dialogs.ts';

const forms = {
  viewer: ['Viewer token', 'Token'],
  editor: ['Editor token', 'Token'],
  save_login: ['New login', 'Title', 'Username', 'Website', 'Password'],
  save_secret: ['New secret', 'Title', 'API key'],
  save_note: ['Secure note', 'Title', 'Note'],
} as const;

// Never interpret control sequences, bidi overrides or invisible formatting from a preview.
function safe(text: string) {
  return text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, c => '\\u{' + c.codePointAt(0)!.toString(16) + '}');
}

export async function prompt(ctx: ExtensionContext, dialog: Dialog, signal: AbortSignal): Promise<Buffer | undefined> {
  if (signal.aborted || ctx.mode !== 'tui' || !ctx.hasUI) return;
  if (dialog.kind === 'api_item_type') {
    const labels = itemTypeText().review;
    const lines = [labels.typeQuestion, [labels.typeVault,dialog.vault].join(': '),
      [labels.typeTitle,dialog.title].join(': '), [labels.typeProfile,dialog.profile].join(': '), labels.typeNotice];
    return prompt(ctx,{kind:'approve',message:lines.join('\n')},signal);
  }
  if (dialog.kind === 'api_profile') {
    const choice = await ctx.ui.select(itemTypeText().review.typePicker,dialog.options,{signal,timeout:90000});
    if (!choice || signal.aborted || !dialog.options.includes(choice)) return;
    return Buffer.from(choice);
  }
  const approve = dialog.kind === 'approve';
  const token = dialog.kind === 'viewer' || dialog.kind === 'editor';
  const [title, ...labels] = approve ? ['Review request'] : forms[dialog.kind];
  const info = approve ? dialog.message.split('\n').map(safe) : [
    'Vault: ' + safe(dialog.vault),
    ...(token ? ['Agent: pi-proton-pass' + (dialog.kind === 'editor' ? '-create' : '')] :
      ['Other vault members can read this item.']),
  ];
  // The final field is always sensitive, including note text. No editor, history,
  // completion, kill ring or secret-valued UI result.
  const fields = labels.map((label, i) => ({
    label, bytes:Buffer.alloc(i === labels.length - 1 ? 65536 : 4096),
    used:0, count:0, invalid:false, masked:i === labels.length - 1,
  }));
  let index = 0, remember = false, confirm = false;
  const wipe = () => { for (const f of fields) f.bytes.fill(0); };
  try {
    const ok = await ctx.ui.custom<boolean>((tui, theme, _keys, done) => {
      let visible = false, closed = false;
      function finish(accept: boolean) {
        if (closed) return;
        closed = true;
        signal.removeEventListener('abort', cancel);
        if (!accept) wipe();
        done(accept);
      }
      function cancel() { finish(false); }
      signal.addEventListener('abort', cancel, {once:true});
      if (signal.aborted) cancel();
      return {
        invalidate() { visible = false; },
        dispose: cancel,
        render(width) {
          visible = false;
          const resize = [truncateToWidth('Resize to review / Esc to cancel',width)];
          if (width < 46 || closed) return resize;
          const inner = width - 6;
          const edge = (s:string) => theme.fg('borderAccent',s);
          const accent = (s:string) => theme.fg('accent',theme.bold(s));
          const muted = (s:string) => theme.fg('muted',s);
          const row = (s = '', focus = false) => {
            const padded = '  ' + s + ' '.repeat(Math.max(0,inner-visibleWidth(s))) + '  ';
            return edge('│') + (focus ? theme.bg('selectedBg',padded) : padded) + edge('│');
          };
          const heading = accent('Proton Pass');
          const action = approve ? theme.fg('warning',theme.bold(title)) : muted(title);
          const lines = [edge('╭─ ') + heading + edge(' ' + '─'.repeat(width - visibleWidth(heading + action) - 8) + ' ') + action + edge(' ─╮'),row()];
          for (const [i,line] of info.entries()) {
            const field = /^(SSH account|Socket|Login host|Vault|Agent|Title|Username|Website|Policy): (.*)$/.exec(line);
            if (!field) {
              for (const part of wrapTextWithAnsi(line,inner)) lines.push(row(approve && i === 0 ? accent(part) : muted(part)));
              continue;
            }
            const label = muted(field[1].padEnd(15));
            for (const [n,part] of wrapTextWithAnsi(field[2],inner-15).entries()) {
              lines.push(row((n ? ' '.repeat(15) : label) + theme.fg('text',part)));
            }
          }
          lines.push(row());
          const hint = (k:string, s:string) => accent(k) + muted(' ' + s);
          if (approve) {
            const button = (label:string, focus:boolean) => focus ? theme.bg('selectedBg',accent('› '+label+' ')) : muted('  '+label+' ');
            lines.push(row(button('Cancel',!confirm) + '   ' + button('Authorize',confirm)),row(),
              row(hint('← →','select') + '  ' + hint('Enter','confirm') + '  ' + hint('Esc','cancel')));
          } else {
            fields.forEach((f,i) => {
              const focus = i === index;
              const optional = f.label === 'Username' || f.label === 'Website';
              const space = inner - 13;
              const value = f.invalid ? theme.fg('error','Invalid · Ctrl+U to clear') :
                !f.used && optional ? muted('optional') :
                f.masked ? '•'.repeat(Math.min(space,f.count)) : truncateToWidth(safe(f.bytes.toString('utf8',0,f.used)),space);
              lines.push(row((focus ? accent : muted)(f.label.padEnd(12)) + value + (focus ? accent('▏') : ''),focus));
            });
            lines.push(row());
            if (dialog.kind === 'editor') lines.push(row(hint('Ctrl+R',remember ? '[x] Remember in keyring' : '[ ] Remember in keyring')));
            if (dialog.kind === 'save_note') lines.push(row(hint('Ctrl+J','line break') + muted(' · masked text')));
            if (fields.length > 1) lines.push(row(hint('Tab / Shift+Tab','change field')));
            const submit = index < fields.length-1 ? 'next' : token ? 'sign in' : 'save';
            lines.push(row(hint('Enter',submit)+'  '+hint('Esc','cancel')+'  '+hint('Ctrl+U','clear')));
          }
          lines.push(edge('╰' + '─'.repeat(width-2) + '╯'));
          visible = lines.length <= tui.terminal.rows && lines.every(l => visibleWidth(l) <= width);
          return visible ? lines : resize;
        },
        handleInput(data) {
          if (closed || isKeyRelease(data)) return;
          const key = (k:Parameters<typeof matchesKey>[1]) => matchesKey(data,k);
          if (key('escape') || key('ctrl+c')) return cancel();
          if (!visible) return;
          const f = fields[index];
          if (approve) {
            if (key('enter')) return finish(confirm);
            if (key('right')) confirm = true;
            else if (key('left')) confirm = false;
            else if (key('tab') || key('shift+tab')) confirm = !confirm;
            else return;
          } else if (key('ctrl+r') && dialog.kind === 'editor') remember = !remember;
          else if (key('tab') || key('shift+tab')) {
            index = (index + (key('tab') ? 1 : -1) + fields.length) % fields.length;
          } else if (key('enter') && !(f.label === 'Note' && key('ctrl+j'))) {
            if (index < fields.length-1) index++;
            else {
              const invalid = fields.findIndex((v,i) => v.invalid || (!v.used && (i === 0 || v.masked)));
              if (invalid < 0) return finish(true);
              index = invalid;
            }
          } else if (key('ctrl+u')) {
            f.bytes.fill(0); f.used = f.count = 0; f.invalid = false;
          } else if (key('backspace')) {
            if (f.used) {
              const end = f.used;
              do { f.used--; } while (f.used && (f.bytes[f.used] & 0xc0) === 0x80);
              f.bytes.fill(0,f.used,end); f.count--;
            }
          } else {
            const paste = data.startsWith('\x1b[200~') && data.endsWith('\x1b[201~');
            const note = f.label === 'Note';
            let text = paste ? data.slice(6,-6) : note && key('ctrl+j') ? '\n' : decodePrintableKey(data) ?? data;
            if (!paste && text.startsWith('\x1b')) return;
            if (note) text = text.replace(/\r\n?/g,'\n');
            const size = Buffer.byteLength(text);
            if (/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(note ? text.replaceAll('\n','') : text) ||
                f.used + size > f.bytes.length || fields.reduce((n,v) => n + v.used,0) + size > 65520) f.invalid = true;
            else if (!f.invalid) {
              f.used += f.bytes.write(text,f.used);
              f.count += Array.from(text).length;
            }
          }
          if (approve || key('ctrl+r')) visible = false;
          tui.requestRender();
        },
      };
    }, {overlay:true, overlayOptions:{width:84}, blocked:{kind:approve?'permission':'auth',message:'Proton Pass · '+title}});
    if (!ok || signal.aborted) return;
    if (approve) return Buffer.alloc(0);
    const parts = fields.map(f => f.bytes.subarray(0,f.used));
    if (dialog.kind === 'editor') parts.push(Buffer.from(remember ? 'Remember' : 'Session only'));
    return Buffer.concat(parts.flatMap((part,i) => i ? [Buffer.from([31]),part] : [part]));
  } finally { wipe(); }
}
