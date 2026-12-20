import { join } from 'node:path';
import { execute, type Job } from '../work/execution.ts';
import { readRegistry } from '../policy/access.ts';
import { Patches, pin } from './patch.ts';

export type Mode = 'solo' | 'review' | 'propose';
export async function workers(
  mode: Mode,
  job: Job,
  scope: {
    dir: string;
    project: string;
    run: string;
    files: Map<string, string>;
    limit: number;
    checkOwner: () => void;
  },
) {
  if (mode === 'solo') return execute(job);
  if (scope.limit < 1 || (mode === 'review' && scope.limit < 2)) throw Error('Worker budget too small');
  const paths = [...scope.files.keys()];
  if (mode === 'propose' && paths.length !== 1) throw Error('Choose exactly one source file');
  const pinned = mode === 'propose' ? pin(scope.project, paths[0]) : undefined;
  const cancel = new AbortController();
  const roles =
    mode === 'review'
      ? ['Check correctness and cite specific evidence.', 'Look for missing tests and edge cases.']
      : [
          'Return ONLY JSON {"content":"full replacement text"} for the selected file. Read the source first.',
        ];
  const jobs = roles.map(async (role, i) => {
    const id = job.requestId + ':worker:' + i;
    const signal = AbortSignal.any([cancel.signal, job.signal, AbortSignal.timeout(120000)]);
    try {
      const answer = await execute({
        ...job,
        signal,
        requestId: id,
        database: join(scope.dir, id.replaceAll(':', '-') + '.sqlite'),
        registry: readRegistry(scope.files),
        prompt: job.prompt + '\n' + role,
        onReceipt: (receipt) => job.onReceipt(receipt, id),
      });
      return { id, role, answer };
    } catch (error) {
      cancel.abort();
      throw error;
    }
  });
  const settled = await Promise.allSettled(jobs);
  const completed = settled.map((r) => {
    if (r.status === 'rejected') throw r.reason;
    return r.value;
  });
  job.signal.throwIfAborted();
  if (pinned) {
    scope.checkOwner();
    const patches = new Patches(scope.project, scope.dir, scope.run);
    const m = patches.stage(pinned, JSON.parse(completed[0].answer).content, scope.checkOwner);
    return 'Review with the diff action, patchId: ' + m.id;
  }
  return JSON.stringify(completed);
}
