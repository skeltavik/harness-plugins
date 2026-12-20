import { getAgentDir, type ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { installGuardian } from '../../pi-guardian/src/index.ts';
import footer from '../../nerd-footer/src/index.ts';
import suggest from '../../next-prompt/src/index.ts';
import learn from '../../auto-learn/src/index.ts';
import search from '../../codex-web-search/src/index.ts';
import { observe } from './pi/adapter.ts';
import { activity } from './pi/diagnostics.ts';
import { attach } from './pi/runtime.ts';
import { loadout } from './context/loadout.ts';

// Capture configuration with the generation, so rollback never rereads a broken file.
export default function configure(
  profile = getAgentDir(),
  override?: Record<string, unknown>,
): import('./pi/supervisor.ts').Factory {
  const file = join(profile, 'rook.json');
  const config = override ?? (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {});
  if (
    !config ||
    Array.isArray(config) ||
    typeof config !== 'object' ||
    (config.version !== undefined && config.version !== 1) ||
    Object.entries(config).some(
      ([k, v]) =>
        k !== 'version' &&
        (![
          'memory',
          'footer',
          'suggestions',
          'search',
          'dynamicContext',
          'questions',
          'diagnostics',
        ].includes(k) ||
          typeof v !== 'boolean'),
    )
  )
    throw Error('Invalid rook.json: expected version 1 and boolean module switches');
  return (pi: ExtensionAPI) => {
    // Keep the repository's existing policy and UI implementations as internal modules.
    // They may contribute tool and UI behavior, but never start a second conversation loop.
    if (config.diagnostics === true) observe(pi, activity(profile));
    installGuardian(pi);
    if (config.footer !== false) footer(pi);
    if (config.memory !== false) {
      if (process.env.AUTOLEARN_HOME !== undefined || process.env.AUTOLEARN_SKILLS_DIR !== undefined)
        throw Error('Unset AUTOLEARN_HOME and AUTOLEARN_SKILLS_DIR or disable memory for profile isolation');
      learn(pi, profile);
    }
    const runtime = attach(pi, profile, undefined, { ...config, agentControl: true });
    if (config.suggestions !== false)
      suggest(
        pi,
        profile,
        () =>
          !runtime.blocked() &&
          !['running', 'blocked', 'recovering', 'compacting'].includes(runtime.state()?.phase ?? ''),
      );
    if (config.search === true) search(pi, true);
    if (config.dynamicContext !== false) loadout(pi);
    return {
      ...runtime,
      modules: {
        memory: true,
        footer: true,
        suggestions: true,
        search: false,
        dynamicContext: true,
        questions: true,
        diagnostics: false,
        ...config,
      },
      reconfigure: (key: string, enabled: boolean) => configure(profile, { ...config, [key]: enabled }),
    };
  };
}
