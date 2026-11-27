import fs from 'fs-extra';
import path from 'path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Redirect storage to an isolated temp database BEFORE db.js is imported.
// vi.hoisted runs before static imports are evaluated.
vi.hoisted(() => {
  const tmp = process.env.TMPDIR || process.env.TMP || '/tmp';
  process.env.GOODREADS_DB_PATH = `${tmp}/goodreads-storage-test-${process.pid}-${Date.now()}.db`;
});

import { closeDb, getDb, reconcileListTagsXref } from './db.ts';
import {
  deleteBook,
  findAuthorBySlug,
  getAuthor,
  getAuthorById,
  getBook,
  iterateBooks,
  loadAuthorCache,
  loadBookCache,
  loadConfig,
  loadState,
  saveState,
  syncAuthorsToCache,
  syncBooksToCache,
  updateAuthorStats,
  upsertAuthor,
  upsertBook,
  upsertTagBooks,
  loadTagBooks,
  recordAuthorScrapeFailure,
  clearAuthorScrapeFailure,
  strikeWeight,
  isRetiredAuthor,
  AUTHOR_FAIL_LIMIT,
  upsertAuthorById,
  loadAuthorScrapeFailure,
  loadScrapeFailures,
  loadStrikeMap,
  upsertGenres,
  loadGenres,
  countGenres,
  replaceGenreTagXref,
  loadGenreTagXref,
  loadXrefTagMap,
  upsertGenreTagXref,
  persistShelfPageCount,
  getKnownShelfPages,
  loadTagStats,
  backfillTagPageEstimates,
  upsertListScrape,
  loadListScrape,
  upsertListTags,
  loadListTags,
  recordListTagMembership,
  recordListTagWalkHistory,
  loadListTagWalkHistory,
  loadWalkedTagNames,
  countListTagWalks,
  loadWalkTagStats,
  mergeBooksFromAuthorPage,
  upsertListMeta,
  loadListMeta
} from './storage.ts';
import type { AuthorCacheEntry, CachedBook } from './storage.ts';

const DB_FILE = process.env.GOODREADS_DB_PATH!;

afterAll(() => {
  closeDb();
  delete process.env.GOODREADS_DB_PATH;
  for (const suffix of ['', '-wal', '-shm']) {
    fs.removeSync(DB_FILE + suffix);
  }
});

const makeEntry = (overrides: Partial<AuthorCacheEntry> = {}): AuthorCacheEntry => ({
  id: '111',
  slug: '111.Test_Author',
  lastSeen: '2026-08-01T00:00:00.000Z',
  averageRating: '4.50',
  numRatings: '1,000',
  numReviews: '100',
  numShelves: '2,000',
  ...overrides,
});

const makeBook = (overrides: Partial<CachedBook> = {}): CachedBook => ({
  id: '9001',
  title: 'Test Book',
  author: 'Test Author',
  ratings: '5,000',
  published: '2020',
  lastUpdated: '2026-08-01T00:00:00.000Z',
  ...overrides,
});

describe('updateAuthorStats (pure)', () => {
  it('rejects regressions in ratings or reviews', () => {
    const entry = makeEntry();
    expect(updateAuthorStats(entry, { numRatings: '999', numReviews: '100' })).toBe(false);
    expect(updateAuthorStats(entry, { numRatings: '1,000', numReviews: '99' })).toBe(false);
    expect(entry.numRatings).toBe('1,000');
    expect(entry.lastSeen).toBe('2026-08-01T00:00:00.000Z');
  });

  it('applies growth and bumps lastSeen', () => {
    const entry = makeEntry({ averageRating: '4.50' });
    const changed = updateAuthorStats(entry, {
      averageRating: '4.72',
      numRatings: '1,234',
      numReviews: '120',
      numShelves: '2,500',
    });
    expect(changed).toBe(true);
    expect(entry.averageRating).toBe('4.72');
    expect(entry.numRatings).toBe('1,234');
    expect(entry.lastSeen).not.toBe('2026-08-01T00:00:00.000Z');
  });

  it('returns false when nothing differs', () => {
    const entry = makeEntry();
    expect(updateAuthorStats(entry, {
      averageRating: '4.50', numRatings: '1,000', numReviews: '100', numShelves: '2,000',
    })).toBe(false);
  });

  it('computes per-day ratings growth on a later scrape', () => {
    const entry = makeEntry();
    const changed = updateAuthorStats(entry, { numRatings: '1,234', numReviews: '120' });
    expect(changed).toBe(true);
    // Made baseline on 2026-08-01 (a real prior capture), so the rate is
    // Δratings / calendar days since lastSeen, rounded to 2 decimals.
    const elapsedDays = (Date.now() - Date.parse('2026-08-01T00:00:00.000Z')) / 86400000;
    expect(entry.ratingsRate).toBeCloseTo((1234 - 1000) / elapsedDays, 2);
    expect(entry.lastSeen).not.toBe('2026-08-01T00:00:00.000Z');
  });

  it('first stats scrape of a minted author sets a baseline only (no rate)', () => {
    // Minted by a book/list walk: no stats captured yet (numRatings undefined).
    const entry = makeEntry({ numRatings: undefined, averageRating: undefined });
    const changed = updateAuthorStats(entry, { averageRating: '4.2', numRatings: '5,000', numReviews: '500' });
    expect(changed).toBe(true);
    expect(entry.numRatings).toBe('5,000');
    expect(entry.ratingsRate).toBeUndefined();
  });

  it('keeps the prior rate when the observation window is too short', () => {
    const entry = makeEntry({ ratingsRate: 7.5, lastSeen: new Date().toISOString() });
    const changed = updateAuthorStats(entry, { numRatings: '1,050', numReviews: '120' });
    expect(changed).toBe(true);
    expect(entry.ratingsRate).toBe(7.5);
  });

  it('a no-op scrape keeps the existing rate', () => {
    const entry = makeEntry({ ratingsRate: 42.5 });
    expect(updateAuthorStats(entry, {
      averageRating: '4.50', numRatings: '1,000', numReviews: '100', numShelves: '2,000',
    })).toBe(false);
    expect(entry.ratingsRate).toBe(42.5);
  });
});

