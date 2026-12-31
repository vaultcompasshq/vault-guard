import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

import { commitAll, git, gitStub, initRepo, runCli, stubCalls, tmpDir, write } from './git-fixture';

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

function expectRefused(r: { code: number; stdout: string; stderr: string }, says: string): void {
  expect(r.stderr).toContain(says);
  expect(r.stderr).toContain('Nothing was scanned.');
  expect(r.stdout).not.toContain('SUCCESS');
  expect(r.code).toBe(2);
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

  it('a tag is taken by its full name only, annotated or not', () => {
    const { dir, main, side } = make();
    git(dir, ['tag', '-a', '-m', 'release', 'v1.0.0', main]);
    git(dir, ['tag', 'side-tag', side]);
    expectBlocked(scan(dir, 'refs/tags/v1.0.0'));
    expectRefused(scan(dir, 'v1.0.0'), 'pass refs/tags/v1.0.0');
    expectRefused(scan(dir, 'side-tag'), 'pass refs/tags/side-tag');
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

  it('a shortened commit id is refused, whether or not a tag carries it', () => {
    const { dir, main, side } = make();
    const short = main.slice(0, 7);
    expectRefused(scan(dir, short), 'A shortened commit id is not accepted');
    git(dir, ['tag', short, side]);
    expectRefused(scan(dir, short), `the only match is the tag refs/tags/${short}`);
    expectBlocked(scan(dir, main));
  }, 120_000);

  it('a git describe name is refused, whether or not a tag carries it', () => {
    const { dir, main, side } = make();
    const described = `v1.0-3-g${main.slice(0, 7)}`;
    expectRefused(scan(dir, described), 'does not resolve to a commit');
    // Digits of no object: only the tag could answer.
    git(dir, ['tag', 'v1.0-3-g0000000', side]);
    expectRefused(scan(dir, 'v1.0-3-g0000000'), 'the only match is the tag');
  }, 120_000);

  it('a branch named only with hex digits is that branch', () => {
    const { dir, main } = make();
    git(dir, ['update-ref', 'refs/heads/2026', main]);
    expectBlocked(scan(dir, '2026'));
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

  it('origin/HEAD is taken only as a symbolic ref: a branch named HEAD is refused', () => {
    const { dir, side } = make();
    git(dir, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
    expectBlocked(scan(dir, 'origin/HEAD'));
    git(dir, ['symbolic-ref', '-d', 'refs/remotes/origin/HEAD']);
    git(dir, ['update-ref', 'refs/remotes/origin/HEAD', side]);
    expectRefused(scan(dir, 'origin/HEAD'), 'is not a symbolic ref');
    expectRefused(scan(dir, 'refs/remotes/origin/HEAD'), 'is not a symbolic ref');
  }, 120_000);

  it('names git looks for in more than one place are refused, whatever branch carries them', () => {
    const { dir, main, side } = make();
    git(dir, ['remote', 'add', 'origin', dir]);
    git(dir, ['update-ref', 'ORIG_HEAD', main]);
    for (const name of ['remotes/origin/main', 'heads/main', 'tags/x', 'origin', 'FETCH_HEAD', 'ORIG_HEAD']) {
      git(dir, ['update-ref', `refs/heads/${name}`, side]);
      expectRefused(scan(dir, name), 'refusing');
    }
    git(dir, ['tag', 'FETCH_HEAD', side]);
    fs.writeFileSync(`${dir}/.git/FETCH_HEAD`, '');
    expectRefused(scan(dir, 'FETCH_HEAD'), 'refusing');
    expectRefused(scan(dir, '@'), 'refusing');
  }, 240_000);

  it('a local branch written like a remote branch is refused when the remote one is missing', () => {
    const { dir, side } = make();
    git(dir, ['remote', 'add', 'origin', dir]);
    git(dir, ['update-ref', 'refs/heads/origin/release', side]);
    expectRefused(scan(dir, 'origin/release'), 'pass refs/heads/origin/release');
  }, 120_000);

  it('HEAD is where HEAD points, not a branch or tag of that name', () => {
    const { dir, side } = make();
    git(dir, ['update-ref', 'refs/heads/HEAD', side]);
    git(dir, ['update-ref', 'refs/tags/HEAD', side]);
    expectBlocked(scan(dir, 'HEAD~1'));
    expectRefused(scan(dir, 'HEAD'), 'the same commit as HEAD');
    git(dir, ['checkout', '-q', '--detach']);
    expectBlocked(scan(dir, 'HEAD~1'));
  }, 120_000);

  it('HEAD with no commit is refused even when a tag is named HEAD', () => {
    const { dir, side } = make();
    git(dir, ['update-ref', 'refs/tags/HEAD', side]);
    git(dir, ['symbolic-ref', 'HEAD', 'refs/heads/unborn']);
    expectRefused(scan(dir, 'refs/remotes/origin/main'), 'has no commit at HEAD');
  }, 120_000);

  it('an id of the other hash length is refused, not looked up as a name', () => {
    const { dir, side } = make();
    const other = 'a'.repeat(64);
    git(dir, ['update-ref', `refs/tags/${other}`, side]);
    expectRefused(scan(dir, other), 'has 64 digits');
  }, 120_000);

  it('parent steps are applied to the commit; every other form is refused', () => {
    const { dir, main } = make();
    write(dir, 'second.txt', 'two\n');
    commitAll(dir, 'second');
    expectBlocked(scan(dir, 'HEAD~2'));
    expectBlocked(scan(dir, 'HEAD~1^'));
    expectBlocked(scan(dir, `${main}^{commit}`));
    for (const form of ['main^{tree}', 'main^{/base}', 'main^@', 'main^!', 'main^-', 'main@{0}', '@{u}', 'main..feature', 'main x', '~1', '']) {
      const r = scan(dir, form);
      expect({ form, code: r.code }).toEqual({ form, code: 2 });
    }
  }, 300_000);

  it('a replace ref cannot change what the base commit says', () => {
    const { dir, main, side } = make();
    git(dir, ['config', 'core.useReplaceRefs', 'true']);
    git(dir, ['replace', main, side]);
    expectBlocked(scan(dir, main));
  }, 120_000);

  it('a revision with a colon is refused', () => {
    const { dir } = make();
    const r = scan(dir, 'main:README.md');
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('a revision with a colon');
  }, 120_000);

  it('a branch written like a remote one is refused with no remote configured too', () => {
    const { dir, side } = make();
    git(dir, ['update-ref', 'refs/heads/origin/release', side]);
    expectRefused(scan(dir, 'origin/release'), 'pass refs/heads/origin/release');
  }, 120_000);

  it('a full name that is only a prefix of other refs names nothing', () => {
    const { dir, side } = make();
    git(dir, ['update-ref', 'refs/heads/release/one', side]);
    expectRefused(scan(dir, 'refs/heads/release'), 'does not resolve to a commit');
    expectRefused(scan(dir, 'release'), 'does not resolve to a commit');
  }, 120_000);

  it('a branch that exists only on the remote: the message names the full ref', () => {
    const { dir } = make();
    git(dir, ['update-ref', '-d', 'refs/heads/main']);
    expectRefused(scan(dir, 'main'), 'The remote branch is refs/remotes/origin/main');
    expectRefused(scan(dir, '@'), 'Pass HEAD');
  }, 120_000);

  it('HEAD that spells its branch in another case works on a disk that ignores case', () => {
    const { dir } = make();
    if (!fs.existsSync(`${dir}/.git/refs/heads/FEATURE`)) return;
    git(dir, ['symbolic-ref', 'HEAD', 'refs/heads/FEATURE']);
    expectBlocked(scan(dir, 'refs/remotes/origin/main'));
  }, 120_000);

  it('a graft cannot change what a parent step means', () => {
    const { dir, side } = make();
    const head = git(dir, ['rev-parse', 'HEAD']).trim();
    fs.mkdirSync(`${dir}/.git/info`, { recursive: true });
    fs.writeFileSync(`${dir}/.git/info/grafts`, `${head} ${side}\n`);
    expectBlocked(scan(dir, 'HEAD~1'));
  }, 120_000);

  it('a replaced head file is judged by its committed content', () => {
    const { dir } = make();
    const blob = git(dir, ['rev-parse', 'HEAD:leak.txt']).trim();
    const clean = git(dir, ['rev-parse', 'HEAD:README.md']).trim();
    git(dir, ['config', 'core.useReplaceRefs', 'true']);
    git(dir, ['replace', blob, clean]);
    fs.writeFileSync(`${dir}/leak.txt`, 'fixture\n');
    expectBlocked(scan(dir, 'refs/remotes/origin/main'));
  }, 120_000);

  const itPosix = process.platform === 'win32' ? it.skip : it;
  const BASE = 'refs/remotes/origin/main';

  /** A scan whose git runs `script` (sh, the call's arguments in $*) before the real one. */
  const scanWithGit = (dir: string, script: string, base = BASE) => {
    const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf-8' }).trim();
    const bin = tmpDir('vg-base-git-');
    dirs.push(bin);
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nREAL='${real}'\n${script}\nexec "$REAL" "$@"\n`, { mode: 0o755 });
    return runCli(['scan', '.', '--trust-base', base], dir, {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
    });
  };

  itPosix('the ref moving after it was resolved does not change the base', () => {
    const { dir, side } = make();
    const r = scanWithGit(dir, `case "$*" in *ls-tree*) "$REAL" update-ref ${BASE} ${side};; esac`);
    expect(git(dir, ['rev-parse', BASE]).trim()).toBe(side);
    expectBlocked(r);
  }, 120_000);

  itPosix('a git call that fails is a refusal that says so, never an absent ref, file or tree', () => {
    const { dir } = make();
    const fail = (pattern: string): string => `case "$*" in ${pattern}) exit 128;; esac`;
    expectRefused(scanWithGit(dir, fail('*for-each-ref*')), 'git could not list the refs');
    expectRefused(scanWithGit(dir, fail('*symbolic-ref*')), 'git could not read HEAD');
    expectRefused(scanWithGit(dir, fail("*'^{tree}'*")), 'git could not read the tree');
    expectRefused(scanWithGit(dir, fail('*ls-tree*.vault-guard.json*')), 'could not read .vault-guard.json');
    expectRefused(scanWithGit(dir, fail('*" remote"'), 'main'), 'git could not list the remotes');
  }, 240_000);

  itPosix('every git call after the repository is found carries the pins', () => {
    const { dir } = make();
    const stub = tmpDir('vg-base-pins-');
    dirs.push(stub);
    const log = path.join(stub, 'git.log');
    const bin = gitStub(stub, log);
    expectBlocked(runCli(['scan', '.', '--trust-base', 'origin/main'], dir, {
      ...process.env,
      PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
    }));
    const calls = stubCalls(log);
    expect(calls.length).toBeGreaterThan(10);
    expect(calls.filter(c => !c.args.includes('safe.bareRepository=explicit')).map(c => c.args.join(' '))).toEqual([]);
    const unpinned = calls
      .filter(c => !(c.args.includes('core.useReplaceRefs=false') && c.args.includes('core.commitGraph=false')))
      .map(c => c.args.join(' '))
      .filter(c => !c.includes('--show-toplevel') && !c.includes('--git-dir'));
    expect(unpinned).toEqual([]);
  }, 120_000);
});
