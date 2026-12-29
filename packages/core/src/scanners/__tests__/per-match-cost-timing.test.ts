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
 * The comment on each case gives the cost measured before the fact it needs was
 * worked out once and kept. Every case failed on that code.
 *
 * The budget is the one `redos-timing.test.ts` uses: several times the cost
 * now, and well under the cost before.
 */
describe('the per-match checks keep a scan linear', () => {
  const BUDGET_MS = 2000;
  const HIT = 'api_key="weekday-lookup-salt-phrase"';
  const scanner = new SecretScanner();

  const fill = (unit: string, chars: number): string => unit.repeat(Math.floor(chars / unit.length));

  /** Scan `text` as `filePath`; the time taken and the number of findings. */
  const timeScan = (text: string, filePath: string): { ms: number; found: number } => {
    const t0 = performance.now();
    const found = scanner.scanContent(text, { filePath }).length;
    return { ms: performance.now() - t0, found };
  };

  it('a documentation file whose matches all sit on one line', () => {
    // The line was lower-cased once per match: 12.7 s.
    const r = timeScan(fill(`${HIT},`, 500_000), 'docs/a.md');
    expect(r.found).toBeGreaterThan(10_000);
    expect(r.ms).toBeLessThan(BUDGET_MS);
  }, 60_000);

  it('a Python file with many matches', () => {
    // The file was walked from its start once per match: 8.7 s.
    const r = timeScan(fill(`${HIT}\n`, 260_000), 'src/a.py');
    expect(r.found).toBeGreaterThan(5_000);
    expect(r.ms).toBeLessThan(BUDGET_MS);
  }, 60_000);

  it('a Python file with many matches between short triple-quoted strings', () => {
    // As above, 6.4 s, with a region to look up for every match.
    const r = timeScan(fill(`x = """a"""\n${HIT}\n`, 260_000), 'src/a.py');
    expect(r.found).toBeGreaterThan(5_000);
    expect(r.ms).toBeLessThan(BUDGET_MS);
  }, 60_000);

  it('a Rust file with a long stack of test attributes over an item that is not a module', () => {
    // The rest of the stack was read once per attribute in it: 3.2 s for half
    // this size, and quadratic.
    const r = timeScan(`${HIT}\n${fill('#[cfg(test)]\n', 500_000)}struct X;\n`, 'src/a.rs');
    expect(r.found).toBe(1);
    expect(r.ms).toBeLessThan(BUDGET_MS);
  }, 60_000);

  it('a delimited table with many matches in one long field', () => {
    // The line was split into fields once per match: 2.2 s for half this size,
    // and quadratic.
    const r = timeScan(`${fill('a,b\n', 80)}x,${fill(`${HIT};`, 500_000)}\n`, 'data/a.csv');
    expect(r.found).toBeGreaterThan(10_000);
    expect(r.ms).toBeLessThan(BUDGET_MS);
  }, 60_000);

  it('two copies of a file that repeat one value on lines that differ', () => {
    // Every open copy was compared with every match: 1.5 s for 11,000 on each
    // side, and quadratic. The matches are built by hand, since scanning is
    // not the subject.
    const side = (source: SecretMatch['source'], first: number): SecretMatch[] =>
      Array.from({ length: 40_000 }, (_, i) => ({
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
    const blob = side('index', 1);
    const disk = side('worktree', 100_001);
    // Each line's key is an HMAC made on first use, a fixed cost per match and
    // most of the total: made here, so what is timed is the pairing.
    for (const x of [...blob, ...disk]) x[MATCH_LINE]?.key();
    const t0 = performance.now();
    const out = mergeCopies([blob], disk);
    const ms = performance.now() - t0;
    expect(out).toHaveLength(40_000);
    expect(ms).toBeLessThan(BUDGET_MS);
  }, 60_000);
});
