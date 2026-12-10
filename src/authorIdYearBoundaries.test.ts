import { describe, it, expect } from 'vitest';
import { parsePubDate, isEarlierPubDate, findYearBoundaries, findMonthBoundaries } from './authorIdYearBoundaries.ts';
import type { AuthorAccum } from './authorIdYearBoundaries.ts';

function a(authorId: number, year: number, month: number | null): AuthorAccum {
  return {
    authorId,
    earliest: { year, month, raw: month == null ? String(year) : `${year}.${String(month).padStart(2,'0')}.01` },
    bookId: String(authorId),
    title: `Book ${authorId}`,
  };
}

describe('parsePubDate', () => {
  it('parses year and month', () => {
    expect(parsePubDate('2010.05.01')).toEqual({ year: 2010, month: 5, raw: '2010.05.01' });
    expect(parsePubDate('2010')).toEqual({ year: 2010, month: null, raw: '2010' });
    expect(parsePubDate('')).toBeNull();
  });
});

describe('isEarlierPubDate', () => {
  it('prefers earlier year, then known month over unknown', () => {
    expect(isEarlierPubDate({year:2009,month:null,raw:''},{year:2010,month:null,raw:''})).toBe(true);
    expect(isEarlierPubDate({year:2010,month:2,raw:''},{year:2010,month:5,raw:''})).toBe(true);
    expect(isEarlierPubDate({year:2010,month:2,raw:''},{year:2010,month:null,raw:''})).toBe(true);
  });
});

describe('findYearBoundaries', () => {
  it('returns a monotonic guess for each year in range', () => {
    const proxies: AuthorAccum[] = [
      a(100, 2008, null),
      a(200, 2008, null),
      a(300, 2009, null),
      a(400, 2009, null),
      a(500, 2010, null),
      a(600, 2010, null),
    ];
    const bs = findYearBoundaries(proxies, 3, 0.9, 2008, 2010);
    expect(bs.map(b => b.period)).toEqual(['2008', '2009', '2010']);
    // monotonic by author id
    expect(bs[0].proxy.authorId).toBeLessThan(bs[1].proxy.authorId);
    expect(bs[1].proxy.authorId).toBeLessThan(bs[2].proxy.authorId);
  });
});

describe('findMonthBoundaries', () => {
  it('returns monotonic month guesses and uses only month-known authors', () => {
    const proxies: AuthorAccum[] = [
      a(1, 2010, 1),
      a(2, 2010, 1),
      a(3, 2010, 2),
      a(4, 2010, 2),
      a(5, 2010, null), // ignored for month boundaries
    ];
    const bs = findMonthBoundaries(proxies, 2, 0.9, 2010, 2010);
    const jan = bs.find(b => b.period === '2010-01');
    const feb = bs.find(b => b.period === '2010-02');
    expect(jan).toBeTruthy();
    expect(feb).toBeTruthy();
    expect(jan!.proxy.authorId).toBeLessThanOrEqual(feb!.proxy.authorId);
  });
});
