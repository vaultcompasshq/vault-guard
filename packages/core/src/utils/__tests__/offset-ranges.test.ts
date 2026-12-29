import { isInsideSortedRanges, overlapTest } from '../offset-ranges';

describe('isInsideSortedRanges', () => {
  it('answers as a walk over every range does, at every offset', () => {
    // A gap, two ranges that touch, an empty one, one at the start.
    const sets = [
      [],
      [{ start: 0, end: 3 }],
      [{ start: 2, end: 5 }, { start: 5, end: 7 }, { start: 9, end: 9 }, { start: 11, end: 12 }],
    ];
    for (const ranges of sets) {
      for (let o = -1; o < 15; o++) {
        const walked = ranges.some(r => o >= r.start && o < r.end);
        expect([o, isInsideSortedRanges(ranges, o)]).toEqual([o, walked]);
      }
    }
  });
});

describe('overlapTest', () => {
  it('answers as a comparison with every span does', () => {
    const span = (offset: number, matchLength: number) => ({ offset, matchLength });
    const sets = [
      [],
      [span(4, 3)],
      [span(1, 2), span(3, 4), span(10, 1)],
      // A long span before short ones: the last to start is not the last to end.
      [span(0, 9), span(2, 1), span(2, 3), span(12, 2)],
    ];
    for (const sorted of sets) {
      const overlaps = overlapTest(sorted);
      for (let o = 0; o < 16; o++) {
        for (let len = 1; len < 6; len++) {
          const compared = sorted.some(k => o < k.offset + k.matchLength && k.offset < o + len);
          expect([o, len, overlaps(span(o, len))]).toEqual([o, len, compared]);
        }
      }
    }
  });
});
