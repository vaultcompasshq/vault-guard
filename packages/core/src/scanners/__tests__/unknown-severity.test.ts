import { SecretScanner } from '../secret-scanner';
import { DEFAULT_FAIL_ON, countBlockingMatches } from '../../utils/fail-on';
import type { SecretMatch } from '../../types';

/**
 * A severity that is none of the four. The CLI validates its config, so only a
 * caller of the library that skips validation can bring one in. Such a finding
 * ranks with critical: it blocks, and an overlap never hides it behind a
 * finding that does not.
 */

// Assembled at runtime so that no credential-shaped string is committed.
const AWS_ACCESS_KEY = ['AKIA', 'Z3KYR7N4', 'QWXB2FGH'].join('');

const blocking = (matches: SecretMatch[]): number =>
  countBlockingMatches([{ file: 'src/a.ts', matches }], DEFAULT_FAIL_ON);

describe.each(['urgent', 'constructor'])('a rule whose severity is none of the four: %s', name => {
  const odd = name as SecretMatch['severity'];

  it('fails the gate at the default threshold when a built-in rule is overridden to it', () => {
    const scanner = new SecretScanner({ severity_overrides: { 'aws-access': odd } });
    const matches = scanner.scanContent(`const k = "${AWS_ACCESS_KEY}";`, { filePath: 'src/a.ts' });
    expect(matches.map(m => [m.type, m.severity])).toEqual([['aws-access', name]]);
    expect(blocking(matches)).toBe(1);
  });

  describe('overlapping another rule', () => {
    // `outer` starts first, so it is the match already kept when `inner` comes.
    const scan = (outer: SecretMatch['severity'], inner: SecretMatch['severity']): SecretMatch[] =>
      new SecretScanner({
        extra_patterns: [
          { id: 'outer', regex: 'zzwide-[A-Za-z0-9]+', severity: outer },
          { id: 'inner', regex: 'Kq7m[A-Za-z0-9]+', severity: inner },
        ],
      })
        .scanContent('ref = "zzwide-Kq7mZr2xVb9nTd4w"')
        .filter(m => m.type === 'outer' || m.type === 'inner');

    it.each(['low', 'medium', 'high'] as const)('replaces a kept %s match', lower => {
      const matches = scan(lower, odd);
      expect(matches.map(m => [m.type, m.severity])).toEqual([['inner', name]]);
      expect(blocking(matches)).toBe(1);
    });

    it.each(['low', 'medium', 'high', 'critical'] as const)('keeps its span against a later %s match, and blocks', later => {
      const matches = scan(odd, later);
      expect(matches.map(m => [m.type, m.severity])).toEqual([['outer', name]]);
      expect(blocking(matches)).toBe(1);
    });

    it('ties with critical, so a critical match kept first stays', () => {
      const matches = scan('critical', odd);
      expect(matches.map(m => [m.type, m.severity])).toEqual([['outer', 'critical']]);
      expect(blocking(matches)).toBe(1);
    });
  });
});
