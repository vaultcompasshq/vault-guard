import * as fs from 'fs';
import * as path from 'path';

import { commitAll, git, initRepo, parse, runCli, tmpDir, write } from './git-fixture';

/**
 * A baseline entry of a value-bearing rule is bound to the whole line its
 * finding sits on (`line_digest`, vg-ld-v1), not only to the text the rule
 * matched. These cases run the built CLI in real repositories, once per rule
 * whose pattern can end before the value does.
 *
 * Every value is made up and assembled at run time.
 */

const b64 = (s: string): string => Buffer.from(s).toString('base64url');
const JWT_HEADER = b64('{"alg":"HS256","typ":"JWT"}');
const jwt = (sub: string, sig: string): string => [JWT_HEADER, b64(`{"sub":"${sub}","iat":1700000001}`), sig].join('.');
const JWT_A = jwt('fixture-a', ['Qm7xT2vLp9Rk4Wz8Nc3B', 'Hd8sK2mQ9xLw4Zt7Vb3Np6Y'].join(''));
const JWT_B = jwt('other-b', ['Zp4nK8vRt2mWq6xLc9bH', 's4jDf7gTu1eNa5vBz0iOy7k'].join(''));
const PW_HEAD = ['Zx9!kQw3', 'mTr8'].join('');
const GEN_HEAD = ['Qm7xT2vLp9', 'Rk4Wz8Nc3BHd'].join('');
const KEY_HEAD = ['Hd8sK2mQ9x', 'Lw4Zt7Vb3Np6'].join('');

interface RuleCase {
  rule: string;
  file: string;
  /** A line whose value goes on past where the rule's match ends. */
  first: string;
  /** The same line with only the part after the match changed. */
  changed: string;
  /** A line where the rule's match is the whole value. */
  whole: string;
}

const CASES: RuleCase[] = [
  {
    rule: 'bearer-token',
    file: 'src/auth.ts',
    first: `export const AUTH = "Bearer ${JWT_A}";`,
    changed: `export const AUTH = "Bearer ${JWT_B}";`,
    whole: `export const AUTH = "Bearer ${['Qm7xT2vLp9Rk4Wz8', 'Nc3BHd8sK2mQ9xLw'].join('')}";`,
  },
  {
    rule: 'password-in-code',
    file: 'src/db.ts',
    first: `export const password = "${PW_HEAD}.first1";`,
    changed: `export const password = "${PW_HEAD}.second2";`,
    whole: `export const password = "${PW_HEAD}";`,
  },
  {
    rule: 'secret-generic',
    file: 'src/gen.ts',
    first: `export const secret = "${GEN_HEAD}/firstTail";`,
    changed: `export const secret = "${GEN_HEAD}/otherTail";`,
    whole: `export const secret = "${GEN_HEAD}";`,
  },
  {
    rule: 'api-key-generic',
    file: 'src/key.ts',
    first: `export const api_key = "${KEY_HEAD}+firstTail";`,
    changed: `export const api_key = "${KEY_HEAD}+otherTail";`,
    whole: `export const api_key = "${KEY_HEAD}";`,
  },
  {
    // An assignment with a type in it, read by the rule's second pattern.
    rule: 'api-key-generic',
    file: 'src/typed-key.ts',
    first: `export const apiKey: string = "${KEY_HEAD}+firstTail";`,
    changed: `export const apiKey: string = "${KEY_HEAD}+otherTail";`,
    whole: `export const apiKey: string = "${KEY_HEAD}";`,
  },
];

const BASELINE = '.vault-guard.baseline.json';

interface BaselineDoc {
  line_digest_format?: string;
  entries: Array<{ fingerprint: string; rule: string; file: string; line_digest?: string }>;
}

function readBaseline(dir: string): BaselineDoc {
  return JSON.parse(fs.readFileSync(path.join(dir, BASELINE), 'utf-8')) as BaselineDoc;
}

/** The file as a release before line digests wrote it: the same entries, without them. */
function stripLineDigests(dir: string): void {
  const doc = readBaseline(dir);
  delete doc.line_digest_format;
  for (const e of doc.entries) delete e.line_digest;
  fs.writeFileSync(path.join(dir, BASELINE), `${JSON.stringify(doc, null, 2)}\n`);
}

/** A repository whose main branch holds `line` in the case's file, baselined, with HEAD on a new branch. */
function baselined(c: RuleCase, line: string, opts: { oldFormat?: boolean } = {}): string {
  const dir = tmpDir('vg-line-binding-');
  initRepo(dir);
  write(dir, 'README.md', 'fixture\n');
  write(dir, c.file, `${line}\n`);
  commitAll(dir, 'base');
  const w = runCli(['baseline', '--write'], dir);
  expect(w.code).toBe(0);
  if (opts.oldFormat) stripLineDigests(dir);
  commitAll(dir, 'baseline');
  git(dir, ['checkout', '-q', '-b', 'feature']);
  return dir;
}

function edit(dir: string, c: RuleCase, line: string): void {
  write(dir, c.file, `${line}\n`);
  commitAll(dir, 'edit');
}