describe('author rows', () => {
  it('round-trips upsertAuthor -> getAuthor with comma strings normalized to integers', () => {
    upsertAuthor('Round Trip Author', makeEntry({ id: '222', slug: '222.Round_Trip_Author' }));
    const got = getAuthor('Round Trip Author')!;
    expect(got).toBeDefined();
    expect(got.id).toBe('222');
    expect(got.slug).toBe('222.Round_Trip_Author');
    expect(got.averageRating).toBe('4.5');
    expect(got.numRatings).toBe('1000');
    expect(got.numReviews).toBe('100');
    expect(got.numShelves).toBe('2000');
  });

  it('upsert on the same name overwrites all columns', () => {
    upsertAuthor('Overwrite Author', makeEntry({ id: '333', slug: '333.Overwrite_Author', numRatings: '10' }));
    upsertAuthor('Overwrite Author', makeEntry({ id: '333', slug: '333.Overwrite_Author', numRatings: '20' }));
    expect(getAuthor('Overwrite Author')!.numRatings).toBe('20');
  });

  it('never lowers author rating/review/shelf counts on upsert (bare upserts must not zero)', () => {
    upsertAuthor('Monotonic Author', makeEntry({ id: '334', slug: '334.Monotonic_Author', averageRating: '4.50', numRatings: '34000000', numReviews: '1000000', numShelves: '2000000' }));
    // A provenance/slug-only upsert (missing stats bind as 0) must not wipe.
    upsertAuthor('Monotonic Author', { id: '334', slug: '334.Monotonic_Author', lastSeen: '2026-09-01T00:00:00.000Z', source: 'browser_book_scrape' } as any);
    const got = getAuthor('Monotonic Author')!;
    expect(got.averageRating).toBe('4.5');
    expect(got.numRatings).toBe('34000000');
    expect(got.numReviews).toBe('1000000');
    expect(got.numShelves).toBe('2000000');
    // But a real increase still applies.
    upsertAuthor('Monotonic Author', makeEntry({ id: '334', slug: '334.Monotonic_Author', averageRating: '4.60', numRatings: '35000000', numReviews: '1100000', numShelves: '2100000' }));
    const up = getAuthor('Monotonic Author')!;
    expect(up.numRatings).toBe('35000000');
    expect(up.numReviews).toBe('1100000');
  });

  it('first_seen defaults to lastSeen on insert and is preserved on update', () => {
    upsertAuthor('First Seen Author', makeEntry({
      id: '555', slug: '555.First_Seen', lastSeen: '2026-08-01T00:00:00.000Z',
    }));
    expect(getAuthor('First Seen Author')!.firstSeen).toBe('2026-08-01T00:00:00.000Z');
    upsertAuthor('First Seen Author', makeEntry({
      id: '555', slug: '555.First_Seen', lastSeen: '2026-08-20T00:00:00.000Z',
    }));
    const seen = getAuthor('First Seen Author')!;
    expect(seen.lastSeen).toBe('2026-08-20T00:00:00.000Z');
    expect(seen.firstSeen).toBe('2026-08-01T00:00:00.000Z');
  });

  it('explicit firstSeen is honored on first insert', () => {
    upsertAuthor('Explicit First Seen', makeEntry({
      id: '557', slug: '557.Explicit_First_Seen', lastSeen: '2026-08-20T00:00:00.000Z', firstSeen: '2026-07-01T00:00:00.000Z',
    }));
    expect(getAuthor('Explicit First Seen')!.firstSeen).toBe('2026-07-01T00:00:00.000Z');
  });

  it('upsertAuthorById keeps real provenance and replaces unknown', () => {
    upsertAuthorById('900', makeEntry({ id: '900', name: 'Source Keep', slug: '900.Source_Keep', source: 'author_mint' }));
    upsertAuthorById('900', makeEntry({ id: '900', name: 'Source Keep', slug: '900.Source_Keep', source: 'author_rescan' }));
    expect(getAuthor('Source Keep')!.source).toBe('author_mint');

    upsertAuthorById('901', makeEntry({ id: '901', name: 'Unknown Source', slug: '901.Unknown_Source', source: 'unknown' }));
    upsertAuthorById('901', makeEntry({ id: '901', name: 'Unknown Source', slug: '901.Unknown_Source', source: 'author_page_lookup' }));
    expect(getAuthor('Unknown Source')!.source).toBe('author_page_lookup');
  });

  it('getAuthor returns undefined for unknown names', () => {
    expect(getAuthor('Nobody Knows Me')).toBeUndefined();
  });

  it('findAuthorBySlug picks the most recently seen row for a shared slug', () => {
    upsertAuthor('Kafka Old', makeEntry({
      id: '444', slug: '444.Shared_Slug', lastSeen: '2026-06-14T17:00:00.000Z', numRatings: '1',
    }));
    upsertAuthor('Kafka New', makeEntry({
      id: '444', slug: '444.Shared_Slug', lastSeen: '2026-08-22T15:00:00.000Z', numRatings: '2',
    }));
    const found = findAuthorBySlug('444.Shared_Slug')!;
    expect(found.key).toBe('Kafka New');
    expect(found.entry.numRatings).toBe('2');
    expect(findAuthorBySlug('missing.slug')).toBeUndefined();
  });

  it('loadAuthorCache returns every row keyed by id', () => {
    upsertAuthor('Cache Check A', makeEntry({ id: '666', slug: '666.Cache_Check_A' }));
    const cache = loadAuthorCache();
    expect(cache['666'].slug).toBe('666.Cache_Check_A');
    expect(cache['666'].name).toBe('Cache Check A');
    expect(cache['222']).toBeDefined();
  });
});

describe('syncAuthorsToCache seeding', () => {
  it('seeds authors from books, skipping unknowns and missing slugs', async () => {
    const cache = {};
    await syncAuthorsToCache([
      { author: 'Seeded Author', authorSlug: '777.Seeded_Author', authorId: '777' },
      { author: 'Unknown Author', authorSlug: '888.Unknown_Author' },
      { author: 'No Slug Author' },
      { author: '' },
    ], cache as any);
    expect(getAuthor('Seeded Author')!.slug).toBe('777.Seeded_Author');
    expect((cache as any)['777'].id).toBe('777');
    expect((cache as any)['777'].name).toBe('Seeded Author');
    expect(Object.keys(cache as any)).toEqual(['777']);
  });

  it('records the discovery source on new authors', async () => {
    await syncAuthorsToCache([
      { author: 'Sourced Author', authorSlug: '778.Sourced_Author', authorId: '778' },
    ], {} as any, 'tag_shelf');
    expect(getAuthor('Sourced Author')!.source).toBe('tag_shelf');
  });

  it('never overwrites an existing source, but fills a blank one', async () => {
    const insert = getDb().prepare(
      'INSERT INTO authors (id, name, slug, last_seen, source) VALUES (?, ?, ?, ?, ?)'
    );
    insert.run('779', 'Already Sourced', '779.Already_Sourced', '2026-01-01', 'first_source');
    insert.run('780', 'Blank Sourced', '780.Blank_Sourced', '2026-01-01', null);
    insert.run('781', 'Unknown Sourced', '781.Unknown_Sourced', '2026-01-01', 'unknown');

    await syncAuthorsToCache([
      { author: 'Already Sourced', authorSlug: '779.Already_Sourced', authorId: '779' },
      { author: 'Blank Sourced', authorSlug: '780.Blank_Sourced', authorId: '780' },
      { author: 'Unknown Sourced', authorSlug: '781.Unknown_Sourced', authorId: '781' },
    ], {} as any, 'second_source');

    expect(getAuthor('Already Sourced')!.source).toBe('first_source');
    expect(getAuthor('Blank Sourced')!.source).toBe('second_source');
    expect(getAuthor('Unknown Sourced')!.source).toBe('second_source');
  });

  it('leaves existing entries alone when the slug matches, re-seeds when it changes', async () => {
    upsertAuthor('Slug Shift', makeEntry({ id: '999', slug: '999.Old_Slug', numRatings: '50' }));
    const cache = { '999': makeEntry({ id: '999', slug: '999.Old_Slug', numRatings: '50' }) };
    await syncAuthorsToCache([
      { author: 'Slug Shift', authorSlug: '999.Old_Slug' },
      { author: 'Slug Shift', authorSlug: '999.New_Slug', authorId: '999' },
    ], cache);
    const after = getAuthor('Slug Shift')!;
    expect(after.slug).toBe('999.New_Slug');
    // Re-seeding updates identity columns only — previously scraped stats survive.
    expect(after.numRatings).toBe('50');
  });
});

