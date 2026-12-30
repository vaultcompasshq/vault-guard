import { SecretScanner } from '../secret-scanner';
import { mergeCopies } from '../../utils/content-source';
import { MATCH_LINE, MatchLine } from '../../value-digest';
import type { SecretMatch } from '../../types';

/**
 * A scan is linear in the size of the file.
 *
 * `redos-timing.test.ts` guards the regexes. This file guards what the scanner
 * does with each match: a check that reads the whole line, or the whole file,
 * once per match is quadratic when one line or one file holds every match.
 * The comment on each case says what was once done per match.
 *
 * Growth between two sizes, not a limit in milliseconds: a hosted runner is
 * several times slower than a laptop, and slower again with coverage on.
 */
describe('the per-match checks keep a scan linear', () => {
  const FLOOR_MS = 5;
  const MAX_GROWTH = 8;
  const HIT = 'api_key="weekday-lookup-salt-phrase"';
  const scanner = new SecretScanner();

  const fill = (unit: string, chars: number): string => unit.repeat(Math.floor(chars / unit.length));

  /** The fastest of three runs, after one to warm up. */
  function best(run: () => void): number {
    run();
    let ms = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      run();
      ms = Math.min(ms, performance.now() - t0);
    }
    return ms;
  }

  /**
   * How many times longer the large input takes than the small one. Four times
   * the input is 4 when the cost is linear and 16 when it is quadratic, on a
   * slow machine as on a fast one. A small time under the floor counts as the
   * floor; the sizes below keep the small time well above it.
   */
  function growth(small: () => void, large: () => void): number {
    return best(large) / Math.max(best(small), FLOOR_MS);
  }

  /** The growth of a scan of `shape` from `chars` characters to four times that. */
  const scanGrowth = (shape: (chars: number) => string, chars: number, filePath: string): number => {
    const small = shape(chars);
    const large = shape(4 * chars);
    return growth(() => scanner.scanContent(small, { filePath }), () => scanner.scanContent(large, { filePath }));
  };

  /** The number of findings in `text`, so that a case is known to hold the matches it is about. */
  const count = (text: string, filePath: string): number => scanner.scanContent(text, { filePath }).length;

  it('a documentation file whose matches all sit on one line', () => {
    // The line was lower-cased once per match.
    const shape = (chars: number): string => fill(`${HIT},`, chars);
    expect(count(shape(100_000), 'docs/a.md')).toBeGreaterThan(2_000);
    expect(scanGrowth(shape, 100_000, 'docs/a.md')).toBeLessThan(MAX_GROWTH);
  }, 60_000);

  it('a Python file with many matches', () => {
    // The file was walked from its start once per match.
    const shape = (chars: number): string => fill(`${HIT}\n`, chars);
    expect(count(shape(100_000), 'src/a.py')).toBeGreaterThan(2_000);
    expect(scanGrowth(shape, 100_000, 'src/a.py')).toBeLessThan(MAX_GROWTH);
  }, 60_000);

  it('a Python file with many matches between short triple-quoted strings', () => {
    // As above, with a region to look up for every match.
    const shape = (chars: number): string => fill(`x = """a"""\n${HIT}\n`, chars);
    expect(count(shape(100_000), 'src/a.py')).toBeGreaterThan(2_000);
    expect(scanGrowth(shape, 100_000, 'src/a.py')).toBeLessThan(MAX_GROWTH);
  }, 60_000);

  it('a Rust file with a long stack of test attributes over an item that is not a module', () => {
    // The rest of the stack was read once per attribute in it. The stack alone
    // is too cheap to time now, so as many characters of plain matches go
    // before it: a linear cost, which leaves a quadratic one in plain sight.
    const shape = (chars: number): string => `${fill(`${HIT}\n`, chars)}${fill('#[cfg(test)]\n', chars)}struct X;\n`;
    expect(count(shape(100_000), 'src/a.rs')).toBeGreaterThan(2_000);
    expect(scanGrowth(shape, 100_000, 'src/a.rs')).toBeLessThan(MAX_GROWTH);
  }, 60_000);

  it('a delimited table with many matches in one long field', () => {
    // The line was split into fields once per match.
    const shape = (chars: number): string => `${fill('a,b\n', 80)}x,${fill(`${HIT};`, chars)}\n`;
    expect(count(shape(100_000), 'data/a.csv')).toBeGreaterThan(2_000);
    expect(scanGrowth(shape, 100_000, 'data/a.csv')).toBeLessThan(MAX_GROWTH);
  }, 60_000);

  it('two copies of a file that repeat one value on lines that differ', () => {
    // Every open copy was compared with every match. The matches are built by
    // hand, since scanning is not the subject.
    const side = (source: SecretMatch['source'], first: number, length: number): SecretMatch[] =>
      Array.from({ length }, (_, i) => ({
        type: 'api-key-generic',
        value: 'api_(36c)',
        line: first + i,
        column: 0,
        offset: i * 40,
        matchLength: 36,
        severity: 'high' as const,
        valueDigest: 'd1',
        source,
        [MATCH_LINE]: new MatchLine(`line ${first + i}`, true),
      }));
    const merge = (length: number): (() => SecretMatch[]) => {
      const blob = side('index', 1, length);
      const disk = side('worktree', 1_000_001, length);
      // Each line's key is an HMAC made on first use, a fixed cost per match and
      // most of the total: made here, so what is timed is the pairing.
      for (const x of [...blob, ...disk]) x[MATCH_LINE]?.key();
      return () => mergeCopies([blob], disk);
    };
    const small = merge(12_000);
    expect(small()).toHaveLength(12_000);
    expect(growth(small, merge(48_000))).toBeLessThan(MAX_GROWTH);
  }, 60_000);
});
