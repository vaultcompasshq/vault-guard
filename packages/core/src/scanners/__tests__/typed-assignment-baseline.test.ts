import path from 'path';

import { applyBaseline, type BaselineEntry } from '../../baseline';
import { contentFingerprintForMatch, lineDigestForMatch } from '../../match-fingerprint';
import type { SecretMatch } from '../../types';
import { MATCH_LINE, boundLineSha } from '../../value-digest';
import { SecretScanner } from '../secret-scanner';

/**
 * Findings of the typed patterns against a baseline.
 *
 * A baseline entry applies to a value-bearing finding only through the line
 * that finding carries (`MATCH_LINE`). These tests check that a typed finding
 * carries its line as a bare one does, that the lines of bare findings are the
 * same with and without the typed patterns, and that an entry for a typed
 * finding stops applying when the line changes. The last group is the
 * placeholder-phrase demotion, which applies to typed findings too.
 *
 * Every value is made up and assembled at runtime.
 */

const V = ['Zq7mXr2v', 'Kb9nTd4w', 'Hs6yLc3p', 'Jf8gRu5e', 'Na1vWt0x'].join('');
const hex = (n: number): string =>
  Array.from({ length: n }, (_, i) => 'a3f09c1e7b5d2468'[(i * 7 + 3) % 16]).join('');
const GITHUB = ['ghp', V.slice(0, 36)].join('_');
const AWS_ID = ['AKIA', 'Q7ZX2WVU9RT4SPN6'].join('');

const scanner = new SecretScanner();

/** The same rules with no typed pattern. */
const bareOnly = new SecretScanner();
const table = (bareOnly as unknown as { patterns: Map<string, { typedRegex?: RegExp }> }).patterns;
for (const [id, entry] of table) table.set(id, { ...entry, typedRegex: undefined });

/** What a finding says about its line: the hash an entry is bound to, and whether it is a whole token. */
const lineOf = (m: SecretMatch): unknown => {
  const line = m[MATCH_LINE];
  return line && { sha: line.reveal(), whole: line.wholeToken };
};
const bound = (whole: boolean, ...lines: string[]): unknown => ({ sha: boundLineSha(lines), whole });

const RULES: Array<[string, string, string]> = [
  ['mistral', 'MISTRAL_API_KEY', V.slice(0, 32)],
  ['together-ai', 'TOGETHER_API_KEY', hex(64)],
  ['deepseek', 'DEEPSEEK_API_KEY', ['sk', hex(32)].join('-')],
  ['aws-secret-context', 'AWS_SECRET_ACCESS_KEY', V],
  ['cloudflare-token', 'CLOUDFLARE_API_TOKEN', V],
  ['api-key-generic', 'API_KEY', V],
  ['secret-generic', 'CLIENT_SECRET', V],
  ['password-in-code', 'PASSWORD', V],
];

describe('a typed finding carries its line', () => {
  it.each(RULES)('%s: as the bare form does', (rule, name, value) => {
    const forms = [`const ${name} = "${value}";`, `const ${name}: &str = "${value}";`];
    for (const src of forms) {
      const found = scanner.scanContent(`first line\n  ${src}\nlast line\n`);
      expect(found.map(m => [m.type, m.line, lineOf(m)])).toEqual([[rule, 2, bound(true, src)]]);
    }
    // The bare patterns do not read the second form, so its finding is a typed one.
    expect(bareOnly.scanContent(forms[1])).toEqual([]);
  });

  it('covers both lines when the value starts on the next one', () => {
    const [name, value] = ['const API_KEY: &str =', `"${V}";`];
    const found = scanner.scanContent(`${name}\n    ${value}\n`);
    expect(found.map(lineOf)).toEqual([bound(true, name, value)]);
  });

  it('is not a whole token where the value goes on past the match', () => {
    for (const src of [`const api_key = "${V}+tail";`, `const api_key: string = "${V}+tail";`]) {
      expect(scanner.scanContent(src).map(lineOf)).toEqual([bound(false, src)]);
    }
  });

  it('next to bare findings, each with its own line', () => {
    const lines = [`let secret = "${V}";`, `let secret: string = "${V}";`, `let password = "${V}";`];
    const found = scanner.scanContent(lines.join('\n'));
    expect(found.map(m => [m.type, lineOf(m)])).toEqual([
      ['secret-generic', bound(true, lines[0])],
      ['secret-generic', bound(true, lines[1])],
      ['password-in-code', bound(true, lines[2])],
    ]);
  });
});

