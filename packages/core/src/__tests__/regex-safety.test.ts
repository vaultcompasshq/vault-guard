import { validateRegexSafety, validateRegexLength, REGEX_MAX_LENGTH } from '../utils/regex-safety';
import { getBuiltinPatternDocEntries } from '../scanners/secret-scanner';

// ---------------------------------------------------------------------------
// Smoke test: every built-in pattern must pass the heuristic.
// If this test fails it means we tightened the heuristic and accidentally
// broke our own detection rules -- fix the heuristic, not the patterns.
// ---------------------------------------------------------------------------

describe('validateRegexSafety -- built-in pattern smoke test', () => {
  // Read from the scanner's own table, both patterns of a rule that has two, so
  // a rule that changes or is added is covered without touching this file.
  const builtinSources: Array<[string, string]> = getBuiltinPatternDocEntries().flatMap(e => [
    [e.id, e.regexSource] as [string, string],
    ...(e.typedRegexSource !== undefined ? [[`${e.id} (typed)`, e.typedRegexSource] as [string, string]] : []),
  ]);

  it('covers the whole table', () => {
    expect(builtinSources.length).toBeGreaterThan(50);
  });

  for (const [label, src] of builtinSources) {
    it(`accepts: ${label}`, () => {
      expect(validateRegexSafety(src)).toEqual({ ok: true });
    });
  }
});

// ---------------------------------------------------------------------------
// Rejection cases
// ---------------------------------------------------------------------------

describe('validateRegexSafety -- rejections', () => {
  it('rejects a pattern longer than REGEX_MAX_LENGTH chars', () => {
    const longPattern = 'a'.repeat(REGEX_MAX_LENGTH + 1);
    const result = validateRegexSafety(longPattern);
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('too_long');
    expect(result.detail).toContain(String(REGEX_MAX_LENGTH + 1));
  });

  it('rejects nested quantifier (a+)+', () => {
    const result = validateRegexSafety('(a+)+');
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('nested_quantifier');
  });

  it('rejects nested quantifier (\\d+)*', () => {
    const result = validateRegexSafety('(\\d+)*');
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('nested_quantifier');
  });

  it('rejects alternation under quantifier (a|b)+', () => {
    const result = validateRegexSafety('(a|b)+');
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('alternation_quantifier');
  });

  it('rejects alternation under quantifier (foo|bar)*', () => {
    const result = validateRegexSafety('(foo|bar)*');
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('alternation_quantifier');
  });

  it('rejects pattern with more than 25 quantifiers', () => {
    // 26 explicit `+` quantifiers; each on a literal character
    const many = 'a+'.repeat(26);
    const result = validateRegexSafety(many);
    // 26 chars * 2 = 52 chars, well under 256
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('too_many_quantifiers');
  });
});

// ---------------------------------------------------------------------------
// Accepted edge cases
// ---------------------------------------------------------------------------

describe('validateRegexSafety -- accepted patterns', () => {
  it('accepts quantifier characters inside a character class without counting them', () => {
    // [a-z?+*]{20,} -- the ?, +, * are inside [] so must not count as quantifiers
    // Only the outer {20,} is a quantifier (the `{` character = 1 quantifier)
    const result = validateRegexSafety('[a-z?+*]{20,}');
    expect(result.ok).toBe(true);
  });

  it('accepts a realistic but complex pattern with many non-nested quantifiers', () => {
    // A URL-ish pattern -- each `+` / `*` is on a distinct non-overlapping class
    const result = validateRegexSafety('https?://[^:@]+:[^@]+@[^:/]+(?::\\d+)?/\\S+');
    expect(result.ok).toBe(true);
  });

  it('accepts escaped quantifier characters (\\+ \\*)', () => {
    // Escaped quantifiers should not be counted
    const result = validateRegexSafety('\\+\\*\\?{literal}');
    expect(result.ok).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// validateRegexLength -- backstop even with unsafe flag
// ---------------------------------------------------------------------------

describe('validateRegexLength', () => {
  it('rejects sources exceeding the length cap', () => {
    const result = validateRegexLength('x'.repeat(REGEX_MAX_LENGTH + 1));
    expect(result.ok).toBe(false);
    expect(result.reason).toBe('too_long');
  });

  it('accepts sources at or under the length cap', () => {
    expect(validateRegexLength('x'.repeat(REGEX_MAX_LENGTH)).ok).toBe(true);
    expect(validateRegexLength('(a+)+').ok).toBe(true); // ReDoS but under length
  });
});
