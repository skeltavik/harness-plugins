import { fixture } from '../fake-provider/index.mjs';
export async function traceRun(t, script, mode) {
  const extensions = [
    (pi) => {
      if (mode === 'throw')
        pi.on('before_provider_request', () => {
          throw Error('not a veto');
        });
      if (mode === 'abort')
        pi.on('before_provider_request', (_, ctx) => {
          ctx.abort();
        });
      if (mode === 'cancel') pi.on('session_before_compact', () => ({ cancel: true }));
      if (mode === 'recover')
        pi.on('session_before_compact', ({ preparation: p }) => ({
          compaction: {
            summary: 'bounded',
            firstKeptEntryId: p.firstKeptEntryId,
            tokensBefore: p.tokensBefore,
          },
        }));
    },
  ];
  const f = await fixture(t, script, { extensions });
  await f.session.prompt('fixture');
  return f;
}