describe('book rows', () => {
  it('round-trips every column through upsertBook -> getBook', () => {
    upsertBook(makeBook({
      id: '9002',
      authorId: '555',
      avgRating: '4.61',
      pages: '384',
      seriesPos: 3,
      genres: ['Fantasy', 'Epic'],
      tags: { 'science-fiction': 12 },
      requiresAuth: true,
      isBad: false,
      failCount: 2,
      firstSeen: '2026-05-01T00:00:00.000Z',
    }));
    const got = getBook('9002')!;
    expect(got.title).toBe('Test Book');
    expect(got.authorId).toBe('555');
    expect(got.ratings).toBe('5000');
    expect(got.avgRating).toBe('4.61');
    expect(got.published).toBe('2020');
    expect(got.pages).toBe('384');
    expect(got.seriesPos).toBe(3);
    expect(got.genres).toEqual(['Fantasy', 'Epic']);
    expect(got.tags).toEqual({ 'science-fiction': 12 });
    expect(got.requiresAuth).toBe(true);
    expect(got.isBad).toBe(false);
    expect(got.failCount).toBe(2);
    expect(got.firstSeen).toBe('2026-05-01T00:00:00.000Z');
  });

  it('first_seen defaults to lastUpdated on insert and is preserved on update', () => {
    upsertBook(makeBook({ id: '9300', lastUpdated: '2026-08-01T00:00:00.000Z' }));
    expect(getBook('9300')!.firstSeen).toBe('2026-08-01T00:00:00.000Z');
    upsertBook(makeBook({ id: '9300', lastUpdated: '2026-08-20T00:00:00.000Z' }));
    const got = getBook('9300')!;
    expect(got.lastUpdated).toBe('2026-08-20T00:00:00.000Z');
    expect(got.firstSeen).toBe('2026-08-01T00:00:00.000Z');
  });

  it('explicit firstSeen is honored on first insert and kept on update', () => {
    upsertBook(makeBook({ id: '9301', lastUpdated: '2026-08-20T00:00:00.000Z', firstSeen: '2026-07-01T00:00:00.000Z' }));
    expect(getBook('9301')!.firstSeen).toBe('2026-07-01T00:00:00.000Z');
    upsertBook(makeBook({ id: '9301', lastUpdated: '2026-08-25T00:00:00.000Z', firstSeen: '2026-07-02T00:00:00.000Z' }));
    expect(getBook('9301')!.firstSeen).toBe('2026-07-01T00:00:00.000Z');
  });

  it('upsertBook writes exactly what it is given — omitted columns are cleared', () => {
    upsertBook(makeBook({ id: '9003', genres: ['Fantasy'], failCount: 4 }));
    upsertBook(makeBook({ id: '9003' }));
    const got = getBook('9003')!;
    expect(got.genres).toBeUndefined();
    expect(got.failCount).toBeUndefined();
  });

  it('getBook and loadBookCache agree, and unknown ids are undefined', () => {
    expect(getBook('does-not-exist')).toBeUndefined();
    upsertBook(makeBook({ id: '9004' }));
    expect(loadBookCache()['9004'].title).toBe('Test Book');
  });

  it('deleteBook removes once then reports false', () => {
    upsertBook(makeBook({ id: '9005' }));
    expect(deleteBook('9005')).toBe(true);
    expect(getBook('9005')).toBeUndefined();
    expect(deleteBook('9005')).toBe(false);
  });
});

describe('iterateBooks (optional minRatings SQL prefilter)', () => {
  // Unique ids so assertions stay valid regardless of rows left by other
  // describes in this shared temp DB.
  it('streams every book when no minRatings is given', () => {
    upsertBook(makeBook({ id: 'ib-low', ratings: '10' }));
    upsertBook(makeBook({ id: 'ib-high', ratings: '5,000' }));
    const ids = [...iterateBooks()].map(b => b.id);
    expect(ids).toContain('ib-low');
    expect(ids).toContain('ib-high');
  });

  it('pushes minRatings>0 into SQL, returning only the matching slice', () => {
    upsertBook(makeBook({ id: 'ib-low', ratings: '10' }));
    upsertBook(makeBook({ id: 'ib-high', ratings: '5,000' }));
    const ids = [...iterateBooks({ minRatings: 1000 })].map(b => b.id);
    expect(ids).toContain('ib-high');
    expect(ids).not.toContain('ib-low');
  });

  it('treats minRatings 0 as no filter (zero-rating rows still stream)', () => {
    upsertBook(makeBook({ id: 'ib-zero', ratings: '0' }));
    expect([...iterateBooks({ minRatings: 0 })].map(b => b.id)).toContain('ib-zero');
  });
});

describe('tag_books upsert / lookup', () => {
  it('inserts rows keyed by (tag, book) with position + timestamp', () => {
    upsertTagBooks('graphic-novels', [
      { id: '1001', position: 1, shelved: 841 },
      { id: '1002', position: 2, shelved: 500 },
      { id: '1003', position: 3 },
    ]);
    const rows = loadTagBooks('graphic-novels');
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ tagName: 'graphic-novels', bookId: '1001', position: 1, shelved: 841 });
    expect(rows[0].harvestedAt).toBeTruthy();
    expect(rows[1].shelved).toBe(500);
    expect(rows[2].shelved).toBeUndefined();
    expect(rows.map(r => r.bookId)).toEqual(['1001', '1002', '1003']);
  });

  it('upsert on the same (tag, book) refreshes position and shelved instead of duplicating', () => {
    upsertTagBooks('graphic-novels-pos-refresh', [{ id: '1001', position: 1, shelved: 100 }]);
    upsertTagBooks('graphic-novels-pos-refresh', [{ id: '1001', position: 991, shelved: 841 }]);
    upsertTagBooks('graphic-novels-pos-refresh', [{ id: '1002', position: 992 }]);
    const rows = loadTagBooks('graphic-novels-pos-refresh');
    expect(rows).toHaveLength(2);
    const moved = rows.find(r => r.bookId === '1001')!;
    expect(moved.position).toBe(991);
    expect(moved.shelved).toBe(841);
  });

  it('keeps distinct rows when different books share the same position', () => {
    upsertTagBooks('graphic-novels-shared-pos', [{ id: '2001', position: 1250 }]);
    upsertTagBooks('graphic-novels-shared-pos', [{ id: '2002', position: 1250 }]);
    const rows = loadTagBooks('graphic-novels-shared-pos');
    expect(rows.filter(r => r.position === 1250)).toHaveLength(2);
  });

  it('holds multiple tags independently and supports per-book lookup', () => {
    upsertTagBooks('graphic-novels', [{ id: '3001', position: 5 }]);
    upsertTagBooks('manga', [{ id: '3001', position: 9 }]);
    upsertTagBooks('manga', [{ id: '3002', position: 1 }]);
    expect(loadTagBooks('manga')).toHaveLength(2);
    const byBook = loadTagBooks(undefined, '3001');
    expect(byBook.map(r => r.tagName).sort()).toEqual(['graphic-novels', 'manga']);
  });

  it('is a no-op for an empty book list', () => {
    upsertTagBooks('fantasy', []);
    expect(loadTagBooks('fantasy')).toHaveLength(0);
  });
});

