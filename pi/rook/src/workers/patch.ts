import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { join, dirname } from 'node:path';
import { mkdirSync, readFileSync, realpathSync, writeFileSync, unlinkSync, existsSync } from 'node:fs';
import { snapshot } from '../policy/access.ts';

const digest = (content: string) => createHash('sha256').update(content).digest('hex');
function git(cwd: string, args: string[], input?: string) {
  return execFileSync(
    'git',
    [
      '--literal-pathspecs',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.fsmonitor=false',
      '-C',
      cwd,
      ...args,
    ],
    {
      encoding: 'utf8',
      input,
      timeout: 15000,
      maxBuffer: 2 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: {
        PATH: process.env.PATH,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_TERMINAL_PROMPT: '0',
      },
    },
  );
}
// Local Git attributes can invoke configured external programs even without a shell tool.
function checkConfig(root: string) {
  const keys = git(root, ['config', '--includes', '--name-only', '--list']).split('\n');
  if (
    keys.some((key) =>
      /^(filter\.|diff\..*\.(command|textconv)$|diff\.external$|core\.sshcommand$|remote\..*\.promisor$|extensions\.partialclone$)/i.test(
        key,
      ),
    )
  )
    throw Error('External Git helpers not permitted for proposals');
}
type Manifest = { id: string; file: string; base: string; before: string; hash: string; run: string };
export function pin(root: string, file: string) {
  if (realpathSync(root) !== realpathSync(git(root, ['rev-parse', '--show-toplevel']).trim()))
    throw Error('Use the Git repository root');
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9_./-]*$/.test(file)) throw Error('Invalid source path');
  checkConfig(root);
  const before = snapshot(root, [file]).get(file)!;
  const base = git(root, ['rev-parse', 'HEAD']).trim();
  if (
    before.includes('\0') ||
    before.length > 12000 ||
    git(root, ['show', base + ':' + file]) !== before ||
    git(root, ['status', '--porcelain', '--', file])
  )
    throw Error('Use a clean tracked text file up to 12k characters');
  return { file, base, before: digest(before) };
}
export class Patches {
  root: string;
  dir: string;
  run: string;
  constructor(root: string, profile: string, run: string) {
    this.root = root;
    this.dir = join(profile, 'patches');
    this.run = run;
    mkdirSync(this.dir, { mode: 0o700, recursive: true });
  }
  private claim(file: string) {
    return join(this.dir, digest(file) + '.claim');
  }
  stage(pinned: ReturnType<typeof pin>, content: string, checkOwner?: () => void) {
    const { file, base, before } = pinned;
    if (typeof content !== 'string' || content.includes('\0') || !content.trim() || content.length > 65536)
      throw Error('Invalid replacement');
    const current = pin(this.root, file);
    if (base !== current.base || before !== current.before) throw Error('Source changed while worker ran');
    const id = randomUUID(),
      tree = join(this.dir, id);
    checkOwner?.();
    writeFileSync(this.claim(file), id, { flag: 'wx', mode: 0o600 });
    let created = false;
    try {
      git(this.root, ['worktree', 'add', '--no-checkout', '--detach', tree, base]);
      created = true;
      git(tree, ['read-tree', base]);
      // This detached checkout intentionally materializes just the claimed source.
      const other = git(tree, ['ls-files', '-z'])
        .split('\0')
        .filter((name) => name && name !== file);
      if (other.length)
        git(tree, ['update-index', '--skip-worktree', '-z', '--stdin'], other.join('\0') + '\0');
      const dest = join(tree, file);
      mkdirSync(dirname(dest), { recursive: true });
      const mode = git(this.root, ['ls-tree', base, '--', file]).startsWith('100755') ? 0o755 : 0o644;
      writeFileSync(dest, content, { flag: 'wx', mode });
      const patch = git(tree, ['diff', '--no-ext-diff', '--no-textconv', '--', file]);
      if (!patch) throw Error('No changes proposed');
      git(this.root, ['apply', '--check', '-'], patch);
      const manifest: Manifest = { id, file, base, before, hash: digest(patch), run: this.run };
      checkOwner?.();
      writeFileSync(tree + '.json', JSON.stringify(manifest), { flag: 'wx', mode: 0o600 });
      return manifest;
    } catch (error) {
      if (created) git(this.root, ['worktree', 'remove', '--force', tree]);
      unlinkSync(this.claim(file));
      throw error;
    }
  }
  inspect(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid patch ID');
    const tree = join(this.dir, id);
    const m: Manifest = JSON.parse(readFileSync(tree + '.json', 'utf8'));
    if (m.id !== id || m.run !== this.run || readFileSync(this.claim(m.file), 'utf8') !== id)
      throw Error('Invalid claim');
    checkConfig(tree);
    const patch = git(tree, ['diff', '--no-ext-diff', '--no-textconv', '--', m.file]);
    if (digest(patch) !== m.hash) throw Error('Patch changed; approval invalid');
    return { m, tree, patch };
  }
  finish(id: string, approval: string, checkOwner?: () => void) {
    const { m, tree, patch } = this.inspect(id);
    const extra = git(tree, ['status', '--porcelain', '--untracked-files=all']);
    if (extra.trim() !== 'M ' + m.file) throw Error('Additional worktree edits; manual cleanup required');
    if (approval !== 'discard') {
      if (m.hash !== approval) throw Error('Exact reviewed patch digest required');
      const now = pin(this.root, m.file);
      if (now.before !== m.before || now.base !== m.base) throw Error('Base changed');
      git(this.root, ['apply', '--check', '-'], patch);
      // Persist intent before touching the main worktree. A crash requires manual inspection.
      checkOwner?.();
      writeFileSync(tree + '.intent', m.hash, { flag: 'wx', mode: 0o600 });
      checkOwner?.();
      git(this.root, ['apply', '-'], patch);
    }
    if (existsSync(tree + '.intent') && approval === 'discard')
      throw Error('Inspect uncertain integration first');
    // Never force removal of a worktree after review.
    checkOwner?.();
    git(tree, ['restore', '--worktree', '--', m.file]);
    git(this.root, ['worktree', 'remove', tree]);
    unlinkSync(this.claim(m.file));
  }
}
