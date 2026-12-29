/**
 * Lookups over offsets in one file's text, each a binary search. A scan asks
 * these questions once per match, so a walk over every range (or over the
 * text) per question makes the scan quadratic in the file's size.
 */

/** A half-open `[start, end)` range of content offsets. */
export interface OffsetRange {
  start: number;
  end: number;
}

/** How many leading items of `sorted` have a key below `limit`. Keys must not decrease. */
function countBelow<T>(sorted: readonly T[], key: (item: T) => number, limit: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (key(sorted[mid]) < limit) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** True when `offset` is inside one of `ranges`, which must be in ascending order and must not overlap. */
export function isInsideSortedRanges(ranges: readonly OffsetRange[], offset: number): boolean {
  const n = countBelow(ranges, r => r.start, offset + 1);
  return n > 0 && offset < ranges[n - 1].end;
}

/** The span a match covers. */
interface MatchSpan {
  offset: number;
  matchLength: number;
}

/**
 * A test for "does this match overlap any of `sorted`", which must be in
 * ascending order of offset. The spans in `sorted` may overlap each other: the
 * furthest end seen so far is kept for each position, so the answer is the one
 * comparing against every span would give.
 */
export function overlapTest(sorted: readonly MatchSpan[]): (m: MatchSpan) => boolean {
  const furthestEnd: number[] = [];
  let end = -1;
  for (const s of sorted) furthestEnd.push((end = Math.max(end, s.offset + s.matchLength)));
  return m => {
    const n = countBelow(sorted, s => s.offset, m.offset + m.matchLength);
    return n > 0 && furthestEnd[n - 1] > m.offset;
  };
}