describe('syncBooksToCache merge semantics', () => {
  it('conflict-upgrades ratings without wiping genres/tags/auth flags/failCount', async () => {
    upsertBook(makeBook({
      id: '9100',
      ratings: '1,000',
      genres: ['Fantasy'],
      tags: { 'epic': 7 },
      requiresAuth: true,
      isBad: true,
      failCount: 3,
      seriesPos: 2,
    }));
    await syncBooksToCache([makeBook({ id: '9100', ratings: '1,200' })], {});
    const got = getBook('9100')!;
    expect(got.ratings).toBe('1200');
    expect(got.genres).toEqual(['Fantasy']);
    expect(got.tags).toEqual({ 'epic': 7 });
    expect(got.requiresAuth).toBe(true);
    expect(got.isBad).toBe(true);
    expect(got.failCount).toBe(3);
    expect(got.seriesPos).toBe(2);
  });

  it('never regresses ratings from a stale snapshot', async () => {
    upsertBook(makeBook({ id: '9101', ratings: '9,999' }));
    await syncBooksToCache([makeBook({ id: '9101', ratings: '10' })], {});
    expect(getBook('9101')!.ratings).toBe('9999');
  });

  it('keeps the existing real title when the incoming one is Unknown', async () => {
    upsertBook(makeBook({ id: '9102', title: 'Real Title' }));
    await syncBooksToCache([makeBook({ id: '9102', title: 'Unknown', author: 'Unknown' })], {});
    const got = getBook('9102')!;
    expect(got.title).toBe('Real Title');
    expect(got.author).toBe('Test Author');
  });

  it('inserts brand-new books into the database and seeds the caller cache', async () => {
    const cache = {};
    await syncBooksToCache([makeBook({ id: '9103', tagCount: 5 })], cache as any);
    expect(getBook('9103')).toBeDefined();
    expect((cache as any)['9103'].tags).toEqual({});
  });

  it('reports inserted vs updated counts', async () => {
    upsertBook(makeBook({ id: '9104', ratings: '100' }));
    const first = await syncBooksToCache([
      makeBook({ id: '9105', ratings: '50' }),
      makeBook({ id: '9106', ratings: '60' }),
    ], {});
    expect(first).toEqual({ inserted: 2, updated: 0 });
    const second = await syncBooksToCache([
      makeBook({ id: '9105', ratings: '500' }),
      makeBook({ id: '9106', ratings: '40' }),
    ], {});
    expect(second).toEqual({ inserted: 0, updated: 1 });
  });

  it('writes avg_rating 0 for books with zero ratings and no avg scraped', async () => {
    await syncBooksToCache([makeBook({ id: '9107', ratings: '0' })], {});
    expect(getBook('9107')!.avgRating).toBe('0');
  });

  it('keeps avg_rating NULL for rated books with no avg scraped (detectable gap)', async () => {
    await syncBooksToCache([makeBook({ id: '9108', ratings: '5,000' })], {});
    expect(getBook('9108')!.avgRating).toBeUndefined();
  });

  it('normalizes avg_rating to 0 on the author-page merge update path', async () => {
    // Seed a legacy NULL row directly, bypassing bindBook's normalization.
    getDb().prepare(
      `INSERT INTO books (id, title, author, ratings, avg_rating, last_updated, first_seen)
       VALUES ('9109', 'Unknown', 'Test Author', 0, NULL, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`
    ).run();
    mergeBooksFromAuthorPage([{ id: '9109', title: 'New Title', author: 'Test Author' }]);
    const got = getBook('9109')!;
    expect(got.title).toBe('New Title');
    expect(got.avgRating).toBe('0');
  });
});

describe('author-page merge mints credited authors', () => {
  it('inserts an authors row for every credited author, not just the page owner', () => {
    mergeBooksFromAuthorPage([{
      id: '9201',
      title: 'Black House',
      author: 'Stephen KingPeter Straub',
      authorId: '77001',
      credits: [
        { id: '77001', name: 'Stephen King', slug: '77001.Stephen_King' },
        { id: '77002', name: 'Peter Straub', slug: '77002.Peter_Straub' },
      ],
    }]);
    expect(getAuthorById('77001')!.slug).toBe('77001.Stephen_King');
    expect(getAuthorById('77002')!.name).toBe('Peter Straub');
    expect(getAuthorById('77002')!.slug).toBe('77002.Peter_Straub');
  });

  it('never overwrites an existing author name or stats while minting credits', () => {
    upsertAuthorById('77003', makeEntry({
      id: '77003',
      name: 'Canonical Name',
      slug: '77003.Canonical_Name',
      numRatings: '500',
    }));
    mergeBooksFromAuthorPage([{
      id: '9202',
      title: 'Some Book',
      author: 'Canonical Name',
      authorId: '77003',
      credits: [{ id: '77003', name: 'Stale Name', slug: '77003.Stale_Slug' }],
    }]);
    const author = getAuthorById('77003')!;
    expect(author.name).toBe('Canonical Name');
    expect(author.numRatings).toBe('500');
  });
});

