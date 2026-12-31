import { mergeCopies } from '../content-source';
import { MATCH_LINE, MatchLine } from '../../value-digest';
import type { SecretMatch } from '../../types';

/**
 * Section 6.5 of the 2026-10-17 data-file design: of two copies of one value
 * the merge keeps the one with the higher severity; a tie keeps the blob's.
 */

function m(sev: SecretMatch['severity'], source: SecretMatch['source'], extra: Partial<SecretMatch> = {}): SecretMatch {
  return {
    type: 'gcp-api-key',
    value: 'AIza(39c)',
    line: 1,
    column: 10,
    offset: 10,
    matchLength: 39,
    severity: sev,
    valueDigest: 'd1',
    source,
    ...extra,
  };
}

const demoted = { from: 'critical' as const, reason: 'data-uri-binary-payload' as const, family: 'image', format: '.png', media_type: 'image/png', run_length: 4096 };

describe('U14: mergeCopies keeps the higher-severity copy', () => {
  it('blob demoted, disk critical: the disk copy is reported', () => {
    const out = mergeCopies([[m('low', 'index', { demotion: demoted })]], [m('critical', 'worktree')]);
    expect(out.map(x => [x.severity, x.source])).toEqual([['critical', 'worktree']]);
  });

  it('blob critical, disk demoted: the blob copy is reported', () => {
    const out = mergeCopies([[m('critical', 'index')]], [m('low', 'worktree', { demotion: demoted })]);
    expect(out.map(x => [x.severity, x.source])).toEqual([['critical', 'index']]);
  });

  it('equal severities keep the blob copy, as before', () => {
    const out = mergeCopies([[m('critical', 'index')]], [m('critical', 'worktree', { line: 2, offset: 50 })]);
    expect(out.map(x => [x.source, x.line])).toEqual([['index', 1]]);
  });

  it('a value only on disk is still reported beside the blob one', () => {
    const out = mergeCopies([[m('critical', 'index')]], [m('critical', 'worktree', { valueDigest: 'd2' })]);
    expect(out.map(x => x.source)).toEqual(['index', 'worktree']);
  });

  it('two blob copies and one disk copy pair as a multiset, lowest blob severity first', () => {
    const out = mergeCopies(
      [[m('critical', 'index', { line: 1 }), m('low', 'index', { line: 2, demotion: demoted })]],
      [m('critical', 'worktree', { line: 3 })],
    );
    expect(out.map(x => [x.severity, x.source, x.line])).toEqual([
      ['critical', 'index', 1],
      ['critical', 'worktree', 3],
    ]);
  });

  it('a repeated value pairs on equal lines first, then lowest severity first, and each copy once', () => {
    const on = (line: number) => ({ line, [MATCH_LINE]: new MatchLine(`line ${line}`, true) });
    const out = mergeCopies(
      [[m('high', 'index', on(1)), m('low', 'index', on(2)), m('high', 'index', on(3)), m('low', 'index', on(4))]],
      // Line 4 takes its own line. Line 8 takes the low copy still open (2), 9 the earlier high one (1).
      [m('critical', 'worktree', on(8)), m('low', 'worktree', on(4)), m('critical', 'worktree', on(9))],
    );
    expect(out.map(x => [x.severity, x.source, x.line])).toEqual([
      ['critical', 'worktree', 9],
      ['critical', 'worktree', 8],
      ['high', 'index', 3],
      ['low', 'index', 4],
    ]);
  });

  it('conflict stages: a stage 3 copy at a higher severity replaces the stage 2 copy', () => {
    const out = mergeCopies(
      [[m('low', 'index', { stage: 2, demotion: demoted })], [m('critical', 'index', { stage: 3 })]],
      [],
    );
    expect(out.map(x => [x.severity, x.stage])).toEqual([['critical', 3]]);
  });

  it('conflict stages: an equal stage 3 copy is dropped, as before', () => {
    const out = mergeCopies([[m('critical', 'index', { stage: 2 })], [m('critical', 'index', { stage: 3 })]], []);
    expect(out.map(x => x.stage)).toEqual([2]);
  });

  // The types rule these out, but a caller of the library that skips config
  // validation can hand the scanner any string. The second is a name every
  // plain object has.
  describe.each(['urgent', 'constructor'])('a severity that is none of the four: %s', name => {
    const odd = name as SecretMatch['severity'];

    it('pairs without a throw and is not merged away into a lower copy, on either side', () => {
      const blobOdd = mergeCopies([[m(odd, 'index')]], [m('low', 'worktree', { demotion: demoted })]);
      expect(blobOdd.map(x => [x.severity, x.source])).toEqual([[name, 'index']]);
      const diskOdd = mergeCopies([[m('high', 'index')]], [m(odd, 'worktree')]);
      expect(diskOdd.map(x => [x.severity, x.source])).toEqual([[name, 'worktree']]);
    });

    it('ties with critical, so the earlier copy is kept, and a lower open copy is paired first', () => {
      expect(mergeCopies([[m('critical', 'index')]], [m(odd, 'worktree')]).map(x => x.severity)).toEqual(['critical']);
      const out = mergeCopies([[m(odd, 'index', { line: 1 }), m('low', 'index', { line: 2 })]], [m('critical', 'worktree', { line: 3 })]);
      expect(out.map(x => [x.severity, x.line])).toEqual([[name, 1], ['critical', 3]]);
    });
  });
});