const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});
const track = (d: string): string => {
  dirs.push(d);
  return d;
};

// A provider rule matches the token alone, so the text before it is part of
// what makes it a whole token. In the cases below the match starts at the
// name the value is assigned to.
it('an entry without a line_digest does not cover the same token with text put in front of it', () => {
  const token = ['gh', 'p_', 'Kq7mZr2xVb9nTd4wHs6y', 'Lc3pJf8gRu5eNa1v'].join('');
  const dir = track(tmpDir('vg-line-binding-'));
  initRepo(dir);
  write(dir, 'src/token.ts', `export const value = "${token}";\n`);
  commitAll(dir, 'base');
  expect(runCli(['baseline', '--write', '--include-critical'], dir).code).toBe(0);
  stripLineDigests(dir);
  commitAll(dir, 'baseline');
  git(dir, ['checkout', '-q', '-b', 'feature']);
  write(dir, 'NOTES.md', 'notes\n');
  commitAll(dir, 'notes');
  expect(runCli(['scan', '.', '--trust-base', 'refs/heads/main'], dir).code).toBe(0);

  write(dir, 'src/token.ts', `export const value = "zz.${token}";\n`);
  commitAll(dir, 'prefixed');
  const r = runCli(['scan', '.', '--trust-base', 'refs/heads/main'], dir);
  expect(r.stdout).toContain('github-token');
  expect(r.stdout).toContain('Baseline entry not applied: 1 finding(s)');
  expect(r.code).toBe(1);
}, 180_000);

it('a baseline file with no entries list still applies, and the run says it never looks at the value', () => {
  const c = CASES[1];
  const dir = track(baselined(c, c.whole));
  fs.writeFileSync(path.join(dir, BASELINE), `${JSON.stringify({ version: 1, fingerprints: [] })}\n`);
  const positional = parse(runCli(['scan', '.', '--format', 'json'], dir).stdout)
    .results.flatMap(r => r.matches)
    .map(m => m.fingerprint);
  fs.writeFileSync(path.join(dir, BASELINE), `${JSON.stringify({ version: 1, fingerprints: positional })}\n`);

  const text = runCli(['scan', '.'], dir);
  expect(text.code).toBe(0);
  expect(text.stdout).toContain('Baseline outdated: 1 of those matched a baseline file that has no entries list.');
  expect(text.stdout).toContain('vault-guard baseline --write');
  const notice = parse(runCli(['scan', '.', '--format', 'json'], dir).stdout).diagnostics?.find(
    x => x.code === 'baseline.outdated',
  );
  expect(notice?.ctx).toMatchObject({ path: BASELINE, legacy_format: 'positional', matches: 1 });
}, 180_000);

