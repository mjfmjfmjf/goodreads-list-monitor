import { afterAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const tmp = process.env.TMPDIR || process.env.TMP || '/tmp';
  process.env.GOODREADS_DB_PATH = `${tmp}/goodreads-rescrape-top-authors-${process.pid}-${Date.now()}.db`;
});

// The default crawl depth is the thing users care about, so spy on the crawler
// delegate and assert it is called with multiPage=false unless asked.
const { runAuthorRescanMock } = vi.hoisted(() => ({ runAuthorRescanMock: vi.fn() }));
vi.mock('./authorRescan.ts', () => ({ runAuthorRescan: runAuthorRescanMock }));

import {
  collectAuthorUnion,
  filterRecentlyScraped,
  runRescrapeTopAuthors,
  selectAuthorUnion,
  type AuthorCandidate,
} from './rescrapeTopAuthors.ts';
import { closeDb, getDb } from './db.ts';

afterAll(() => closeDb());

function author(id: string, values: Partial<AuthorCandidate> = {}): AuthorCandidate {
  return {
    id,
    name: `Author ${id}`,
    slug: null,
    ratings: 0,
    reviews: 0,
    shelves: 0,
    catalog: 0,
    avgRating: 0,
    lastSeen: '',
    ...values,
  };
}

describe('selectAuthorUnion', () => {
  it('unions the top N of all five metrics, not a combined ranking', () => {
    const authors = [
      author('1', { ratings: 100, reviews: 1, shelves: 10, catalog: 1, avgRating: 4.0 }),
      author('2', { ratings: 1, reviews: 50, shelves: 5, catalog: 2, avgRating: 5.0 }),
      author('3', { ratings: 10, reviews: 5, shelves: 99, catalog: 3, avgRating: 4.5 }),
    ];

    const selection = selectAuthorUnion(authors, 1, 0);

    expect(selection.topByMetric.ratings).toEqual(['1']);
    expect(selection.topByMetric.reviews).toEqual(['2']);
    expect(selection.topByMetric.shelves).toEqual(['3']);
    expect(selection.topByMetric.catalog).toEqual(['3']);
    expect(selection.topByMetric.avgRating).toEqual(['2']);
    expect(selection.authorIds).toEqual(['1', '2', '3']);
    expect(selection.unionSize).toBe(3);
  });

  it('gates only the average-rating list by minAvgRatings', () => {
    const authors = [
      // 5.0 average but only 5 ratings — ineligible for the avg list.
      author('1', { ratings: 5, reviews: 0, shelves: 0, catalog: 0, avgRating: 5.0 }),
      // Lower average, but comfortably above the floor.
      author('2', { ratings: 500, reviews: 10, shelves: 10, catalog: 5, avgRating: 4.2 }),
    ];

    const selection = selectAuthorUnion(authors, 1, 100);

    expect(selection.topByMetric.avgRating).toEqual(['2']);
    // Author 1 is not the top of any metric once ratings/reviews/shelves/catalog
    // all favour author 2, so the union is just author 2.
    expect(selection.authorIds).toEqual(['2']);
  });

  it('breaks ties by the numerically smaller id (deterministic)', () => {
    const selection = selectAuthorUnion([author('10', { ratings: 5 }), author('2', { ratings: 5 })], 1, 0);
    expect(selection.topByMetric.ratings).toEqual(['2']);
    expect(selection.authorIds).toEqual(['2']);
  });

  it('evicts rows pushed out of every top-N list from the union', () => {
    const authors = [
      author('1', { ratings: 30 }),
      author('2', { ratings: 20 }),
      author('3', { ratings: 10 }),
    ];

    const selection = selectAuthorUnion(authors, 2, 0);

    expect(selection.topByMetric.ratings).toEqual(['1', '2']);
    expect(selection.authorIds).toEqual(['1', '2']);
    expect(selection.candidateById.has('3')).toBe(false);
  });

  it('accepts a lazy iterable (the streaming loader path)', () => {
    function* source(): Generator<AuthorCandidate> {
      yield author('1', { reviews: 9 });
      yield author('2', { reviews: 3 });
    }
    const selection = collectAuthorUnion(source(), 1, 0);
    expect(selection.topByMetric.reviews).toEqual(['1']);
  });

  it('handles an empty candidate set', () => {
    const selection = selectAuthorUnion([], 2000, 100);
    expect(selection.unionSize).toBe(0);
    expect(selection.authorIds).toEqual([]);
  });

  it('orders the union least-recently-scraped first', () => {
    const authors = [
      author('1', { ratings: 10, lastSeen: '2026-12-08T00:00:00.000Z' }),
      author('2', { ratings: 9, lastSeen: '2026-11-01T00:00:00.000Z' }),
      // Never scraped: no stats, no catalog. Has the newest last_seen (a fresh
      // mint/merge), but that must not push it ahead of genuinely stale rows.
      author('3', { lastSeen: '2026-12-09T00:00:00.000Z' }),
      author('4', { ratings: 7, lastSeen: '2026-12-01T00:00:00.000Z' }),
    ];

    const selection = selectAuthorUnion(authors, 4, 0);

    expect(selection.authorIds).toEqual(['3', '2', '4', '1']);
  });
});

