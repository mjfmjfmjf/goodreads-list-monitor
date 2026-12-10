import { describe, it, expect } from 'vitest';
import { computeAuthorIdRangeYearStats, extractYear, median, mode } from './authorIdRangeYearStats.ts';
import type { CachedBook } from './storage.ts';

function book(overrides: Partial<CachedBook> & { id: string }): CachedBook {
  return {
    title: 'T',
    author: 'A',
    ratings: 0,
    lastUpdated: '',
    ...overrides,
  } as CachedBook;
}

describe('extractYear', () => {
  it('extracts 4-digit years', () => {
    expect(extractYear('2009')).toBe(2009);
    expect(extractYear('2013.05.07')).toBe(2013);
    expect(extractYear(undefined)).toBeNull();
    expect(extractYear('')).toBeNull();
  });
});

describe('median', () => {
  it('handles odd and even counts', () => {
    expect(median([2010, 2012, 2011])).toBe(2011);
    expect(median([2010, 2012, 2014, 2016])).toBe(2013);
    expect(median([])).toBeNull();
  });
});

describe('mode', () => {
  it('returns most frequent value and tie-breaks to smallest year', () => {
    expect(mode([2010, 2011, 2011, 2012])).toEqual({ value: 2011, count: 2 });
    expect(mode([2012, 2010, 2012, 2010])).toEqual({ value: 2010, count: 2 });
    expect(mode([])).toEqual({ value: null, count: 0 });
  });
});

describe('computeAuthorIdRangeYearStats', () => {
  it('buckets by 500k author_id ranges and uses earliest qualifying year per author', () => {
    const books: CachedBook[] = [
      book({ id: '1', authorId: '10', published: '2008' }),   // qualifies (>=2007), range 0
      book({ id: '2', authorId: '10', published: '2012' }),   // later, ignored for earliest
      book({ id: '3', authorId: '20', published: '2010' }),   // range 0
      book({ id: '4', authorId: '500000', published: '2015' }), // range 500000
      book({ id: '5', authorId: '500001', published: '2011' }), // range 500000
      book({ id: '6', authorId: '500001', published: '2006' }), // ignored (<2007)
      book({ id: '7', authorId: '999999', published: '2011' }), // range 500000
    ];

    const result = computeAuthorIdRangeYearStats(books, { rangeSize: 500_000, minYear: 2007 });
    expect(result.totalAuthors).toBe(5);
    expect(result.ranges).toHaveLength(2);

    expect(result.ranges[0]).toMatchObject({
      rangeStart: 0,
      rangeEnd: 499999,
      authors: 2,
      medianEarliestYear: 2009, // (2008 + 2010) / 2
      modeEarliestYear: 2008,   // tie 2008/2010 -> smallest
      modeCount: 1,
      minEarliestYear: 2008,
      maxEarliestYear: 2010,
    });

    expect(result.ranges[1]).toMatchObject({
      rangeStart: 500000,
      authors: 3, // 500000 earliest 2015, 500001 earliest 2011 (2006 ignored), 999999 earliest 2011
      medianEarliestYear: 2011, // [2011, 2011, 2015]
      modeEarliestYear: 2011,
      modeCount: 2,
      minEarliestYear: 2011,
      maxEarliestYear: 2015,
    });
  });

  it('ignores bad books, missing/invalid author ids, and years below minYear', () => {
    const books: CachedBook[] = [
      book({ id: '1', authorId: '1', published: '2006' }), // below min
      book({ id: '2', authorId: '2', published: '' }),
      book({ id: '3', authorId: 'abc', published: '2010' }),
      book({ id: '4', authorId: undefined, published: '2010' }),
      book({ id: '5', authorId: '3', published: '2010', isBad: true }),
      book({ id: '6', authorId: '4', published: '2007' }), // qualifies at boundary
    ];
    const result = computeAuthorIdRangeYearStats(books, { rangeSize: 500_000, minYear: 2007 });
    expect(result.totalAuthors).toBe(1);
    expect(result.ranges[0]).toMatchObject({ authors: 1, medianEarliestYear: 2007, modeEarliestYear: 2007 });
  });
});