describe.each(CASES)('baseline line binding: $rule in $file', c => {
  it('the writer records a line_digest and never the line or the value', () => {
    const dir = track(baselined(c, c.first));
    const doc = readBaseline(dir);
    expect(doc.line_digest_format).toBe('vg-ld-v1');
    const entry = doc.entries.find(e => e.rule === c.rule);
    expect(entry?.line_digest).toMatch(/^[0-9a-f]{64}$/);
    expect(entry?.line_digest).not.toBe(entry?.fingerprint);
    const text = fs.readFileSync(path.join(dir, BASELINE), 'utf-8');
    expect(text).not.toContain(c.first);
    expect(text).not.toContain(PW_HEAD);
    expect(text).not.toContain(GEN_HEAD);
    expect(text).not.toContain(KEY_HEAD);
    expect(text).not.toContain(JWT_HEADER);
  }, 120_000);

  it('unchanged: the baselined finding stays suppressed, plain and under --trust-base', () => {
    const dir = track(baselined(c, c.first));
    // A commit that does not touch the file, so the head differs from the base.
    write(dir, 'NOTES.md', 'notes\n');
    commitAll(dir, 'notes');
    const plain = runCli(['scan', '.'], dir);
    expect(plain.stdout).toContain('Suppressed: 1 by baseline');
    expect(plain.code).toBe(0);
    const pr = runCli(['scan', '.', '--trust-base', 'refs/heads/main'], dir);
    expect(pr.stdout).toContain('Suppressed: 1 by baseline');
    expect(pr.code).toBe(0);
  }, 120_000);

  it('the value changed after the matched part: the entry no longer matches and the scan blocks', () => {
    const dir = track(baselined(c, c.first));
    edit(dir, c, c.changed);
    const pr = runCli(['scan', '.', '--trust-base', 'refs/heads/main'], dir);
    expect(pr.stdout).toContain(c.rule);
    expect(pr.stdout).toContain('Suppressed: 0 by baseline');
    expect(pr.code).toBe(1);
    const plain = runCli(['scan', '.'], dir);
    expect(plain.stdout).toContain(c.rule);
    expect(plain.code).toBe(1);
  }, 120_000);

  it('the value changed on disk only: one finding, and the entry for the committed copy does not cover it', () => {
    const dir = track(baselined(c, c.first));
    write(dir, c.file, `${c.changed}\n`);
    const plain = runCli(['scan', '.', '--format', 'json'], dir);
    expect(plain.code).toBe(1);
    const found = parse(plain.stdout).results.flatMap(r => r.matches).filter(m => m.type === c.rule);
    expect(found).toHaveLength(1);
  }, 120_000);

  it('a second line with the same matched text, changed on disk, does not disturb the baselined one', () => {
    const dir = track(baselined(c, c.first));
    write(dir, c.file, `${c.changed}\n${c.first}\n`);
    const plain = runCli(['scan', '.'], dir);
    expect(plain.stdout).toContain('Suppressed: 1 by baseline');
    expect(plain.code).toBe(1);
  }, 120_000);

  it('re-indenting the line or changing its line ending leaves the entry matching', () => {
    const dir = track(baselined(c, c.first));
    write(dir, c.file, `// moved down a line\n\t  ${c.first}  \r\n`);
    commitAll(dir, 'reindent');
    const pr = runCli(['scan', '.', '--trust-base', 'refs/heads/main'], dir);
    expect(pr.stdout).toContain('Suppressed: 1 by baseline');
    expect(pr.code).toBe(0);
  }, 120_000);

  it('any other edit to the line, the token untouched, stops the entry matching', () => {
    const dir = track(baselined(c, c.first));
    edit(dir, c, `${c.first} // rotated next quarter`);
    const pr = runCli(['scan', '.', '--trust-base', 'refs/heads/main'], dir);
    expect(pr.stdout).toContain(c.rule);
    expect(pr.code).toBe(1);
  }, 120_000);

  it('an entry without a line_digest is not applied where the match is not the whole value, and the run says so', () => {
    const dir = track(baselined(c, c.first, { oldFormat: true }));
    write(dir, 'NOTES.md', 'notes\n');
    commitAll(dir, 'notes');
    // The line is exactly what was baselined: the old entry cannot tell that
    // from a changed tail, so it is not applied either way.
    for (const args of [['scan', '.'], ['scan', '.', '--trust-base', 'refs/heads/main']]) {
      const r = runCli(args, dir);
      expect(r.stdout).toContain(c.rule);
      expect(r.stdout).toContain('Baseline entry not applied: 1 finding(s)');
      expect(r.stdout).toContain('vault-guard baseline --write');
      expect(r.code).toBe(1);
    }
    const json = runCli(['scan', '.', '--format', 'json'], dir);
    expect(json.code).toBe(1);
    const d = parse(json.stdout).diagnostics?.find(x => x.code === 'baseline.entry_not_applied');
    expect(d?.severity).toBe('warning');
    expect(d?.ctx.findings).toBe(1);

    edit(dir, c, c.changed);
    const changed = runCli(['scan', '.', '--trust-base', 'refs/heads/main'], dir);
    expect(changed.stdout).toContain('Suppressed: 0 by baseline');
    expect(changed.code).toBe(1);
  }, 180_000);

  it('an entry without a line_digest still applies where the match is the whole value', () => {
    const dir = track(baselined(c, c.whole, { oldFormat: true }));
    write(dir, 'NOTES.md', 'notes\n');
    commitAll(dir, 'notes');
    const pr = runCli(['scan', '.', '--trust-base', 'refs/heads/main'], dir);
    expect(pr.stdout).toContain('Suppressed: 1 by baseline');
    expect(pr.stdout).not.toContain('Baseline entry not applied');
    expect(pr.code).toBe(0);

    // The value grows past the old match: no longer a whole token, not applied.
    edit(dir, c, c.whole.replace('";', '.more";'));
    const grown = runCli(['scan', '.', '--trust-base', 'refs/heads/main'], dir);
    expect(grown.stdout).toContain('Suppressed: 0 by baseline');
    expect(grown.code).toBe(1);
  }, 180_000);

  it('an entry without a line_digest does not cover a value that is whole in the index and longer on disk', () => {
    const dir = track(baselined(c, c.whole, { oldFormat: true }));
    write(dir, c.file, `${c.whole.replace('";', '.more";')}\n`);
    const plain = runCli(['scan', '.'], dir);
    expect(plain.stdout).toContain(c.rule);
    expect(plain.stdout).toContain('Suppressed: 0 by baseline');
    expect(plain.code).toBe(1);
  }, 120_000);

  it('rewriting an old baseline with this version adds the line_digest and the scan passes again', () => {
    const dir = track(baselined(c, c.first, { oldFormat: true }));
    git(dir, ['checkout', '-q', 'main']);
    expect(runCli(['scan', '.'], dir).code).toBe(1);
    expect(runCli(['baseline', '--write'], dir).code).toBe(0);
    expect(readBaseline(dir).entries.find(e => e.rule === c.rule)?.line_digest).toMatch(/^[0-9a-f]{64}$/);
    const after = runCli(['scan', '.'], dir);
    expect(after.stdout).toContain('Suppressed: 1 by baseline');
    expect(after.code).toBe(0);
  }, 180_000);
});
