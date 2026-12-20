import { supervise } from '../../src/pi/supervisor.ts';
import { attach } from '../../src/pi/runtime.ts';

// Same supervisor, action schema, runtime and Durable controller. Keep policy
// deterministic here; the clean-install suite runs the complete Guardian module.
export function bridge(transport, setup = () => {}) {
  let api;
  return {
    extension: (pi, dir) =>
      supervise(pi, async () => (scoped) => {
        scoped.registerCommand('auto', { handler: async () => {} });
        scoped.on('tool_call', () => {});
        setup(scoped);
        api = attach(scoped, dir, () => transport.models, { agentControl: true });
        return api;
      }),
    state: () => api?.state(),
    blocked: () => api?.blocked(),
  };
}
export async function call(f, args, approved = true) {
  const runner = f.session.extensionRunner;
  const tool = runner.getAllRegisteredTools().find((t) => t.definition.name === 'rook').definition;
  const ctx = runner.createContext();
  const result = await tool.execute('fixture', args, undefined, undefined, {
    ...ctx,
    hasUI: true,
    ui: { ...ctx.ui, confirm: async () => approved },
  });
  return result.content[0].text;
}