describe('a file with bare findings only', () => {
  it('gives the same list as without the typed patterns, and the recorded one', () => {
    const lines = [
      `let secret = "${V}";`,
      `client_secret: ${V}/tail`,
      // The provider rule wins and displaces the generic one around it.
      `api_key = "${GITHUB}"`,
      `aws = "${AWS_ID}"  \r`,
      'nothing here',
      `password:\n  "${V}"`,
      '"type": "service_account"',
      'api_key: leave-blank-this-key-is-not-needed',
    ];
    const content = lines.join('\n');
    const found = scanner.scanContent(content);
    const plain = (m: SecretMatch): unknown => ({ ...m, [MATCH_LINE]: lineOf(m) });
    expect(found.map(plain)).toEqual(bareOnly.scanContent(content).map(plain));
    expect(found.map(m => [m.type, m.line, m.severity, lineOf(m)])).toEqual([
      ['secret-generic', 1, 'high', bound(true, lines[0])],
      ['secret-generic', 2, 'high', bound(false, lines[1])],
      ['github-token', 3, 'critical', bound(true, lines[2])],
      ['aws-access', 4, 'critical', bound(true, lines[3])],
      ['password-in-code', 6, 'high', bound(true, ...lines[5].split('\n'))],
      ['gcp-service-account', 8, 'critical', undefined],
      ['api-key-generic', 9, 'low', bound(true, lines[7])],
    ]);
  });

  it('uses what dedupe displaced, with or without a typed finding beside it', () => {
    // The project rule loses to the provider rule and starts before it, so the
    // token is not known to be the whole of what an old entry stood for.
    const withProjectRule = new SecretScanner({
      extra_patterns: [{ id: 'project-rule', regex: 'corp=ghp_[A-Za-z0-9]+', severity: 'high' }],
    });
    const line = `corp=${GITHUB}`;
    const typed = `const secret: string = "${V}";`;
    expect(scanner.scanContent(line).map(lineOf)).toEqual([bound(true, line)]);
    expect(withProjectRule.scanContent(line).map(lineOf)).toEqual([bound(false, line)]);
    expect(withProjectRule.scanContent(`${line}\n${typed}`).map(lineOf)).toEqual([
      bound(false, line),
      bound(true, typed),
    ]);
  });
});

describe('a baseline entry for a typed finding', () => {
  const root = path.resolve('/repo');
  const file = path.join(root, 'src/config.ts');

  /** The entry the baseline writer makes for the one finding in `content`. */
  function entryFor(content: string): BaselineEntry {
    const [m, ...rest] = scanner.scanContent(content);
    expect(rest).toEqual([]);
    const line_digest = lineDigestForMatch(root, file, m);
    expect(line_digest).toMatch(/^[0-9a-f]{64}$/);
    return {
      fingerprint: contentFingerprintForMatch(root, file, m) as string,
      severity: 'high',
      count: 1,
      rule: m.type,
      file: 'src/config.ts',
      line: m.line,
      line_digest,
    };
  }

  /** What is suppressed and what stays reported when `content` is scanned with `entry` in the baseline. */
  function rescan(content: string, entry: BaselineEntry) {
    const matches = scanner.scanContent(content);
    expect(matches).toHaveLength(1);
    // The matched text is the accepted one, so only the line can tell them apart.
    expect(contentFingerprintForMatch(root, file, matches[0])).toBe(entry.fingerprint);
    const out = applyBaseline(
      [{ file, matches }],
      { fingerprints: new Set(), entries: [entry] },
      { anchor: root, contentRoot: root, isValueBearing: id => scanner.isValueBearing(id) },
    );
    return { suppressed: out.suppressed, reported: out.results.flatMap(r => r.matches).length, unbound: out.unboundNotApplied };
  }

  const covered = { suppressed: 1, reported: 0, unbound: 0 };
  const reported = { suppressed: 0, reported: 1, unbound: 0 };

  it('suppresses it on the next scan and not once the rest of its line changes', () => {
    const accepted = `const apiKey: string = "${V}+firstTail";`;
    const entry = entryFor(accepted);
    expect(rescan(accepted, entry)).toEqual(covered);
    expect(rescan(`// moved down\n\t${accepted}\r\n`, entry)).toEqual(covered);
    expect(rescan(`const apiKey: string = "${V}+otherTail";`, entry)).toEqual(reported);
    expect(rescan(`${accepted} // rotated next quarter`, entry)).toEqual(reported);
  });

  it('is bound to the second line too when the value is there', () => {
    const accepted = `const API_KEY: &str =\n    "${V}+firstTail";`;
    const entry = entryFor(accepted);
    expect(rescan(accepted, entry)).toEqual(covered);
    expect(rescan(`const API_KEY: &str =\n    "${V}+otherTail";`, entry)).toEqual(reported);
  });

  it('without a line_digest applies to a whole token only, as for a bare finding', () => {
    for (const between of [' = ', ': string = ']) {
      const whole = `const apiKey${between}"${V}";`;
      const entry = { ...entryFor(whole), line_digest: undefined };
      expect(rescan(whole, entry)).toEqual(covered);
      expect(rescan(`const apiKey${between}"${V}+tail";`, entry)).toEqual({ ...reported, unbound: 1 });
    }
  });
});

describe('a typed value that says it is not a credential', () => {
  const phrase = 'leave-blank-this-key-is-not-needed';
  const result = (src: string): unknown[] => scanner.scanContent(src).map(m => [m.type, m.severity, m.demotion]);
  const lowered = { from: 'high', reason: 'placeholder-phrase' };

  it('is lowered as the bare form is, and still carries its line', () => {
    for (const [name, rule] of [['apiKey', 'api-key-generic'], ['secret', 'secret-generic']]) {
      for (const between of [' = ', ': string = ', ' := ', ' string = ']) {
        const src = `${name}${between}"${phrase}"`;
        expect([src, result(src)]).toEqual([src, [[rule, 'low', lowered]]]);
        expect(scanner.scanContent(src).map(lineOf)).toEqual([bound(true, src)]);
      }
    }
  });

  it('keeps its severity where the assignment does not stand alone on one line', () => {
    const kept = [['api-key-generic', 'high', undefined]];
    expect(result(`const apiKey: string =\n  "${phrase}";`)).toEqual(kept);
    expect(result(`const apiKey: string = "${phrase}" + rest;`)).toEqual(kept);
    expect(result('const apiKey: string = "correct-horse-battery-staple-lamp";')).toEqual(kept);
  });
});
