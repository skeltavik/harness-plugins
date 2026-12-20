import type { ExtensionAPI, Skill } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';
import { hiddenTools } from './projection.ts';

export function loadout(pi: ExtensionAPI) {
  const skills = new Map<string, Skill>();
  pi.registerTool({
    name: 'load_skill',
    label: 'Load skill',
    description: 'Read the exact indexed skill before using it.',
    parameters: Type.Object({ name: Type.String() }),
    exposure: 'model-only',
    reachesTools: () => ['read'],
    prepareLoadout({ declared, callable, getExposure }) {
      if (!declared.some((t) => t.name === 'codemode')) return;
      return {
        hiddenDeclarations: callable
          .filter((t) => hiddenTools.has(t.name) && getExposure(t.name) === 'direct')
          .map((t) => t.name),
      };
    },
    async execute(_, args, signal, _update, ctx) {
      const skill = skills.get(args.name);
      if (!skill) throw Error('Unknown or disabled skill');
      const { result, isError } = await ctx.executeTool('read', { path: skill.filePath }, { signal });
      if (isError) throw Error('Skill read failed');
      return {
        content: [{ type: 'text', text: 'Resolve skill resources from ' + skill.baseDir }, ...result.content],
        details: { name: skill.name },
      };
    },
  });
  pi.on('before_agent_start', ({ systemPromptOptions: o }) => {
    skills.clear();
    if (!o.selectedTools.includes('load_skill')) return;
    const deferred = o.hiddenTools.filter((n) => hiddenTools.has(n));
    if (deferred.length && o.selectedTools.includes('codemode')) {
      o.sections.optional_tools = 'Via codemode only: ' + deferred.join(', ') + '. Check api() before use.';
      for (const name of deferred) o.promptGuidelines.push(...(o.toolGuidelines[name] ?? []));
    }
    if (o.sections.skills || !o.selectedTools.includes('read')) return;
    for (const s of o.skills) if (!s.disableModelInvocation) skills.set(s.name, s);
    if (skills.size)
      o.sections.skills = [
        'Before matching tasks, call load_skill by exact name. Use absolute paths.',
        ...Array.from(skills.values(), (s) => s.name + ': ' + s.description.replace(/\s+/g, ' ')),
      ].join('\n');
  });
}
