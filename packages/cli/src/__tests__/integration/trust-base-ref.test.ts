import * as fs from 'fs';

import { commitAll, git, initRepo, runCli, tmpDir, write } from './git-fixture';

/**
 * The trust base is resolved once, to a commit id, and a name that could
 * mean more than one ref is refused (exit 2) with the candidates named.
 *
 * The fixture: `main` (also `refs/remotes/origin/main`) carries no config; a
 * `side` commit carries a config that ignores `leak.txt`; the head adds
 * `leak.txt`. Judged against main the scan blocks; judged against side it
 * would pass, so the exit code says which commit the base was.
 */

const TOKEN = ['gh', 'p_', 'Kq7mZr2xVb9nTd4wHs6y', 'Lc3pJf8gRu5eNa1v'].join('');

interface Fixture {
  dir: string;
  main: string;
  side: string;
}

function fixture(): Fixture {
  const dir = tmpDir('vg-base-ref-');
  initRepo(dir);
  write(dir, 'README.md', 'fixture\n');
  commitAll(dir, 'base');
  const main = git(dir, ['rev-parse', 'HEAD']).trim();
  git(dir, ['update-ref', 'refs/remotes/origin/main', main]);
  git(dir, ['checkout', '-q', '-b', 'side']);
  write(dir, '.vault-guard.json', JSON.stringify({ ignore: { paths: ['leak.txt'] } }));
  commitAll(dir, 'side');
  const side = git(dir, ['rev-parse', 'HEAD']).trim();
  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['checkout', '-q', '-b', 'feature']);
  write(dir, 'leak.txt', `token = "${TOKEN}"\n`);
  commitAll(dir, 'feature');
  return { dir, main, side };
}

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});
const make = (): Fixture => {
  const f = fixture();
  dirs.push(f.dir);
  return f;
};

const scan = (dir: string, base: string) => runCli(['scan', '.', '--trust-base', base], dir);

function expectBlocked(r: { code: number; stdout: string }): void {
  expect(r.stdout).toContain('github-token');
  expect(r.code).toBe(1);
}

function expectAmbiguous(r: { code: number; stdout: string; stderr: string }, candidates: string[]): void {
  expect(r.code).toBe(2);
  expect(r.stderr).toContain('Cannot establish the trust base');
  expect(r.stderr).toContain('the name is ambiguous');
  for (const c of candidates) expect(r.stderr).toContain(c);
  expect(r.stderr).toContain('Nothing was scanned.');
  expect(r.stdout).not.toContain('SUCCESS');
}