describe('state and config', () => {
  it('saveState -> loadState round-trips lists with all fields', () => {
    saveState({
      userId: '12345',
      lists: {
        '100': { title: 'Best of 2020', lastCount: 42, seenBookIds: ['1', '2'], ingested: true, discoveryPage: 3, url: 'https://example.com/list' },
        '200': { title: 'To Ingest', lastCount: 0, seenBookIds: [] },
      },
    });
    const state = loadState();
    expect(state.userId).toBe('12345');
    expect(state.lists['100']).toEqual({
      title: 'Best of 2020', lastCount: 42, seenBookIds: ['1', '2'], ingested: true, discoveryPage: 3, url: 'https://example.com/list',
    });
    expect(state.lists['200'].ingested).toBe(false);
    expect(state.lists['200'].discoveryPage).toBeUndefined();
  });

  it('saveState replaces the previous list set entirely', () => {
    saveState({ userId: '1', lists: { '300': { title: 'Gone Soon', lastCount: 1, seenBookIds: [] } } });
    saveState({ userId: '1', lists: { '301': { title: 'Stays', lastCount: 2, seenBookIds: [] } } });
    const state = loadState();
    expect(state.lists['300']).toBeUndefined();
    expect(state.lists['301'].title).toBe('Stays');
  });

  it('loadConfig returns the stored cookie and empty when absent', () => {
    expect(loadConfig()).toEqual({});
    getDb().prepare(`INSERT INTO config (key, value) VALUES ('cookie', 'test-cookie') ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run();
    expect(loadConfig()).toEqual({ cookie: 'test-cookie' });
  });
});

describe('author scrape-failure tracking', () => {
  it('records a failure, increments the count across calls, and loads it back', () => {
    clearAuthorScrapeFailure('51912681');
    expect(loadAuthorScrapeFailure('51912681')).toBeUndefined();

    recordAuthorScrapeFailure('51912681', 'ERR_BAD_REQUEST');
    recordAuthorScrapeFailure('51912681', 'ERR_BAD_REQUEST');

    const fail = loadAuthorScrapeFailure('51912681');
    expect(fail?.authorId).toBe('51912681');
    expect(fail?.failCount).toBe(2);
    expect(fail?.lastError).toBe('ERR_BAD_REQUEST');
    expect(fail?.firstSeen).toBeTruthy();
    expect(fail?.lastSeen).toBeTruthy();
  });

  // A 404/410 is a durable "no such author" from Goodreads, so it retires a dead
  // id in two attempts instead of five round trips. The long tail is mostly
  // these, and each wasted attempt costs a real request plus the inter-author delay.
  it('weights a hard 404/410 as three strikes, retiring the author in two attempts', () => {
    clearAuthorScrapeFailure('w404');
    recordAuthorScrapeFailure('w404', 'HTTP 404 ERR_BAD_REQUEST');
    expect(loadAuthorScrapeFailure('w404')?.failCount).toBe(3);
    recordAuthorScrapeFailure('w404', 'HTTP 404 ERR_BAD_REQUEST');
    expect(loadAuthorScrapeFailure('w404')?.failCount).toBe(AUTHOR_FAIL_LIMIT);
  });

  // axios labels EVERY 4xx `ERR_BAD_REQUEST`, so a 403 that is really a block
  // must not inherit the 404 weight and get retired for the wrong reason.
  it('does not triple-strike a 403 or a 429', () => {
    expect(strikeWeight('HTTP 403 ERR_BAD_REQUEST')).toBe(1);
    expect(strikeWeight('HTTP 429')).toBe(1);
    expect(strikeWeight('HTTP 500')).toBe(1);
    expect(strikeWeight('no_stats_line')).toBe(1);
    expect(strikeWeight('SQLITE_BUSY')).toBe(1);
  });

  it('strikeWeight recognises bare and prefixed 404/410 forms', () => {
    expect(strikeWeight('HTTP 404')).toBe(3);
    expect(strikeWeight('HTTP 410')).toBe(3);
    expect(strikeWeight('404 ERR_BAD_REQUEST')).toBe(3);
  });

  // The "6/5" readout: fail_count used to grow past the limit, which is never
  // information — an author at the limit is already skipped. MIN() bounds it.
  it('saturates fail_count at AUTHOR_FAIL_LIMIT so it can never exceed the limit', () => {
    clearAuthorScrapeFailure('sat');
    for (let i = 0; i < 20; i++) recordAuthorScrapeFailure('sat', 'no_stats_line');
    expect(loadAuthorScrapeFailure('sat')?.failCount).toBe(AUTHOR_FAIL_LIMIT);

    clearAuthorScrapeFailure('sat404');
    for (let i = 0; i < 10; i++) recordAuthorScrapeFailure('sat404', 'HTTP 404 ERR_BAD_REQUEST');
    expect(loadAuthorScrapeFailure('sat404')?.failCount).toBe(AUTHOR_FAIL_LIMIT);
  });

  // The run-start snapshot goes stale under any concurrent writer (another
  // sweep, a ledger migration, a manual bump). Trusting it blindly is how a
  // 5-strike author got scraped and printed "6/5", so the check is now an
  // unconditional live read.
  it('isRetiredAuthor reads the live ledger, not a stale snapshot', () => {
    clearAuthorScrapeFailure('ret');
    expect(isRetiredAuthor('ret')).toBe(false);   // never failed → not retired
    expect(isRetiredAuthor('nope')).toBe(false);  // no ledger row at all

    recordAuthorScrapeFailure('ret', 'no_stats_line');
    expect(isRetiredAuthor('ret')).toBe(false);

    recordAuthorScrapeFailure('ret', 'HTTP 404 ERR_BAD_REQUEST'); // +3 → 4, still live
    expect(loadAuthorScrapeFailure('ret')?.failCount).toBe(4);
    expect(isRetiredAuthor('ret')).toBe(false);

    recordAuthorScrapeFailure('ret', 'no_stats_line'); // +1 → 5, retired
    expect(isRetiredAuthor('ret')).toBe(true);

    // Over the limit (legacy rows at 6/8 from the old migration): still retired.
    getDb().prepare('UPDATE author_scrape_failures SET fail_count = 8 WHERE author_id = ?').run('ret');
    expect(isRetiredAuthor('ret')).toBe(true);

    // One strike short is NOT retired.
    clearAuthorScrapeFailure('nearly');
    for (let i = 0; i < AUTHOR_FAIL_LIMIT - 1; i++) recordAuthorScrapeFailure('nearly', 'no_stats_line');
    expect(isRetiredAuthor('nearly')).toBe(false);
    recordAuthorScrapeFailure('nearly', 'no_stats_line');
    expect(isRetiredAuthor('nearly')).toBe(true);
  });

  it('clearAuthorScrapeFailure removes the record', () => {
    recordAuthorScrapeFailure('55', 'boom');
    expect(loadAuthorScrapeFailure('55')?.failCount).toBe(1);
    clearAuthorScrapeFailure('55');
    expect(loadAuthorScrapeFailure('55')).toBeUndefined();
  });

  it('loadScrapeFailures returns all tracked ids with their count', () => {
    clearAuthorScrapeFailure('111');
    clearAuthorScrapeFailure('222');
    recordAuthorScrapeFailure('111', 'e1');
    recordAuthorScrapeFailure('222', 'e2');
    recordAuthorScrapeFailure('222', 'e2b');

    const all = loadScrapeFailures();
    const byId = Object.fromEntries(all.map(f => [f.authorId, f.failCount]));
    expect(byId['111']).toBe(1);
    expect(byId['222']).toBe(2);
  });

  // Regression guard: §4 pointed the sweeps' candidate filter at
  // author_scrape_failures alone while authors.fail_count still existed. The two
  // ledgers barely overlap (live DB: 569 ids legacy-only, 721 ledger-only), so
  // every author the legacy counter had already retired at the threshold was
  // silently re-admitted — 519 never-crawled authors, and a --sortBy topRatings
  // queue that GREW (235,645 -> 235,907) instead of shrinking.
  it('loadStrikeMap unions the legacy authors.fail_count with the ledger', () => {
    const db = getDb();
    const hasLegacy = (db.prepare('PRAGMA table_info(authors)').all() as any[]).some((c) => c.name === 'fail_count');

    // Legacy-only author: known to the old counter, absent from the ledger.
    const legacyOnly = '900001';
    clearAuthorScrapeFailure(legacyOnly);
    db.prepare('INSERT INTO authors (id, name, slug, last_seen) VALUES (?,?,?,?)').run(legacyOnly, 'L', `${legacyOnly}.L`, '2026-01-01');
    if (hasLegacy) db.prepare('UPDATE authors SET fail_count = 4 WHERE id = ?').run(legacyOnly);

    // Ledger-only author.
    const ledgerOnly = '900002';
    clearAuthorScrapeFailure(ledgerOnly);
    db.prepare('INSERT INTO authors (id, name, slug, last_seen) VALUES (?,?,?,?)').run(ledgerOnly, 'L2', `${ledgerOnly}.L2`, '2026-01-01');
    recordAuthorScrapeFailure(ledgerOnly, 'e1');
    recordAuthorScrapeFailure(ledgerOnly, 'e1');
    recordAuthorScrapeFailure(ledgerOnly, 'e1');

    const map = loadStrikeMap();
    if (hasLegacy) {
      // The regression: filtering on the ledger alone returned 0 here and let an
      // already-exhausted author back into the crawl queue.
      expect(map.get(legacyOnly)).toBe(4);
    }
    expect(map.get(ledgerOnly)).toBe(3);

    // max(), not overwrite — an author at 1 in one ledger and 4 in the other
    // must be treated as 4.
    if (hasLegacy) {
      clearAuthorScrapeFailure(legacyOnly);
      recordAuthorScrapeFailure(legacyOnly, 'e1');
      expect(loadStrikeMap().get(legacyOnly)).toBe(4);
    }

    db.prepare('DELETE FROM authors WHERE id IN (?,?)').run(legacyOnly, ledgerOnly);
    clearAuthorScrapeFailure(ledgerOnly);
    clearAuthorScrapeFailure(legacyOnly);
  });
});

describe('genre catalog tracking', () => {
  const clear = () => getDb().prepare(`DELETE FROM genres WHERE name IN ('scifi', 'scifi-2')`).run();
  beforeEach(() => clear());

  it('upsertGenres inserts new rows with first_seen + last_updated', () => {
    const { inserted, updated } = upsertGenres([{ name: 'scifi', memberCount: 123 }]);
    expect(inserted).toBe(1);
    expect(updated).toBe(0);

    const g = loadGenres().find(x => x.name === 'scifi')!;
    expect(g.memberCount).toBe(123);
    expect(g.firstSeen).toBeTruthy();
    expect(g.lastUpdated).toBeTruthy();
    expect(g.lastUpdated).toBe(g.firstSeen); // first insert sets both to now
  });

  it('re-upsert refreshes last_updated and member_count but keeps first_seen', async () => {
    upsertGenres([{ name: 'scifi', memberCount: 100 }]);
    const before = loadGenres().find(x => x.name === 'scifi')!;
    await new Promise(r => setTimeout(r, 5));

    const { inserted, updated } = upsertGenres([{ name: 'scifi', memberCount: 999 }]);
    expect(inserted).toBe(0);
    expect(updated).toBe(1);

    const after = loadGenres().find(x => x.name === 'scifi')!;
    expect(after.memberCount).toBe(999);
    expect(after.firstSeen).toBe(before.firstSeen);
    expect(after.lastUpdated >= before.lastUpdated).toBe(true);
  });

  it('countGenres reflects the number of distinct genres', () => {
    upsertGenres([{ name: 'scifi', memberCount: 1 }, { name: 'scifi-2', memberCount: 2 }]);
    expect(countGenres()).toBe(2);
  });
});

describe('genre_tag_xref', () => {
  const clear = () => getDb().prepare(`DELETE FROM genre_tag_xref WHERE genre_name IN ('science-fiction', 'non-fiction')`).run();
  beforeEach(() => clear());

  it('replaceGenreTagXref inserts the mapping rows', () => {
    const r = replaceGenreTagXref('science-fiction', [
      { tagName: 'sf', kind: 'cognate' },
      { tagName: 'sci-fi', kind: 'cognate' },
      { tagName: 'science-fiction', kind: 'cognate' },
    ]);
    expect(r.added).toBe(3);

    const rows = loadGenreTagXref().filter(x => x.genreName === 'science-fiction');
    expect(rows.map(x => x.tagName).sort()).toEqual(['sci-fi', 'science-fiction', 'sf']);
    expect(rows.every(x => x.kind === 'cognate')).toBe(true);
  });

  it('re-running with the same set is idempotent (no adds/removes)', () => {
    replaceGenreTagXref('non-fiction', [{ tagName: 'nonfiction', kind: 'cognate' }]);
    const r = replaceGenreTagXref('non-fiction', [{ tagName: 'nonfiction', kind: 'cognate' }]);
    expect(r.added).toBe(0);
    expect(r.removed).toBe(0);
  });

  it('removes a stale alias no longer in the set', () => {
    replaceGenreTagXref('science-fiction', [
      { tagName: 'sf', kind: 'cognate' },
      { tagName: 'scifi', kind: 'cognate' },
    ]);
    const r = replaceGenreTagXref('science-fiction', [
      { tagName: 'sf', kind: 'cognate' },
    ]);
    expect(r.removed).toBe(1);
    expect(loadGenreTagXref().filter(x => x.genreName === 'science-fiction').map(x => x.tagName)).toEqual(['sf']);
  });

  it('loads xref map with each tag mapped to its canonical genre', () => {
    replaceGenreTagXref('science-fiction', [
      { tagName: 'sf', kind: 'cognate' },
      { tagName: 'scifi', kind: 'cognate' },
    ]);
    const map = loadXrefTagMap();
    expect(map.get('sf')).toBe('science-fiction');
    expect(map.get('scifi')).toBe('science-fiction');
  });

  it('upsertGenreTagXref adds a row and preserves curated kinds over similarity', () => {
    expect(upsertGenreTagXref('audiobooks', 'audiobook', 'similarity')).toBe('added');
    // re-run is idempotent
    expect(upsertGenreTagXref('audiobooks', 'audiobook', 'similarity')).toBe('kept');
    // curated cognate wins: similarity cannot downgrade it
    expect(upsertGenreTagXref('audiobooks', 'audiobook', 'cognate')).toBe('updated');
    expect(upsertGenreTagXref('audiobooks', 'audiobook', 'similarity')).toBe('kept');
    expect(loadGenreTagXref().filter(x => x.genreName === 'audiobook' && x.tagName === 'audiobooks').map(x => x.kind)).toEqual(['cognate']);
  });

  it('replaceGenreTagXref does not delete machine-added similarity rows', () => {
    upsertGenreTagXref('kindle', 'ebooks', 'similarity');
    const r = replaceGenreTagXref('ebooks', [{ tagName: 'ebooks', kind: 'exact' }]);
    expect(r.removed).toBe(0);
    expect(loadGenreTagXref().some(x => x.genreName === 'ebooks' && x.tagName === 'kindle' && x.kind === 'similarity')).toBe(true);
  });
});

describe('tag shelf page stats', () => {
  const clear = () => getDb().prepare(`
    DELETE FROM tag_stats WHERE tag_name IN ('space-opera', 'short-tag', 'shorter-tag', 'capped-tag', 'mixed-tag')
  `).run();
  beforeEach(() => clear());

  it('persists and updates the measured last page', () => {
    expect(getKnownShelfPages('space-opera')).toBeNull();

    persistShelfPageCount('space-opera', 21);
    expect(getKnownShelfPages('space-opera')).toBe(21);
    expect(loadTagStats('space-opera')[0]).toMatchObject({
      tagName: 'space-opera',
      lastPageSeen: 21,
      estimatePage: null,
      estimateSource: null,
    });

    persistShelfPageCount('space-opera', 22);
    expect(getKnownShelfPages('space-opera')).toBe(22);
    expect(loadTagStats('space-opera').length).toBe(1);
  });

  it('backfills harvest-derived estimates for shelves at/below the 24-page scan', () => {
    upsertTagBooks('short-tag', Array.from({ length: 1200 }, (_, i) => ({ id: `s${i}`, position: i + 1, shelved: 5 })));
    upsertTagBooks('shorter-tag', Array.from({ length: 884 }, (_, i) => ({ id: `q${i}`, position: i + 1, shelved: 2 })));
    backfillTagPageEstimates();

    expect(getKnownShelfPages('short-tag')).toBe(24);
    expect(getKnownShelfPages('shorter-tag')).toBe(18);
    expect(loadTagStats('shorter-tag')[0].estimateSource).toBe('harvest-derived');
  });

  it('guesses from the genre member count for 25-page-capped shelves', () => {
    upsertGenres([{ name: 'capped-tag', memberCount: 59839 }]);
    upsertTagBooks('capped-tag', Array.from({ length: 1250 }, (_, i) => ({ id: `c${i}`, position: i + 1, shelved: 1 })));
    backfillTagPageEstimates();

    const row = loadTagStats('capped-tag')[0]!;
    expect(row.estimatePage).toBe(Math.ceil(59839 / 50));
    expect(row.estimateSource).toBe('member-count-guess');
  });

  it('keeps a measured last_page_seen and does not let a guess replace it', () => {
    upsertGenres([{ name: 'mixed-tag', memberCount: 5000 }]);
    upsertTagBooks('mixed-tag', Array.from({ length: 1250 }, (_, i) => ({ id: `m${i}`, position: i + 1, shelved: 1 })));
    persistShelfPageCount('mixed-tag', 18);
    backfillTagPageEstimates();

    const row = loadTagStats('mixed-tag')[0]!;
    expect(row.lastPageSeen).toBe(18);
    expect(row.estimatePage).toBe(Math.ceil(5000 / 50));
    expect(getKnownShelfPages('mixed-tag')).toBe(18);
  });
});

describe('list_scrapes', () => {
  const clear = () => getDb().prepare(`DELETE FROM list_scrapes WHERE list_id IN ('196307', '143500')`).run();
  beforeEach(() => clear());

  it('records a list scrape with first/last timestamps', () => {
    const t1 = '2026-09-01T00:00:00.000Z';
    const t2 = '2026-09-08T00:00:00.000Z';

    upsertListScrape('196307', 'Best Books of 2024', t1);
    let row = loadListScrape('196307')!;
    expect(row.listName).toBe('Best Books of 2024');
    expect(row.firstScraped).toBe(t1);
    expect(row.lastScraped).toBe(t1);

    upsertListScrape('196307', 'Best Books of 2024', t2);
    row = loadListScrape('196307')!;
    expect(row.firstScraped).toBe(t1);   // first scrape is kept
    expect(row.lastScraped).toBe(t2);     // last scrape advances
  });

  it('keeps the first known name when a later crawl has none', () => {
    upsertListScrape('143500', 'Best Books of the Decade 2020s', '2026-09-01T00:00:00.000Z');
    upsertListScrape('143500', null, '2026-09-08T00:00:00.000Z');
    const row = loadListScrape('143500')!;
    expect(row.listName).toBe('Best Books of the Decade 2020s');
  });

  it('increments num_scraped and tracks books in the last crawl', () => {
    const t1 = '2026-09-01T00:00:00.000Z';
    const t2 = '2026-09-08T00:00:00.000Z';
    upsertListScrape('196307', 'Best Books of 2024', t1, 42);
    let row = loadListScrape('196307')!;
    expect(row.numScraped).toBe(1);
    expect(row.numBooksScraped).toBe(42);

    upsertListScrape('196307', 'Best Books of 2024', t2, 0);
    row = loadListScrape('196307')!;
    expect(row.numScraped).toBe(2);
    expect(row.numBooksScraped).toBe(0); // 0 overwrites (gone list)

    upsertListScrape('196307', 'Best Books of 2024', '2026-09-09T00:00:00.000Z');
    row = loadListScrape('196307')!;
    expect(row.numScraped).toBe(3);
    expect(row.numBooksScraped).toBe(0); // null leaves the old book count
  });

  it('returns undefined for lists never scraped', () => {
    expect(loadListScrape('999999')).toBeUndefined();
  });
});

describe('unified list↔tag xref + walk history', () => {
  const clear = () => {
    getDb().exec('DELETE FROM list_tag_walk_history');
    getDb().exec('DELETE FROM list_tags WHERE from_directory = 1');
    getDb().exec('DELETE FROM list_tag_walks');
  };
  beforeEach(() => clear());

  it('recordListTagMembership flags each list as reached through the directory tag', () => {
    recordListTagMembership('2024', ['99001', '99002'], '2026-10-05T00:00:00.000Z');
    const rows = getDb().prepare(
      `SELECT list_id, from_sidebar, from_directory, first_seen, last_seen
       FROM list_tags WHERE from_directory = 1 ORDER BY list_id`,
    ).all() as any[];
    expect(rows.map(r => r.list_id)).toEqual(['99001', '99002']);
    expect(rows.every(r => r.from_sidebar === 0 && r.from_directory === 1)).toBe(true);
    expect(rows[0].first_seen).toBe('2026-10-05T00:00:00.000Z');
  });

  it('merges with an existing sidebar row instead of duplicating it — one xref, both routes', () => {
    upsertListTags('99001', ['fiction'], '2026-10-01T00:00:00.000Z');
    recordListTagMembership('fiction', ['99001'], '2026-10-07T00:00:00.000Z');

    const rows = getDb().prepare(
      `SELECT from_sidebar, from_directory, first_seen, last_seen
       FROM list_tags WHERE list_id='99001' AND tag_name='fiction'`,
    ).all() as any[];
    expect(rows).toHaveLength(1);
    expect(rows[0].from_sidebar).toBe(1);
    expect(rows[0].from_directory).toBe(1);
    // first_seen stays at the earliest sighting from either route; last_seen
    // follows the newest read.
    expect(rows[0].first_seen).toBe('2026-10-01T00:00:00.000Z');
    expect(rows[0].last_seen).toBe('2026-10-07T00:00:00.000Z');
  });

  it('lowercases directory tags on write, so Goodreads-equivalent spellings collapse', () => {
    recordListTagMembership('Dutch', ['1'], 't1');
    recordListTagMembership('dutch', ['2'], 't1');
    const rows = getDb().prepare(
      `SELECT list_id FROM list_tags WHERE tag_name='dutch' AND from_directory=1 ORDER BY list_id`,
    ).all() as any[];
    expect(rows.map(r => r.list_id)).toEqual(['1', '2']);
  });

  it('recordListTagWalkHistory counts walks and remembers what the directory yielded', () => {
    recordListTagWalkHistory('Fiction', 3, '2026-10-05T00:00:00.000Z');
    recordListTagWalkHistory('fiction', 5, '2026-10-06T00:00:00.000Z');

    const rows = loadListTagWalkHistory();
    expect(rows).toEqual([{
      tagName: 'fiction',
      firstWalked: '2026-10-05T00:00:00.000Z',
      lastWalked: '2026-10-06T00:00:00.000Z',
      walks: 2,
      lists: 5,
    }]);
  });

  it('keeps NULL num_lists (membership genuinely unknown) distinct from a count', () => {
    recordListTagWalkHistory('2010', null, 't1');
    const rows = loadListTagWalkHistory();
    expect(rows[0].lists).toBeNull();
    // countListTagWalks counts only known-membership tags under withMembership
    recordListTagWalkHistory('fiction', 2, 't1');
    expect(countListTagWalks()).toEqual({ tags: 2, withMembership: 1 });
  });

  it('loadWalkedTagNames lowercases names stored before normalization existed', () => {
    // Simulate a legacy row written by an older build: bypass the writer so a
    // capitalized name lands in the table directly.
    getDb().prepare(
      `INSERT INTO list_tag_walk_history (tag_name, first_walked, last_walked, num_walks, num_lists)
       VALUES ('Castilian', 't1', 't1', 1, NULL)`,
    ).run();
    expect(loadWalkedTagNames()).toEqual(['castilian']);
  });

  it('loadWalkedTagStats exposes counts, walk count, and last-walk time', () => {
    recordListTagWalkHistory('historical', 1018, '2026-10-07T00:00:00.000Z');
    const stats = loadWalkTagStats();
    expect(stats.get('historical')).toEqual({
      lists: 1018,
      walkedAt: '2026-10-07T00:00:00.000Z',
      walks: 1,
    });
  });

  it('reports zero when nothing is recorded', () => {
    expect(countListTagWalks()).toEqual({ tags: 0, withMembership: 0 });
    expect(loadWalkedTagNames()).toEqual([]);
    expect(loadWalkTagStats().size).toBe(0);
  });

  describe('reconcileListTagsXref (legacy list_tag_walks → unified xref)', () => {
    const WALK_PLACEHOLDER = '';
    const LEGACY = getDb().prepare(
      'INSERT INTO list_tag_walks (tag_name, list_id, walked_at) VALUES (?, ?, ?)',
    );
    const cleanup = () => {
      getDb().exec(
        `DELETE FROM list_tag_walks;
         DELETE FROM list_tags WHERE tag_name IN ('legacytag', 'ph', 'castilian-x');
         DELETE FROM list_tag_walk_history WHERE tag_name IN ('legacytag', 'ph', 'castilian-x');`,
      );
    };
    beforeEach(() => cleanup());
    afterAll(() => cleanup());

    it('mirrors legacy membership rows into list_tags and seeds the walk history', () => {
      LEGACY.run('LegacyTag', '555', '2026-10-01T00:00:00.000Z');
      LEGACY.run('legacytag', '556', '2026-10-02T00:00:00.000Z');

      reconcileListTagsXref();

      const rows = getDb().prepare(
        `SELECT list_id, from_sidebar, from_directory, first_seen
         FROM list_tags WHERE tag_name='legacytag' ORDER BY list_id`,
      ).all() as any[];
      expect(rows).toEqual([
        { list_id: '555', from_sidebar: 0, from_directory: 1, first_seen: '2026-10-01T00:00:00.000Z' },
        { list_id: '556', from_sidebar: 0, from_directory: 1, first_seen: '2026-10-02T00:00:00.000Z' },
      ]);

      const hist = getDb().prepare(
        `SELECT first_walked, last_walked, num_lists FROM list_tag_walk_history WHERE tag_name='legacytag'`,
      ).get() as any;
      expect(hist.first_walked).toBe('2026-10-01T00:00:00.000Z');
      expect(hist.last_walked).toBe('2026-10-02T00:00:00.000Z');
      expect(hist.num_lists).toBe(2);
    });

    it('is idempotent — a second run neither duplicates rows nor moves timestamps', () => {
      LEGACY.run('legacytag', '555', '2026-10-01T00:00:00.000Z');
      LEGACY.run('legacytag', '556', '2026-10-02T00:00:00.000Z');
      reconcileListTagsXref();
      reconcileListTagsXref();

      const count = getDb().prepare(
        `SELECT COUNT(*) AS c FROM list_tags WHERE tag_name='legacytag'`,
      ).get() as any;
      expect(count.c).toBe(2);
      const hist = getDb().prepare(
        `SELECT COUNT(*) AS c FROM list_tag_walk_history WHERE tag_name='legacytag'`,
      ).get() as any;
      expect(hist.c).toBe(1);
    });

    it('seeds history with NULL lists for a placeholder-only legacy walk', () => {
      LEGACY.run('ph', WALK_PLACEHOLDER, '2026-10-01T00:00:00.000Z');
      reconcileListTagsXref();

      // No membership rows invented — '' is not a list id.
      const memberships = getDb().prepare(
        `SELECT COUNT(*) AS c FROM list_tags WHERE tag_name='ph'`,
      ).get() as any;
      expect(memberships.c).toBe(0);

      const hist = getDb().prepare(
        `SELECT num_lists FROM list_tag_walk_history WHERE tag_name='ph'`,
      ).get() as any;
      expect(hist.num_lists).toBeNull();
    });

    it('stamps rows with neither provenance flag as sidebar (old-code writes)', () => {
      // Old code inserted without the provenance columns → both default to 0.
      getDb().prepare(
        `INSERT INTO list_tags (list_id, tag_name, first_seen, last_seen)
         VALUES ('LX', 'castilian-x', 't1', 't1')`,
      ).run();
      reconcileListTagsXref();
      const row = getDb().prepare(
        `SELECT from_sidebar, from_directory FROM list_tags WHERE list_id='LX' AND tag_name='castilian-x'`,
      ).get() as any;
      expect(row.from_sidebar).toBe(1);
      expect(row.from_directory).toBe(0);
    });
  });
});

describe('list_tags', () => {
  const clear = () => getDb().prepare(`DELETE FROM list_tags WHERE list_id = '35080'`).run();
  beforeEach(() => clear());

  it('records one row per tag with first/last timestamps', () => {
    const t1 = '2026-10-05T00:00:00.000Z';
    upsertListTags('35080', ['1000000', 'villaine', 'ratings'], t1);

    expect(loadListTags('35080')).toEqual([
      { listId: '35080', tagName: '1000000', firstSeen: t1, lastSeen: t1 },
      { listId: '35080', tagName: 'ratings', firstSeen: t1, lastSeen: t1 },
      { listId: '35080', tagName: 'villaine', firstSeen: t1, lastSeen: t1 },
    ]);
  });

  it('is idempotent — a re-read advances last_seen but never adds or re-stamps', () => {
    const t1 = '2026-10-05T00:00:00.000Z';
    const t2 = '2026-10-06T00:00:00.000Z';
    upsertListTags('35080', ['1000000', 'villaine'], t1);
    upsertListTags('35080', ['1000000', 'villaine'], t2);

    const rows = loadListTags('35080');
    expect(rows).toHaveLength(2);
    expect(rows.every(r => r.firstSeen === t1)).toBe(true);
    expect(rows.every(r => r.lastSeen === t2)).toBe(true);
  });

  it('is a no-op for an empty tag list', () => {
    upsertListTags('35080', [], '2026-10-05T00:00:00.000Z');
    expect(loadListTags('35080')).toEqual([]);
  });

  it('keeps tags from other lists separate', () => {
    upsertListTags('35080', ['villaine'], '2026-10-05T00:00:00.000Z');
    upsertListTags('99999', ['sci-fi'], '2026-10-05T00:00:00.000Z');
    expect(loadListTags('35080').map(r => r.tagName)).toEqual(['villaine']);
    expect(loadListTags('99999').map(r => r.tagName)).toEqual(['sci-fi']);
    getDb().prepare(`DELETE FROM list_tags WHERE list_id = '99999'`).run();
  });

  it('returns an empty list for a list whose tags were never seen', () => {
    expect(loadListTags('424242')).toEqual([]);
  });
});

describe('list_meta change tracking', () => {
  const ids = ['lm-seed', 'lm-same', 'lm-change', 'lm-fill', 'lm-flag', 'lm-empty'];
  beforeEach(() => {
    getDb()
      .prepare(`DELETE FROM list_meta WHERE list_id IN (${ids.map(() => '?').join(',')})`)
      .run(...ids);
  });

  it('seeds the first observation without counting it as a change', () => {
    upsertListMeta('lm-seed', {
      numBooks: 100, numVoters: 10, numLikes: 5,
      createdAt: '2013-05-01', createdAtRaw: 'May 1st, 2013',
      creatorId: '42', creatorName: 'Jane Doe',
    }, '2026-11-01T00:00:00Z');

    const row = loadListMeta('lm-seed')!;
    expect(row.numChanged).toBe(0);
    expect(row.lastChanged).toBeNull();
    expect(row.firstSeen).toBe('2026-11-01T00:00:00Z');
    expect(row.lastSeen).toBe('2026-11-01T00:00:00Z');
  });

  it('advances last_seen on an identical read without counting a change', () => {
    const meta = { numBooks: 100, numVoters: 10, numLikes: 5, creatorId: '42' };
    upsertListMeta('lm-same', meta, '2026-11-01T00:00:00Z');
    upsertListMeta('lm-same', meta, '2026-11-02T00:00:00Z');

    const row = loadListMeta('lm-same')!;
    expect(row.lastSeen).toBe('2026-11-02T00:00:00Z');
    expect(row.numChanged).toBe(0);
    expect(row.lastChanged).toBeNull();
  });

  it('increments once per changed tracked value and stamps last_changed', () => {
    upsertListMeta('lm-change', { numBooks: 100, numVoters: 10, numLikes: 5 }, '2026-11-01T00:00:00Z');
    upsertListMeta('lm-change', { numBooks: 101, numVoters: 10, numLikes: 5 }, '2026-11-02T00:00:00Z');
    upsertListMeta('lm-change', { numBooks: 101, numVoters: 11, numLikes: 5 }, '2026-11-03T00:00:00Z');
    upsertListMeta('lm-change', { numBooks: 101, numVoters: 11, numLikes: 6 }, '2026-11-04T00:00:00Z');

    const row = loadListMeta('lm-change')!;
    expect(row.numChanged).toBe(3);
    expect(row.lastChanged).toBe('2026-11-04T00:00:00Z');
    expect(row.numBooks).toBe(101);
    expect(row.numVoters).toBe(11);
    expect(row.numLikes).toBe(6);
    expect(row.lastSeen).toBe('2026-11-04T00:00:00Z');
  });

  it('counts a newly filled blank but ignores conflicting immutable fields', () => {
    upsertListMeta('lm-fill', {
      numBooks: 100, createdAt: '2013-05-01', createdAtRaw: 'May 1st, 2013',
      creatorId: '42', creatorName: 'Jane Doe',
    }, '2026-11-01T00:00:00Z');
    upsertListMeta('lm-fill', {
      numBooks: 100, numVoters: 10, createdAt: '2013-05-01', creatorId: '42',
    }, '2026-11-02T00:00:00Z');
    upsertListMeta('lm-fill', {
      numBooks: 100, numVoters: 10,
      createdAt: '2020-01-01', createdAtRaw: 'January 1st, 2020',
      creatorId: '99', creatorName: 'Wrong Name',
    }, '2026-11-03T00:00:00Z');

    const row = loadListMeta('lm-fill')!;
    expect(row.numChanged).toBe(1);
    expect(row.lastChanged).toBe('2026-11-02T00:00:00Z');
    expect(row.numVoters).toBe(10);
    expect(row.createdAt).toBe('2013-05-01');
    expect(row.createdAtRaw).toBe('May 1st, 2013');
    expect(row.creatorId).toBe('42');
    expect(row.creatorName).toBe('Jane Doe');
  });

  it('does not count operational flag transitions', () => {
    upsertListMeta('lm-flag', { numBooks: 100 }, '2026-11-01T00:00:00Z');
    upsertListMeta('lm-flag', {
      numBooks: 100, metaMissing: true, isStatic: true,
    }, '2026-11-02T00:00:00Z');

    const row = loadListMeta('lm-flag')!;
    expect(row.metaMissing).toBe(true);
    expect(row.isStatic).toBe(true);
    expect(row.lastSeen).toBe('2026-11-02T00:00:00Z');
    expect(row.numChanged).toBe(0);
    expect(row.lastChanged).toBeNull();
  });

  it('does not mint a row for a completely unparseable read', () => {
    upsertListMeta('lm-empty', {}, '2026-11-01T00:00:00Z');
    expect(loadListMeta('lm-empty')).toBeUndefined();
  });
});

