import { execFileSync } from 'child_process';
import * as fs from 'fs';

import { commitAll, initRepo, runCli, tmpDir, write } from './git-fixture';

/**
 * A path that is not valid UTF-8 stops the scan (exit 2) in every mode that
 * lists paths from git: `--trust-base` (the HEAD tree), a plain scan (the
 * index) and `--staged` (the staged diff).
 *
 * The trees are built with git plumbing, never by writing the file: a tree
 * object holds any bytes as a name, whatever the filesystem under the
 * checkout accepts, so the same fixture runs on a filesystem that stores
 * names as bytes and on one that refuses a name that is not Unicode.
 */

const TOKEN = ['gh', 'p_', 'Kq7mZr2xVb9nTd4wHs6y', 'Lc3pJf8gRu5eNa1v'].join('');

const gitBytes = (cwd: string, args: string[], input?: Buffer | string): string =>
  execFileSync('git', args, { cwd, input, stdio: ['pipe', 'pipe', 'pipe'] })
    .toString('utf-8')
    .trim();

const NOT_UTF8 = Buffer.concat([Buffer.from('a'), Buffer.from([0xc0]), Buffer.from('.txt')]);
const TWIN = Buffer.from('a\uFFFD.txt', 'utf-8');

/**
 * A repository whose `main` holds a README, and a tree object that adds a
 * file under a name that is not UTF-8 (holding a token) beside a clean file
 * whose name is what that one decodes to.
 */
function fixture(): { dir: string; tree: string; base: string } {
  const dir = tmpDir('vg-path-bytes-');
  initRepo(dir);
  write(dir, 'README.md', 'fixture\n');
  commitAll(dir, 'base');
  const base = gitBytes(dir, ['rev-parse', 'HEAD']);
  const readme = gitBytes(dir, ['rev-parse', 'HEAD:README.md']);
  const secret = gitBytes(dir, ['hash-object', '-w', '--stdin'], `token = "${TOKEN}"\n`);
  const clean = gitBytes(dir, ['hash-object', '-w', '--stdin'], 'nothing here\n');
  const rec = (oid: string, name: Buffer): Buffer =>
    Buffer.concat([Buffer.from(`100644 blob ${oid}\t`), name, Buffer.from([0])]);
  const tree = gitBytes(
    dir,
    ['mktree', '-z'],
    Buffer.concat([rec(readme, Buffer.from('README.md')), rec(secret, NOT_UTF8), rec(clean, TWIN)]),
  );
  return { dir, tree, base };
}

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function expectRefused(r: { code: number; stdout: string; stderr: string }): void {
  expect(r.code).toBe(2);
  expect(r.stderr).toContain('is not valid UTF-8');
  // Named, escaped, in printable ASCII: the raw byte never reaches the output.
  expect(r.stderr).toContain('"a\\xc0.txt"');
  expect(r.stderr).toContain('Nothing was scanned.');
  expect(Buffer.from(r.stderr, 'utf-8').includes(0xc0)).toBe(false);
  expect(r.stdout).not.toContain('SUCCESS');
}

describe('a path that is not valid UTF-8', () => {
  it('in the HEAD tree stops scan --trust-base with exit 2', () => {
    const { dir, tree, base } = fixture();
    dirs.push(dir);
    const head = gitBytes(dir, ['commit-tree', tree, '-p', base, '-m', 'feature']);
    gitBytes(dir, ['update-ref', 'refs/heads/feature', head]);
    gitBytes(dir, ['symbolic-ref', 'HEAD', 'refs/heads/feature']);
    gitBytes(dir, ['read-tree', 'HEAD']);
    const r = runCli(['scan', '.', '--trust-base', 'refs/heads/main'], dir);
    expectRefused(r);
    expect(r.stderr).toContain('Cannot establish the trust base');
    expect(r.stderr).toContain('the HEAD tree');
  }, 120_000);

  it('in the index stops a plain scan with exit 2', () => {
    const { dir, tree, base } = fixture();
    dirs.push(dir);
    const head = gitBytes(dir, ['commit-tree', tree, '-p', base, '-m', 'feature']);
    gitBytes(dir, ['update-ref', 'refs/heads/feature', head]);
    gitBytes(dir, ['symbolic-ref', 'HEAD', 'refs/heads/feature']);
    gitBytes(dir, ['read-tree', 'HEAD']);
    expectRefused(runCli(['scan', '.'], dir));
  }, 120_000);

  it('staged stops scan --staged with exit 2', () => {
    const { dir, tree } = fixture();
    dirs.push(dir);
    // HEAD stays on the clean base; the index takes the tree, so both names
    // are staged additions.
    gitBytes(dir, ['read-tree', tree]);
    expectRefused(runCli(['scan', '--staged'], dir));
  }, 120_000);

  it('the same repository without that path scans normally: the token under a UTF-8 name is found', () => {
    const dir = tmpDir('vg-path-bytes-ok-');
    dirs.push(dir);
    initRepo(dir);
    write(dir, 'README.md', 'fixture\n');
    commitAll(dir, 'base');
    gitBytes(dir, ['checkout', '-q', '-b', 'feature']);
    write(dir, 'caf\u00e9.txt', `token = "${TOKEN}"\n`);
    commitAll(dir, 'feature');
    const r = runCli(['scan', '.', '--trust-base', 'refs/heads/main'], dir);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('github-token');
  }, 120_000);
});
