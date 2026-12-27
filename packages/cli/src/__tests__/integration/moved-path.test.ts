import * as fs from 'fs';
import * as path from 'path';

import { commitAll, git, initRepo, runCli, tmpDir, write } from './git-fixture';

/**
 * In pull-request mode the rules are looked for from the run's directory
 * upward, so the change may not decide which directory that is.
 */

const TOKEN = ['gh', 'p_', 'Kq7mZr2xVb9nTd4wHs6y', 'Lc3pJf8gRu5eNa1v'].join('');
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function repo(): { work: string; root: string; base: string } {
  const work = fs.realpathSync(tmpDir('vg-moved-path-'));
  dirs.push(work);
  const root = path.join(work, 'real');
  fs.mkdirSync(root);
  initRepo(root);
  write(root, 'app/a.txt', 'ok\n');
  write(root, 'lenient/a.txt', 'ok\n');
  write(root, 'lenient/.vault-guard.json', JSON.stringify({ ignore: { paths: ['**/leak.txt'] } }));
  commitAll(root, 'base');
  return { work, root, base: git(root, ['rev-parse', 'HEAD']).trim() };
}

/** Runs the CLI in `cwd`, saying it was reached as `pwd`, the way a shell does. */
function runFrom(cwd: string, pwd: string, args: string[]): { code: number | null; out: string } {
  const r = runCli(args, cwd, { ...process.env, PWD: pwd });
  return { code: r.code, out: `${r.stdout}${r.stderr}` };
}

describe('the directory of a pull-request run', () => {
  it('may not be reached through a symlink in the checkout', () => {
    const { work, root, base } = repo();
    git(root, ['mv', 'app', 'app2']);
    fs.symlinkSync('lenient', path.join(root, 'app'));
    write(root, 'lenient/leak.txt', `token = "${TOKEN}"\n`);
    commitAll(root, 'move');
    const args = ['scan', '.', '--trust-base', base];
    const r = runFrom(path.join(root, 'app'), path.join(root, 'app'), args);
    expect(r.out).toContain('"app", a symlink in the checkout');
    expect(r.code).toBe(2);
    // A link outside that leads through the one inside is the same thing.
    fs.symlinkSync(path.join(root, 'app'), path.join(work, 'outer'));
    const s = runFrom(path.join(work, 'outer'), path.join(work, 'outer'), args);
    expect(s.out).toContain('"app", a symlink in the checkout');
    expect(s.code).toBe(2);
    // Without a trust base the rules are the working tree's own.
    expect(runFrom(path.join(root, 'app'), path.join(root, 'app'), ['scan', '.']).code).toBe(0);
  }, 120_000);

  it('may be reached through a symlink outside any repository, or with no PWD to go by', () => {
    const { work, root, base } = repo();
    write(root, 'app/leak.txt', `token = "${TOKEN}"\n`);
    commitAll(root, 'leak');
    fs.symlinkSync(root, path.join(work, 'home'));
    const args = ['scan', '.', '--trust-base', base];
    const viaLink = path.join(work, 'home', 'app');
    for (const pwd of [viaLink, '', '/nowhere/at/all', path.join(root, 'lenient')]) {
      const r = runFrom(viaLink, pwd, args);
      expect(r.out).toContain('github-token');
      expect(r.code).toBe(1);
    }
  }, 120_000);

  it('may not name a target that goes through a symlink in the checkout', () => {
    const { root, base } = repo();
    git(root, ['mv', 'app', 'app2']);
    fs.symlinkSync('lenient', path.join(root, 'app'));
    write(root, 'lenient/other.txt', `token = "${TOKEN}"\n`);
    fs.symlinkSync('a.txt', path.join(root, 'app2', 'file-link'));
    fs.symlinkSync('lenient', path.join(root, 'new-link'));
    commitAll(root, 'move');
    for (const target of ['app', 'app/other.txt', './app/']) {
      const r = runFrom(root, root, ['scan', target, '--trust-base', base]);
      expect(r.out).toContain('goes through "app", a symlink in the checkout');
      expect(r.code).toBe(2);
    }
    // A name that was no directory at the base is judged as it is.
    // One at a time: scan reads one path.
    for (const target of ['app2/file-link', 'app2', 'new-link']) {
      const other = runFrom(root, root, ['scan', target, '--trust-base', base]);
      expect(other.out).not.toContain('goes through');
      expect(other.code).toBe(0);
    }
    expect(runFrom(root, root, ['scan', '.', '--trust-base', base]).code).toBe(1);
  }, 120_000);

  it('may not name a directory that became a link to a file, or a dead link', () => {
    for (const to of ['lenient/a.txt', 'nowhere']) {
      const { root, base } = repo();
      git(root, ['mv', 'app', 'app2']);
      fs.symlinkSync(to, path.join(root, 'app'));
      write(root, 'app2/leak.txt', `token = "${TOKEN}"\n`);
      commitAll(root, 'move');
      const r = runFrom(root, root, ['scan', 'app', '--trust-base', base]);
      expect(r.out).toContain('goes through "app", a symlink in the checkout');
      expect(r.code).toBe(2);
    }
  }, 120_000);

  it('may not name a directory that became a plain file', () => {
    const { root, base } = repo();
    git(root, ['mv', 'app', 'app2']);
    write(root, 'app', 'a file now\n');
    write(root, 'app2/leak.txt', `token = "${TOKEN}"\n`);
    commitAll(root, 'move');
    const r = runFrom(root, root, ['scan', 'app', '--trust-base', base]);
    expect(r.out).toContain('was a directory at the trust base and is a file now');
    expect(r.code).toBe(2);
    // A file that was a file at the base is scanned as before.
    expect(runFrom(root, root, ['scan', 'lenient/a.txt', '--trust-base', base]).code).toBe(0);
    expect(runFrom(root, root, ['scan', '.', '--trust-base', base]).code).toBe(1);
  }, 120_000);

  it('may be a clone inside another checkout', () => {
    const { work, root, base } = repo();
    write(root, 'app/leak.txt', `token = "${TOKEN}"\n`);
    commitAll(root, 'leak');
    const outer = path.join(work, 'outer-clone');
    fs.mkdirSync(outer);
    initRepo(outer);
    write(outer, 'a.txt', 'ok\n');
    commitAll(outer, 'base');
    fs.cpSync(root, path.join(outer, 'pr'), { recursive: true });
    const r = runCli(['scan', '.', '--trust-base', base], path.join(outer, 'pr'));
    expect(`${r.stdout}${r.stderr}`).toContain('github-token');
    expect(r.code).toBe(1);
  }, 120_000);

  it('may not be a submodule', () => {
    const { work, root } = repo();
    const outer = path.join(work, 'outer-repo');
    fs.mkdirSync(outer);
    initRepo(outer);
    write(outer, 'a.txt', 'ok\n');
    commitAll(outer, 'base');
    git(outer, ['-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', root, 'app']);
    commitAll(outer, 'submodule');
    const app = path.join(outer, 'app');
    write(app, 'new.txt', 'ok\n');
    git(app, ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'add', '-A']);
    git(app, ['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'new']);
    const args = ['scan', '.', '--trust-base', git(app, ['rev-parse', 'HEAD~1']).trim()];
    const r = runCli(args, app);
    expect(`${r.stdout}${r.stderr}`).toContain('it is a submodule');
    expect(r.code).toBe(2);
    // Also when the outer index no longer lists it.
    git(outer, ['update-index', '--force-remove', 'app']);
    expect(runCli(args, app).code).toBe(2);
    expect(runCli(['scan', '.'], app).code).toBe(0);
  }, 120_000);
});
