import * as fs from 'fs';
import * as path from 'path';

import { commitAll, git, initRepo, runCli, tmpDir, write } from './git-fixture';

/**
 * A change can commit HEAD, objects, refs and a config into a directory, and
 * git run in that directory would take it for the repository. No mode uses
 * one, and git never reads its config.
 */

const TOKEN = ['gh', 'p_', 'Kq7mZr2xVb9nTd4wHs6y', 'Lc3pJf8gRu5eNa1v'].join('');
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

interface Planted {
  root: string;
  sub: string;
  base: string;
  marker: string;
}

/** `sub/` holds a leak and, when planted, a repository whose HEAD is clean. */
function fixture(plant: boolean, layout: 'whole' | 'commondir' = 'whole'): Planted {
  const work = tmpDir('vg-committed-repo-');
  dirs.push(work);
  const root = path.join(work, 'real');
  const marker = path.join(work, 'MARKER');
  fs.mkdirSync(root);
  initRepo(root);
  write(root, 'sub/a.txt', 'ok\n');
  commitAll(root, 'base');
  const base = git(root, ['rev-parse', 'HEAD']).trim();
  git(root, ['checkout', '-q', '-b', 'feature']);
  write(root, 'sub/leak.txt', `token = "${TOKEN}"\n`);
  commitAll(root, 'leak');
  const sub = path.join(root, 'sub');
  if (plant) {
    const bare = path.join(work, 'bare');
    git(work, ['clone', '-q', '--bare', root, bare]);
    const blob = git(root, ['rev-parse', `${base}:sub/a.txt`]).trim();
    const tree = git(bare, ['rev-parse', `${base}:sub`]).trim();
    expect(blob).toMatch(/^[0-9a-f]{40}$/);
    const clean = git(bare, ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit-tree', '-m', 'clean', '-p', base, tree]).trim();
    git(bare, ['update-ref', 'refs/heads/clean', clean]);
    git(bare, ['symbolic-ref', 'HEAD', 'refs/heads/clean']);
    git(bare, ['config', 'core.bare', 'false']);
    git(bare, ['config', 'core.worktree', '.']);
    git(bare, ['config', 'core.fsmonitor', `touch ${marker}; false`]);
    // `commondir`: HEAD stays in sub/, the rest is one directory further down.
    const rest = layout === 'whole' ? sub : path.join(sub, 'common');
    for (const name of ['HEAD', 'config', 'objects', 'refs', 'packed-refs']) {
      const from = path.join(bare, name);
      if (fs.existsSync(from)) fs.cpSync(from, path.join(rest, name), { recursive: true });
    }
    write(rest, 'refs/keep', '');
    if (layout === 'commondir') {
      fs.cpSync(path.join(bare, 'HEAD'), path.join(sub, 'HEAD'));
      write(sub, 'commondir', 'common\n');
      expect(git(sub, ['rev-parse', '--git-dir']).trim()).not.toBe(git(root, ['rev-parse', '--absolute-git-dir']).trim());
    }
    git(root, ['add', '-A', '-f']);
    git(root, ['commit', '-qm', 'more']);
  }
  return { root, sub, base, marker };
}

const modes = (base: string): Array<[string, string[]]> => [
  ['scan', ['scan', '.']],
  ['scan --trust-base', ['scan', '.', '--trust-base', base]],
  ['scan --staged', ['scan', '--staged']],
  ['scan of a named file', ['scan', 'leak.txt']],
  ['check', ['check', 'leak.txt']],
  ['baseline', ['baseline']],
];

describe('a repository made of committed files', () => {
  it.each(['whole', 'commondir'] as const)('is never used (%s): every mode stops, says which directory, and runs nothing from it', layout => {
    const p = fixture(true, layout);
    for (const [mode, args] of modes(p.base)) {
      const r = runCli(args, p.sub);
      expect({ mode, code: r.code }).toEqual({ mode, code: 2 });
      expect(r.stdout + r.stderr).toContain('holds HEAD and refs (or commondir)');
      expect(r.stdout + r.stderr).not.toContain('SUCCESS');
      expect({ mode, ran: fs.existsSync(p.marker) }).toEqual({ mode, ran: false });
    }
  }, 240_000);

  it('is not used from a directory below it, nor when the scan names it from the root', () => {
    const p = fixture(true);
    write(p.root, 'sub/deep/b.txt', 'ok\n');
    expect(runCli(['scan', '.', '--trust-base', p.base], path.join(p.sub, 'deep')).code).toBe(2);
    // From the root git finds the real .git first, and the leak is reported.
    const r = runCli(['scan', '.', '--trust-base', p.base], p.root);
    expect(r.stdout).toContain('github-token');
    expect(r.code).toBe(1);
    expect(fs.existsSync(p.marker)).toBe(false);
  }, 120_000);

  it('an ordinary subdirectory and a linked worktree scan as before', () => {
    const p = fixture(false);
    const plain = runCli(['scan', '.', '--trust-base', p.base], p.sub);
    expect(plain.stdout).toContain('github-token');
    expect(plain.code).toBe(1);
    const linked = path.join(path.dirname(p.root), 'linked');
    git(p.root, ['worktree', 'add', '-q', '--detach', linked]);
    const r = runCli(['scan', '.', '--trust-base', p.base], path.join(linked, 'sub'));
    expect(r.stdout).toContain('github-token');
    expect(r.code).toBe(1);
  }, 120_000);
});