describe('runRescrapeTopAuthors crawl depth', () => {
  // Default to an old last_seen so the 7-day recency gate does not interfere
  // with these crawl-depth tests; recency is exercised separately below.
  const OLD_SEEN = '2020-01-01T00:00:00.000Z';
  function seed(id: string, lastSeen = OLD_SEEN): void {
    getDb()
      .prepare(
        `INSERT INTO authors (id, name, slug, last_seen, num_ratings, num_reviews, num_shelves, catalog_pages, average_rating)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, `Author ${id}`, null, lastSeen, 10, 1, 1, 1, 4.0);
  }

  it('defaults to page 1 only (multiPage=false)', async () => {
    seed('9001');
    runAuthorRescanMock.mockClear();
    await runRescrapeTopAuthors({ limit: '1' });
    expect(runAuthorRescanMock).toHaveBeenCalledTimes(1);
    expect(runAuthorRescanMock.mock.calls[0][0].multiPage).toBe(false);
    expect(runAuthorRescanMock.mock.calls[0][0].candidateAuthorIds).toContain('9001');
  });

  it('passes multiPage=true only when requested', async () => {
    seed('9002');
    runAuthorRescanMock.mockClear();
    await runRescrapeTopAuthors({ limit: '1', multiPage: true });
    expect(runAuthorRescanMock.mock.calls[0][0].multiPage).toBe(true);
  });

  it('skips authors scraped within the default 7 days, but keeps older ones', async () => {
    seed('9101', OLD_SEEN);
    seed('9102', new Date().toISOString());
    runAuthorRescanMock.mockClear();
    await runRescrapeTopAuthors({ limit: '10' });
    const ids: string[] = runAuthorRescanMock.mock.calls[0][0].candidateAuthorIds;
    expect(ids).toContain('9101');
    expect(ids).not.toContain('9102');
    expect(runAuthorRescanMock.mock.calls[0][0].minAge).toBe('7');
  });

  it('scrapes recent authors too when --minAge 0 is passed', async () => {
    seed('9201', new Date().toISOString());
    runAuthorRescanMock.mockClear();
    await runRescrapeTopAuthors({ limit: '10', minAge: '0' });
    const ids: string[] = runAuthorRescanMock.mock.calls[0][0].candidateAuthorIds;
    expect(ids).toContain('9201');
    expect(runAuthorRescanMock.mock.calls[0][0].minAge).toBe('0');
  });
});

describe('filterRecentlyScraped', () => {
  const NOW = Date.UTC(2026, 11, 9, 12);
  const DAYS = 86_400_000;

  it('keeps never-scraped authors regardless of a fresh timestamp', () => {
    const result = filterRecentlyScraped(
      [author('1', { lastSeen: new Date(NOW).toISOString() })],
      7,
      NOW,
    );
    expect(result.toScrape.map((a) => a.id)).toEqual(['1']);
    expect(result.skipped).toBe(0);
  });

  it('drops scraped authors inside the window and keeps those outside it', () => {
    const result = filterRecentlyScraped(
      [
        author('1', { ratings: 5, lastSeen: new Date(NOW - 2 * DAYS).toISOString() }),
        author('2', { ratings: 5, lastSeen: new Date(NOW - 8 * DAYS).toISOString() }),
      ],
      7,
      NOW,
    );
    expect(result.toScrape.map((a) => a.id)).toEqual(['2']);
    expect(result.skipped).toBe(1);
  });

  it('disables the filter when minAgeDays <= 0', () => {
    const candidates = [author('1', { ratings: 5, lastSeen: new Date(NOW).toISOString() })];
    const result = filterRecentlyScraped(candidates, 0, NOW);
    expect(result.toScrape).toBe(candidates);
    expect(result.skipped).toBe(0);
  });
});
