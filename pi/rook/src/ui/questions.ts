import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import { Type, type Static } from 'typebox';

const question = Type.Object({
  header: Type.Optional(Type.String({ maxLength: 16 })),
  question: Type.String({ minLength: 1, maxLength: 1000 }),
  options: Type.Array(
    Type.Object({
      label: Type.String({ minLength: 1, maxLength: 60 }),
      description: Type.String({ maxLength: 1000 }),
      preview: Type.Optional(Type.String({ maxLength: 4000 })),
    }),
    { minItems: 2, maxItems: 4 },
  ),
  multiSelect: Type.Optional(Type.Boolean()),
});
async function choose(q: Static<typeof question>, ctx: ExtensionContext, signal?: AbortSignal) {
  const selected = new Set<number>();
  const prompt = q.header ? q.header + ': ' + q.question : q.question;
  const labels = q.options.map((o) => o.label.trim());
  if (labels.includes('') || new Set(labels).size !== labels.length) throw Error('Use distinct labels');
  while (!signal?.aborted) {
    const choices = q.options.map(
      (o, i) =>
        (selected.has(i) ? '✓ ' : '') +
        (i + 1) +
        '. ' +
        o.label +
        ' — ' +
        o.description +
        (o.preview ? '\n' + o.preview : ''),
    );
    const value = await ctx.ui.select(
      prompt,
      [...choices, 'Enter custom answer', ...(selected.size ? ['Submit selections'] : [])],
      { signal },
    );
    if (!value || signal?.aborted) return;
    if (value === 'Enter custom answer') {
      const answer = (await ctx.ui.input(prompt, undefined, { signal }))?.trim();
      return answer && !signal?.aborted ? [...Array.from(selected, (i) => labels[i]), answer] : undefined;
    }
    if (selected.size && value === 'Submit selections') return Array.from(selected, (i) => labels[i]);
    const index = choices.indexOf(value);
    if (index === -1) return;
    if (!q.multiSelect) return [labels[index]];
    if (selected.has(index)) selected.delete(index);
    else selected.add(index);
  }
}

export function questions(pi: ExtensionAPI, wait: (reason: string) => void) {
  pi.registerTool({
    name: 'ask_user_question',
    label: 'Ask user',
    description:
      'Ask one to four decisions, each with two to four options. Never infer an answer on cancellation.',
    parameters: Type.Object({ questions: Type.Array(question, { minItems: 1, maxItems: 4 }) }),
    async execute(_, args, signal, _update, ctx) {
      const answers = [];
      for (const q of args.questions) {
        const response = ctx.hasUI ? await choose(q, ctx, signal) : undefined;
        if (!response) {
          ctx.abort();
          wait(q.question);
          throw Error('Waiting for operator input; no answer supplied');
        }
        answers.push({ question: q.question, response });
      }
      return { content: [{ type: 'text', text: JSON.stringify(answers) }], details: {} };
    },
  });
}