describe('--trust-base resolves one ref, once', () => {
  it('a short name that names one ref works as before', () => {
    const { dir } = make();
    expectBlocked(scan(dir, 'origin/main'));
    expectBlocked(scan(dir, 'main'));
  }, 120_000);

  it('a head file named like the base read does not stop the base config being read', () => {
    const { dir } = make();
    git(dir, ['checkout', '-q', '-b', 'configured', 'main']);
    write(dir, '.vault-guard.json', JSON.stringify({ ignore: { paths: ['other.txt'] } }));
    commitAll(dir, 'base with a config');
    const base = git(dir, ['rev-parse', 'HEAD']).trim();
    git(dir, ['checkout', '-q', '-b', 'feature2']);
    write(dir, 'leak.txt', `token = "${TOKEN}"\n`);
    write(dir, `${base}:./.vault-guard.json`, 'x\n');
    commitAll(dir, 'feature with a decoy');
    expectBlocked(scan(dir, base));
  }, 120_000);

  it('a base config git lists but cannot read stops the run', () => {
    const { dir } = make();
    git(dir, ['checkout', '-q', '-b', 'configured', 'main']);
    write(dir, '.vault-guard.json', JSON.stringify({ ignore: { paths: ['other.txt'] } }));
    commitAll(dir, 'base with a config');
    const base = git(dir, ['rev-parse', 'HEAD']).trim();
    const blob = git(dir, ['rev-parse', 'HEAD:.vault-guard.json']).trim();
    git(dir, ['checkout', '-q', '-b', 'feature3', 'main']);
    write(dir, 'leak.txt', `token = "${TOKEN}"\n`);
    commitAll(dir, 'feature');
    fs.rmSync(`${dir}/.git/objects/${blob.slice(0, 2)}/${blob.slice(2)}`, { force: true });
    const r = scan(dir, base);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('could not read .vault-guard.json');
  }, 120_000);

  it('a tag with the name of the remote-tracking branch: the short name is refused, both refs named', () => {
    const { dir, side } = make();
    git(dir, ['tag', 'origin/main', side]);
    expectAmbiguous(scan(dir, 'origin/main'), ['refs/remotes/origin/main', 'refs/tags/origin/main']);
  }, 120_000);

  it('a tag with the name of a local branch: the short name is refused', () => {
    const { dir, side } = make();
    git(dir, ['tag', 'main', side]);
    expectAmbiguous(scan(dir, 'main'), ['refs/heads/main', 'refs/tags/main']);
  }, 120_000);

  it('an annotated tag with the name of a branch is refused the same way', () => {
    const { dir, side } = make();
    git(dir, ['tag', '-a', '-m', 'annotated', 'origin/main', side]);
    expectAmbiguous(scan(dir, 'origin/main'), ['refs/remotes/origin/main', 'refs/tags/origin/main']);
  }, 120_000);

  it('the full ref name works whatever else carries the short name', () => {
    const { dir, side } = make();
    git(dir, ['tag', 'origin/main', side]);
    git(dir, ['tag', 'main', side]);
    expectBlocked(scan(dir, 'refs/remotes/origin/main'));
    expectBlocked(scan(dir, 'refs/heads/main'));
  }, 120_000);

  it('a full commit id works whatever else carries a name', () => {
    const { dir, main, side } = make();
    git(dir, ['tag', 'origin/main', side]);
    expectBlocked(scan(dir, main));
    // And it is the id that is used: the side commit, given by id, is the
    // base whose config ignores the file.
    const bySide = scan(dir, side);
    expect(bySide.code).toBe(0);
    expect(bySide.stdout).toContain('Excluded by config ignore: 1');
  }, 120_000);

  it('a local branch and a remote-tracking branch of one short name: refused', () => {
    const { dir, side } = make();
    // refs/heads/origin/main and refs/remotes/origin/main both answer to "origin/main".
    git(dir, ['update-ref', 'refs/heads/origin/main', side]);
    expectAmbiguous(scan(dir, 'origin/main'), ['refs/heads/origin/main', 'refs/remotes/origin/main']);
    expectBlocked(scan(dir, 'refs/remotes/origin/main'));
  }, 120_000);

  it('a tag given on purpose, annotated, with no branch of that name, still works', () => {
    const { dir, main, side } = make();
    git(dir, ['tag', '-a', '-m', 'release', 'v1.0.0', main]);
    expectBlocked(scan(dir, 'v1.0.0'));
    expectBlocked(scan(dir, 'refs/tags/v1.0.0'));
    git(dir, ['tag', '-a', '-m', 'side', 'side-tag', side]);
    expect(scan(dir, 'side-tag').code).toBe(0);
  }, 120_000);

  it('a full ref name that does not exist is could-not-run, never a search for something like it', () => {
    const { dir, side } = make();
    // refs/tags/refs/remotes/origin/missing would answer to the name under git's own lookup.
    git(dir, ['update-ref', 'refs/tags/refs/remotes/origin/missing', side]);
    const r = scan(dir, 'refs/remotes/origin/missing');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('does not resolve to a commit');
  }, 120_000);

  it('an operator after the name is judged on the name: main~0 with a tag named main is refused', () => {
    const { dir, side } = make();
    expectBlocked(scan(dir, 'main~0'));
    git(dir, ['tag', 'main', side]);
    expectAmbiguous(scan(dir, 'main~0'), ['refs/heads/main', 'refs/tags/main']);
  }, 120_000);

  it('a shortened commit id works, and is refused once a ref carries it as its name', () => {
    const { dir, main, side } = make();
    const short = main.slice(0, 7);
    expectBlocked(scan(dir, short));
    git(dir, ['tag', short, side]);
    expectAmbiguous(scan(dir, short), [`refs/tags/${short}`, 'a shortened commit id']);
    expectAmbiguous(scan(dir, `${short}~0`), [`refs/tags/${short}`]);
    expectBlocked(scan(dir, main));
  }, 120_000);

  it('a remote-tracking ref named like a shortened commit id is refused the same way', () => {
    const { dir, main, side } = make();
    const short = main.slice(0, 7);
    git(dir, ['update-ref', `refs/remotes/${short}`, side]);
    expectAmbiguous(scan(dir, short), [`refs/remotes/${short}`]);
  }, 120_000);

  it('a git describe name works, and is refused once a tag carries it', () => {
    const { dir, main, side } = make();
    const described = `v1.0-3-g${main.slice(0, 7)}`;
    const loose = `release-g${main.slice(0, 7)}`;
    expectBlocked(scan(dir, described));
    git(dir, ['tag', described, side]);
    git(dir, ['tag', loose, side]);
    expectAmbiguous(scan(dir, described), [`refs/tags/${described}`]);
    expectAmbiguous(scan(dir, loose), [`refs/tags/${loose}`]);
  }, 120_000);

  it('a branch whose name only ends like one still works', () => {
    const { dir, main } = make();
    git(dir, ['update-ref', 'refs/remotes/origin/fix-gfacade0', main]);
    expectBlocked(scan(dir, 'origin/fix-gfacade0'));
  }, 120_000);

  it('a tag standing in for a remote branch that was not fetched is refused; its full name works', () => {
    const { dir, side } = make();
    git(dir, ['remote', 'add', 'origin', dir]);
    git(dir, ['tag', 'origin/release', side]);
    const r = scan(dir, 'origin/release');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('the only match is the tag refs/tags/origin/release');
    expect(scan(dir, 'refs/tags/origin/release').code).toBe(0);
  }, 120_000);

  it('a symbolic ref and the ref it points at are one match, not two', () => {
    const { dir, side } = make();
    git(dir, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
    expectBlocked(scan(dir, 'origin'));
    expectBlocked(scan(dir, 'origin/HEAD'));
    git(dir, ['tag', 'origin', side]);
    expectAmbiguous(scan(dir, 'origin'), ['refs/tags/origin', 'refs/remotes/origin/HEAD']);
  }, 120_000);

  it('a ref directly under the git directory counts as a match', () => {
    const { dir, main, side } = make();
    git(dir, ['update-ref', 'ORIG_HEAD', main]);
    expectBlocked(scan(dir, 'ORIG_HEAD'));
    git(dir, ['tag', 'ORIG_HEAD', side]);
    expectAmbiguous(scan(dir, 'ORIG_HEAD'), ['ORIG_HEAD in the git directory', 'refs/tags/ORIG_HEAD']);
  }, 120_000);

  it('a revision with a colon is refused', () => {
    const { dir } = make();
    const r = scan(dir, 'main:README.md');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('a revision with a colon');
  }, 120_000);
});
