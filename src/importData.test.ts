import { describe, expect, it } from 'vitest';
import { gzipSync } from 'node:zlib';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import {
  splitCsvLine, decodeBookRow, decodeAuthorRow, mergeBook, mergeAuthor, mergeTags,
  decodeTagBookRow, decodeGenreRow, decodeXrefRow, decodeBookPageRow, decodeTagStatsRow, decodeListRow, mergeSeenIds,
  parseCsvRecords, decodePopularByDateRow, decodeTagTailRow, decodeTagTailStateRow,
  decodeShelfTagDirectoryRow, importShelfTagDirectoryFile, importBookPagesFile, importPopularByDateFile,
  decodeListMetaRow, importListMetaFile,
  decodeListSitemapListRow, importListSitemapListsFile, ImportCounts,
} from './importData.ts';

describe('parseCsvRecords', () => {
  it('keeps a quoted field with an embedded newline in one record', () => {
    expect(parseCsvRecords('id,title\n1,"Line one\nLine two"\n2,Two\n'))
      .toEqual([['id', 'title'], ['1', 'Line one\nLine two'], ['2', 'Two']]);
  });
  it('handles CRLF line endings', () => {
    expect(parseCsvRecords('a,b\r\n1,2\r\n')).toEqual([['a', 'b'], ['1', '2']]);
  });
  it('unescapes doubled quotes and keeps commas inside quotes', () => {
    expect(parseCsvRecords('x\n"a ""q"", b"\n')).toEqual([['x'], ['a "q", b']]);
  });
  it('flushes a final record that has no trailing newline', () => {
    expect(parseCsvRecords('a,b\n1,2')).toEqual([['a', 'b'], ['1', '2']]);
  });
  it('returns null for empty fields', () => {
    expect(parseCsvRecords('a,,c\n')[0]).toEqual(['a', null, 'c']);
  });
});

describe('splitCsvLine', () => {
  it('splits plain fields', () => {
    expect(splitCsvLine('a,b,c')).toEqual(['a', 'b', 'c']);
  });
  it('handles quoted fields with commas and doubled quotes', () => {
    expect(splitCsvLine('"A, B",x')).toEqual(['A, B', 'x']);
    expect(splitCsvLine('"he said ""hi""","y"')).toEqual(['he said "hi"', 'y']);
  });
  it('returns null for empty fields', () => {
    expect(splitCsvLine('a,,c')).toEqual(['a', null, 'c']);
  });
});

const bookHeaders = ['id', 'title', 'author', 'author_id', 'ratings', 'avg_rating', 'published', 'pages', 'series_pos', 'genres', 'work_id', 'requires_auth', 'fail_count', 'first_seen'];

describe('decodeBookRow', () => {
  it('decodes typed fields and genres JSON', () => {
    const row = decodeBookRow(bookHeaders, ['1', 'Animal Farm', 'George Orwell', '3706', '4784802', '4.03', '1945', '141', '2', '["Fiction","Classics"]', '2207778', '1', '3', '2026-01-01']);
    expect(row).toEqual({
      id: '1', title: 'Animal Farm', author: 'George Orwell', authorId: '3706',
      ratings: 4784802, avgRating: 4.03, published: '1945', pages: 141, seriesPos: 2,
      genres: ['Fiction', 'Classics'], workId: '2207778', isBad: null, tags: undefined,
      requiresAuth: 1, failCount: 3, firstSeen: '2026-01-01', lastUpdated: undefined,
    });
  });
  it('returns null when id is missing', () => {
    expect(decodeBookRow(bookHeaders, [null, 'X', 'A'])).toBeNull();
  });
});

const authorHeaders = ['name', 'id', 'slug', 'last_seen', 'first_seen', 'average_rating', 'num_ratings', 'num_reviews', 'num_shelves', 'catalog_pages', 'ratings_rate'];

describe('decodeAuthorRow', () => {
  it('decodes typed author fields', () => {
    const row = decodeAuthorRow(authorHeaders, ['George Orwell', '3706', '3706.George_Orwell', '2026-08-28', '2026-08-01', '4.13', '11249733', '365731', '19310363', '46', '312.5', '0']);
    expect(row).toEqual({
      name: 'George Orwell', id: '3706', slug: '3706.George_Orwell', lastSeen: '2026-08-28', firstSeen: '2026-08-01',
      averageRating: 4.13, numRatings: 11249733, numReviews: 365731, numShelves: 19310363,
      catalogPages: 46, ratingsRate: 312.5,
    });
  });
});

describe('mergeTags', () => {
  it('unions keys, keeps max for numeric, merges objects', () => {
    const out = mergeTags({ a: 1, b: 2, n: 10 }, { a: 5, c: 3, n: 2, obj: { x: 1 } });
    expect(out).toEqual({ a: 5, b: 2, c: 3, n: 10, obj: { x: 1 } });
  });
  it('adopts incoming wholesale when existing is absent', () => {
    expect(mergeTags(undefined, { a: 1 })).toEqual({ a: 1 });
  });
});

describe('mergeBook', () => {
  const existing = {
    title: 'Known', author: 'A', authorId: '9', ratings: 100, avgRating: 4.0,
    published: '2000', pages: 300, seriesPos: null, genres: ['Fiction'], tags: { x: 1 }, workId: 'w1',
  };

  it('fills blank fields, never overwrites good ones', () => {
    const inc = { id: '1', title: 'Known', author: 'A', authorId: '9', ratings: 50, avgRating: 3.0, published: '2000', pages: 300, genres: ['Fiction'] };
    const { merged, changed } = mergeBook(existing, inc);
    expect(merged.ratings).toBe(100);       // existing higher ratings kept
    expect(merged.avgRating).toBe(4.0);     // existing good avg kept (keep policy)
    expect(merged.pages).toBe(300);
    expect(changed).toBe(false);
  });

  it('unions genres and tags when both exist', () => {
    const inc = { id: '1', genres: ['Fiction', 'Classics'], tags: { y: 2 } };
    const { merged, changed } = mergeBook(existing, inc);
    expect(merged.genres).toEqual(['Fiction', 'Classics']);
    expect(merged.tags).toEqual({ x: 1, y: 2 });
    expect(changed).toBe(true);
  });

  it('fills an empty avgRating under keep policy', () => {
    const { merged } = mergeBook({ ...existing, avgRating: null }, { id: '1', avgRating: 4.5 });
    expect(merged.avgRating).toBe(4.5);
  });

  it('overwrites avgRating under update policy', () => {
    const { merged } = mergeBook(existing, { id: '1', avgRating: 5.0 }, 'update');
    expect(merged.avgRating).toBe(5.0);
  });

  it('does not regress ratings count even under update policy', () => {
    const { merged } = mergeBook(existing, { id: '1', ratings: 10, avgRating: 5.0 }, 'update');
    expect(merged.ratings).toBe(100);
  });

  it('fills blank / unknown published and author only when good incoming', () => {
    const { merged } = mergeBook({ title: 'Unknown', author: 'Unknown' }, { id: '1', title: 'Real Title', author: 'Real Author', published: '1990' });
    expect(merged.title).toBe('Real Title');
    expect(merged.author).toBe('Real Author');
    expect(merged.published).toBe('1990');
  });

  it('keeps an existing requires_auth/fail_count and prefers older first_seen', () => {
    const e = { title: 'Known', author: 'A', requiresAuth: 1, firstSeen: '2026-01-01' };
    const { merged, changed } = mergeBook(e, { id: '1', title: 'Known', author: 'A', requiresAuth: 1, firstSeen: '2026-02-01' });
    expect(merged.requiresAuth).toBe(1);
    expect(merged.firstSeen).toBe('2026-01-01');
    expect(changed).toBe(false);
  });

  it('adopts requires_auth/fail_count/first_seen when the DB row is blank or new', () => {
    expect(mergeBook(undefined, { id: '1', requiresAuth: 1, firstSeen: '2026-01-01' }).merged)
      .toMatchObject({ requiresAuth: 1, firstSeen: '2026-01-01' });
    expect(mergeBook({ requiresAuth: 0, firstSeen: null }, { id: '1', requiresAuth: 1, firstSeen: '2026-01-01' }).merged)
      .toMatchObject({ requiresAuth: 1, firstSeen: '2026-01-01' });
  });
});

describe('mergeAuthor', () => {
  it('fills blank fields, keeps good ones, updates last_seen', () => {
    const existing = { id: '9', slug: '9.known', lastSeen: '2026-01-01', firstSeen: '2026-01-01', numRatings: 100, averageRating: 4.0 };
    const inc = { name: 'n', id: '9', slug: '9.known', lastSeen: '2026-08-28', numRatings: 50, averageRating: 3.0 };
    const out = mergeAuthor(existing, inc);
    expect(out.numRatings).toBe(100);
    expect(out.averageRating).toBe(4.0);
    expect(out.lastSeen).toBe('2026-08-28');
    expect(out.firstSeen).toBe('2026-01-01');
  });

  it('takes first_seen from incoming when existing has none', () => {
    const existing = { id: '9', slug: '9.known', lastSeen: '2026-01-01' };
    const inc = { name: 'n', id: '9', slug: '9.known', lastSeen: '2026-08-28', firstSeen: '2026-08-01' };
    const out = mergeAuthor(existing, inc);
    expect(out.firstSeen).toBe('2026-08-01');
  });
});

const tagBookHeaders = ['tag_name', 'book_id', 'position', 'shelved', 'harvested_at'];

describe('decodeTagBookRow', () => {
  it('decodes typed fields', () => {
    expect(decodeTagBookRow(tagBookHeaders, ['to-read', '170448', '3', '200', '2026-08-28T00:00:00Z'])).toEqual({
      tagName: 'to-read', bookId: '170448', position: 3, shelved: 200, harvestedAt: '2026-08-28T00:00:00Z',
    });
  });
  it('returns null when the primary key is incomplete', () => {
    expect(decodeTagBookRow(tagBookHeaders, [null, '170448', '3', '200', null])).toBeNull();
    expect(decodeTagBookRow(tagBookHeaders, ['to-read', null, '3', '200', null])).toBeNull();
  });
});

const genreHeaders = ['name', 'member_count', 'first_seen', 'last_updated'];

describe('decodeGenreRow', () => {
  it('decodes typed fields', () => {
    expect(decodeGenreRow(genreHeaders, ['fiction', '1000000', '2026-08-28', '2026-08-28'])).toEqual({
      name: 'fiction', memberCount: 1000000, firstSeen: '2026-08-28', lastUpdated: '2026-08-28',
    });
  });
  it('returns null when name is missing', () => {
    expect(decodeGenreRow(genreHeaders, [null, '1000000', null, null])).toBeNull();
  });
});

const xrefHeaders = ['genre_name', 'tag_name', 'kind'];

describe('decodeXrefRow', () => {
  it('decodes fields with default kind', () => {
    expect(decodeXrefRow(xrefHeaders, ['fiction', 'fiction', 'cognate'])).toEqual({
      genreName: 'fiction', tagName: 'fiction', kind: 'cognate',
    });
  });
  it('returns null when the primary key is incomplete', () => {
    expect(decodeXrefRow(xrefHeaders, [null, 'fiction', 'exact'])).toBeNull();
  });
});

const bookPageHeaders = ['book_id', 'publisher', 'isbn13', 'isbn10', 'asin', 'format', 'language', 'description', 'series', 'reviews_count', 'ratings_dist', 'ratings_mean', 'ratings_median', 'ratings_mode', 'ratings_variance', 'ratings_stddev', 'ratings_skewness', 'ratings_kurtosis', 'ratings_total', 'currently_reading', 'to_read', 'editions_count', 'scraped_at'];

describe('decodeBookPageRow', () => {
  it('decodes typed fields', () => {
    expect(decodeBookPageRow(bookPageHeaders, ['170448', 'Penguin', '9780451524935', '', '', 'Paperback', 'English', 'An allegory', '', '100', '{"5":1}', '', '', '', '', '', '', '', '', '10', '200', '42', '2026-09-05T00:00:00Z'])).toEqual({
      bookId: '170448', publisher: 'Penguin', isbn13: '9780451524935', isbn10: '', asin: '',
      format: 'Paperback', language: 'English', description: 'An allegory', series: '',
      reviewsCount: '100', ratingsDist: '{"5":1}', currentlyReading: 10, toRead: 200, editionsCount: 42,
      scrapedAt: '2026-09-05T00:00:00Z',
    });
  });
  it('returns null when book_id is missing', () => {
    expect(decodeBookPageRow(bookPageHeaders, [null, 'Penguin', '9780'])).toBeNull();
  });
});

const tagStatsHeaders = ['tag_name', 'last_page_seen', 'estimate_page', 'estimate_source', 'updated'];

describe('decodeTagStatsRow', () => {
  it('decodes typed fields', () => {
    expect(decodeTagStatsRow(tagStatsHeaders, ['science-fiction', '10', '25', 'ratio', '2026-09-01'])).toEqual({
      tagName: 'science-fiction', lastPageSeen: 10, estimatePage: 25, estimateSource: 'ratio', updated: '2026-09-01',
    });
  });
  it('returns null when tag_name is missing', () => {
    expect(decodeTagStatsRow(tagStatsHeaders, [null, '10', '25', 'ratio', '2026-09-01'])).toBeNull();
  });
});

const shelfTagDirectoryHeaders = ['tag_name', 'book_count', 'rank', 'scraped_at'];

describe('decodeShelfTagDirectoryRow', () => {
  it('decodes typed fields and normalizes the tag name', () => {
    expect(
      decodeShelfTagDirectoryRow(shelfTagDirectoryHeaders, ['Science-Fiction', '1234567', '42', '2026-11-20T00:00:00Z']),
    ).toEqual({
      tagName: 'science-fiction',
      bookCount: 1234567,
      rank: 42,
      scrapedAt: '2026-11-20T00:00:00Z',
    });
  });
  it('returns null when tag_name is missing', () => {
    expect(decodeShelfTagDirectoryRow(shelfTagDirectoryHeaders, [null, '10', '1', '2026-11-20'])).toBeNull();
  });
});

describe('importShelfTagDirectoryFile', () => {
  it('keeps the newest snapshot per tag', async () => {
    const db = new Database(':memory:');
    db.exec(`CREATE TABLE shelf_tag_directory (
      tag_name TEXT PRIMARY KEY, book_count INTEGER NOT NULL, rank INTEGER NOT NULL, scraped_at TEXT NOT NULL
    )`);
    db.prepare('INSERT INTO shelf_tag_directory VALUES (?, ?, ?, ?)').run(
      'fantasy',
      100,
      5,
      '2026-11-20T00:00:00Z',
    );
    const dir = mkdtempSync(join(tmpdir(), 'import-shelf-dir-'));
    const csv = [
      shelfTagDirectoryHeaders.join(','),
      'fantasy,200,6,2026-11-19T00:00:00Z',
      'fantasy,300,7,2026-11-21T00:00:00Z',
      'horror,50,8,2026-11-21T00:00:00Z',
    ].join('\n') + '\n';
    const file = join(dir, 'shelf_tag_directory.csv.gz');
    writeFileSync(file, gzipSync(Buffer.from(csv, 'utf8')));
    const counts = emptyCounts();

    try {
      await importShelfTagDirectoryFile(db, file, counts);
      const fantasy = db.prepare('SELECT * FROM shelf_tag_directory WHERE tag_name = ?').get('fantasy') as any;
      const horror = db.prepare('SELECT * FROM shelf_tag_directory WHERE tag_name = ?').get('horror') as any;
      expect(fantasy).toMatchObject({ book_count: 300, rank: 7, scraped_at: '2026-11-21T00:00:00Z' });
      expect(horror).toMatchObject({ book_count: 50, rank: 8 });
      expect(counts.shelfTagDirectoryInserted).toBe(1);
      expect(counts.shelfTagDirectoryUpdated).toBe(2);
    } finally {
      db.close();
    }
  });
});

const listHeaders = ['list_id', 'title', 'last_count', 'seen_book_ids', 'ingested', 'discovery_page', 'url'];

describe('decodeListRow', () => {
  it('decodes typed fields', () => {
    expect(decodeListRow(listHeaders, ['l1', 'List One', '500', '["1","2"]', '1', '3', 'https://example.com/1'])).toEqual({
      listId: 'l1', title: 'List One', lastCount: 500, seenBookIds: '["1","2"]', ingested: 1, discoveryPage: 3, url: 'https://example.com/1',
    });
  });
  it('returns null when list_id is missing', () => {
    expect(decodeListRow(listHeaders, [null, 'List One'])).toBeNull();
  });
});

describe('mergeSeenIds', () => {
  it('unions and dedupes two id arrays in order', () => {
    expect(JSON.parse(mergeSeenIds('["1","2"]', '["2","3"]'))).toEqual(['1', '2', '3']);
  });
  it('handles blank/absent input', () => {
    expect(JSON.parse(mergeSeenIds(undefined, '["3"]'))).toEqual(['3']);
    expect(mergeSeenIds('["1"]', undefined)).toBe('["1"]');
  });
  it('tolerates malformed JSON', () => {
    expect(JSON.parse(mergeSeenIds('not-json', '["3"]'))).toEqual(['3']);
  });
  it('allows more than 20,000 ids by default', () => {
    const ids = Array.from({ length: 20_001 }, (_, i) => String(i));
    expect(JSON.parse(mergeSeenIds(undefined, JSON.stringify(ids)))).toHaveLength(20_001);
  });
  it('reports dropped ids when the cap is hit', () => {
    let dropped = 0;
    const merged = mergeSeenIds('["1","2"]', '["3"]', 2, (n) => { dropped = n; });
    expect(JSON.parse(merged)).toEqual(['1', '2']);
    expect(dropped).toBe(1);
  });
});

describe('decodeBookRow last_updated', () => {
  const headers = [...bookHeaders, 'last_updated'];
  it('decodes last_updated when present', () => {
    const row = decodeBookRow(headers, ['1', 'T', 'A', '9', '5', '4.0', '2000', '', '', '', 'w', '0', '0', '2026-01-01', '2026-08-28']);
    expect(row!.lastUpdated).toBe('2026-08-28');
  });
});

describe('mergeBook last_updated', () => {
  it('keeps the newer of the two timestamps', () => {
    expect(mergeBook({ title: 'T', author: 'A', lastUpdated: '2026-08-20' }, { id: '1', lastUpdated: '2026-08-28' }).merged.lastUpdated).toBe('2026-08-28');
    expect(mergeBook({ title: 'T', author: 'A', lastUpdated: '2026-08-28' }, { id: '1', lastUpdated: '2026-08-20' }).merged.lastUpdated).toBe('2026-08-28');
  });
  it('adopts the imported last_updated when the DB row has none', () => {
    expect(mergeBook(undefined, { id: '1', lastUpdated: '2026-08-28' }).merged.lastUpdated).toBe('2026-08-28');
  });
});

const popHeaders = ['page_key', 'book_id', 'rank', 'title', 'work_id', 'stats_ratings', 'stats_reviews', 'stats_avg', 'scraped_at'];

describe('decodePopularByDateRow', () => {
  it('decodes typed fields', () => {
    expect(decodePopularByDateRow(popHeaders, ['f:2026-08', '170448', '3', 'Animal Farm', 'w1', '100', '10', '4.1', '2026-09-01T00:00:00Z'])).toEqual({
      pageKey: 'f:2026-08', bookId: '170448', rank: 3, title: 'Animal Farm', workId: 'w1',
      statsRatings: 100, statsReviews: 10, statsAvg: 4.1, scrapedAt: '2026-09-01T00:00:00Z',
    });
  });
  it('returns null when the primary key is incomplete', () => {
    expect(decodePopularByDateRow(popHeaders, [null, '170448'])).toBeNull();
    expect(decodePopularByDateRow(popHeaders, ['f:2026-08', null])).toBeNull();
  });
});

function makePopularByDateDb(): InstanceType<typeof Database> {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE popular_by_date_book (
    page_key TEXT NOT NULL, book_id TEXT NOT NULL, rank INTEGER, title TEXT, work_id TEXT,
    stats_ratings INTEGER, stats_reviews INTEGER, stats_avg REAL, scraped_at TEXT,
    PRIMARY KEY (page_key, book_id))`);
  return db;
}

function writePopularByDateGz(values: Record<string, string>[]): string {
  const csv = [popHeaders.join(','), ...values.map((v) => popHeaders.map((h) => csvField(v[h] ?? '')).join(','))].join('\n') + '\n';
  const dir = mkdtempSync(join(tmpdir(), 'import-pop-'));
  const file = join(dir, 'popular_by_date_book.csv.gz');
  writeFileSync(file, gzipSync(Buffer.from(csv, 'utf8')));
  return file;
}

const popCounts = (): ImportCounts => ({
  popularByDateInserted: 0, popularByDateUpdated: 0, popularByDateSkipped: 0,
} as unknown as ImportCounts);

describe('importPopularByDateFile merge', () => {
  it('preserves existing title/work_id while refreshing rank and stats', async () => {
    const db = makePopularByDateDb();
    db.prepare(`INSERT INTO popular_by_date_book (page_key, book_id, rank, title, work_id, stats_ratings, stats_reviews, stats_avg, scraped_at)
      VALUES ('f:2026-09', 'b1', 3, 'Old Title', 'w1', 100, 10, 4.1, '2026-09-01T00:00:00Z')`).run();
    const file = writePopularByDateGz([{
      page_key: 'f:2026-09', book_id: 'b1', rank: '5', title: '', work_id: '',
      stats_ratings: '200', stats_reviews: '20', stats_avg: '4.3', scraped_at: '2026-09-10T00:00:00Z',
    }]);
    const counts = popCounts();
    await importPopularByDateFile(db, file, counts);

    const row = db.prepare('SELECT * FROM popular_by_date_book WHERE page_key=? AND book_id=?').get('f:2026-09', 'b1') as any;
    expect(row.title).toBe('Old Title');
    expect(row.work_id).toBe('w1');
    expect(row.rank).toBe(5);
    expect(row.stats_ratings).toBe(200);
    expect(row.stats_reviews).toBe(20);
    expect(row.stats_avg).toBeCloseTo(4.3, 5);
    expect(row.scraped_at).toBe('2026-09-10T00:00:00Z');
    expect(counts.popularByDateUpdated).toBe(1);
    db.close();
  });

  it('fills blank title/work_id, including the Unknown Title placeholder', async () => {
    const db = makePopularByDateDb();
    db.prepare(`INSERT INTO popular_by_date_book (page_key, book_id, rank, title, work_id, stats_ratings, stats_reviews, stats_avg, scraped_at)
      VALUES ('f:2026-09', 'b2', 9, 'Unknown Title', '', 10, 1, 4.0, '2026-09-01T00:00:00Z')`).run();
    const file = writePopularByDateGz([{
      page_key: 'f:2026-09', book_id: 'b2', rank: '8', title: 'Real Title', work_id: 'w9',
      stats_ratings: '11', stats_reviews: '2', stats_avg: '4.2', scraped_at: '2026-09-10T00:00:00Z',
    }]);
    await importPopularByDateFile(db, file, popCounts());

    const row = db.prepare('SELECT title, work_id FROM popular_by_date_book WHERE page_key=? AND book_id=?').get('f:2026-09', 'b2') as any;
    expect(row.title).toBe('Real Title');
    expect(row.work_id).toBe('w9');
    db.close();
  });
});

const listMetaHeaders = [
  'list_id', 'num_books', 'num_voters', 'created_at', 'created_at_raw', 'creator_id', 'creator_name',
  'num_likes', 'meta_missing', 'is_static', 'num_changed', 'last_changed', 'first_seen', 'last_seen',
];

function makeListMetaDb(): InstanceType<typeof Database> {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE list_meta (
    list_id TEXT PRIMARY KEY, num_books INTEGER, num_voters INTEGER, created_at TEXT, created_at_raw TEXT,
    creator_id TEXT, creator_name TEXT, num_likes INTEGER, meta_missing INTEGER NOT NULL DEFAULT 0,
    is_static INTEGER NOT NULL DEFAULT 0, num_changed INTEGER NOT NULL DEFAULT 0, last_changed TEXT,
    first_seen TEXT NOT NULL, last_seen TEXT NOT NULL)`);
  return db;
}

function writeListMetaGz(values: Record<string, string>[]): string {
  const csv = [listMetaHeaders.join(','), ...values.map((v) => listMetaHeaders.map((h) => csvField(v[h] ?? '')).join(','))].join('\n') + '\n';
  const dir = mkdtempSync(join(tmpdir(), 'import-listmeta-'));
  const file = join(dir, 'list_meta.csv.gz');
  writeFileSync(file, gzipSync(Buffer.from(csv, 'utf8')));
  return file;
}

const lmCounts = (): ImportCounts => ({
  listMetaInserted: 0, listMetaUpdated: 0,
} as unknown as ImportCounts);

describe('decodeListMetaRow', () => {
  it('decodes the change-ledger fields', () => {
    const row = decodeListMetaRow(listMetaHeaders, [
      'l1', '100', '10', '2013-05-01', 'May 1st, 2013', '42', 'Jane', '5', '0', '0',
      '7', '2026-11-02T00:00:00Z', '2026-11-01T00:00:00Z', '2026-11-03T00:00:00Z',
    ]);
    expect(row).toMatchObject({
      listId: 'l1', numChanged: 7, lastChanged: '2026-11-02T00:00:00Z',
      firstSeen: '2026-11-01T00:00:00Z', lastSeen: '2026-11-03T00:00:00Z',
    });
  });

  it('returns null when list_id is missing', () => {
    expect(decodeListMetaRow(listMetaHeaders, [
      '', '100', '10', '', '', '', '', '', '0', '0', '0', '', '', '',
    ])).toBeNull();
  });
});

describe('importListMetaFile change ledger', () => {
  it('restores num_changed/last_changed on a new row', async () => {
    const db = makeListMetaDb();
    const file = writeListMetaGz([{
      list_id: 'l1', num_books: '100', num_changed: '3',
      last_changed: '2026-11-02T00:00:00Z', first_seen: '2026-11-01T00:00:00Z', last_seen: '2026-11-03T00:00:00Z',
    }]);
    const counts = lmCounts();
    await importListMetaFile(db, file, counts);

    const row = db.prepare('SELECT * FROM list_meta WHERE list_id=?').get('l1') as any;
    expect(row.num_changed).toBe(3);
    expect(row.last_changed).toBe('2026-11-02T00:00:00Z');
    expect(counts.listMetaInserted).toBe(1);
    db.close();
  });

  it('keeps the highest count and newest change time, never summing or moving backwards', async () => {
    const db = makeListMetaDb();
    db.prepare(`INSERT INTO list_meta
      (list_id, num_books, num_changed, last_changed, first_seen, last_seen)
      VALUES ('l1', 100, 5, '2026-11-04T00:00:00Z', '2026-11-01T00:00:00Z', '2026-11-05T00:00:00Z')`).run();
    const file = writeListMetaGz([{
      list_id: 'l1', num_books: '100', num_changed: '3',
      last_changed: '2026-11-02T00:00:00Z', first_seen: '2026-11-01T00:00:00Z', last_seen: '2026-11-06T00:00:00Z',
    }]);
    const counts = lmCounts();
    await importListMetaFile(db, file, counts);

    const row = db.prepare('SELECT * FROM list_meta WHERE list_id=?').get('l1') as any;
    expect(row.num_changed).toBe(5);
    expect(row.last_changed).toBe('2026-11-04T00:00:00Z');
    expect(row.last_seen).toBe('2026-11-06T00:00:00Z');
    expect(counts.listMetaUpdated).toBe(1);
    db.close();
  });
});

const listSitemapHeaders = ['list_id', 'first_sitemap_date', 'last_sitemap_date', 'last_sitemap_lastmod'];

function makeListSitemapListsDb(): InstanceType<typeof Database> {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE list_sitemap_lists (
    list_id TEXT PRIMARY KEY, first_sitemap_date TEXT NOT NULL,
    last_sitemap_date TEXT NOT NULL, last_sitemap_lastmod TEXT)`);
  return db;
}

function writeListSitemapListsGz(values: Record<string, string>[]): string {
  const csv = [listSitemapHeaders.join(','), ...values.map((v) => listSitemapHeaders.map((h) => csvField(v[h] ?? '')).join(','))].join('\n') + '\n';
  const dir = mkdtempSync(join(tmpdir(), 'import-list-sitemap-'));
  const file = join(dir, 'list_sitemap_lists.csv.gz');
  writeFileSync(file, gzipSync(Buffer.from(csv, 'utf8')));
  return file;
}

const slCounts = (): ImportCounts => ({
  listSitemapListsInserted: 0, listSitemapListsUpdated: 0,
} as unknown as ImportCounts);

describe('decodeListSitemapListRow', () => {
  it('decodes the raw sitemap ledger strings', () => {
    expect(decodeListSitemapListRow(listSitemapHeaders, [
      'l1', '2026-11-14', '2026-11-21', '2026-11-21T12:00:00+02:00',
    ])).toEqual({
      listId: 'l1', firstSitemapDate: '2026-11-14', lastSitemapDate: '2026-11-21',
      lastSitemapLastmod: '2026-11-21T12:00:00+02:00',
    });
    expect(decodeListSitemapListRow(listSitemapHeaders, ['l1', '2026-11-14', '2026-11-21', null]))
      .toMatchObject({ lastSitemapLastmod: undefined });
  });

  it('returns null when the primary key or required stamps are missing/unparseable', () => {
    expect(decodeListSitemapListRow(listSitemapHeaders, [null, '2026-11-14', '2026-11-21', null])).toBeNull();
    expect(decodeListSitemapListRow(listSitemapHeaders, ['l1', '', '2026-11-21', null])).toBeNull();
    expect(decodeListSitemapListRow(listSitemapHeaders, ['l1', '2026-11-14', null, null])).toBeNull();
    expect(decodeListSitemapListRow(listSitemapHeaders, ['l1', 'not-a-date', '2026-11-21', null])).toBeNull();
  });
});

describe('importListSitemapListsFile monotonic ledger', () => {
  it('keeps earliest/latest/newest by timestamp and never moves backwards on replay', async () => {
    const db = makeListSitemapListsDb();
    try {
      db.prepare(`INSERT INTO list_sitemap_lists
        (list_id, first_sitemap_date, last_sitemap_date, last_sitemap_lastmod)
        VALUES ('l1', '2026-11-20T11:00:00Z', '2026-11-21T11:00:00Z', '2026-11-21T10:00:00Z')`).run();

      // 12:00+02:00 is 10:00Z: lexically LATER than 11:00Z but chronologically
      // EARLIER, so a string sort would get first/lastmod backwards.
      const file = writeListSitemapListsGz([{
        list_id: 'l1',
        first_sitemap_date: '2026-11-20T12:00:00+02:00',
        last_sitemap_date: '2026-11-21T12:00:00+02:00',
        last_sitemap_lastmod: '2026-11-21T13:00:00+02:00',
      }]);
      const counts = slCounts();
      await importListSitemapListsFile(db, file, counts);

      const row = db.prepare('SELECT * FROM list_sitemap_lists WHERE list_id=?').get('l1') as any;
      expect(row.first_sitemap_date).toBe('2026-11-20T12:00:00+02:00'); // earliest timestamp, raw string kept
      expect(row.last_sitemap_date).toBe('2026-11-21T11:00:00Z'); // older incoming last ignored
      expect(row.last_sitemap_lastmod).toBe('2026-11-21T13:00:00+02:00'); // newest timestamp, raw string kept
      expect(counts.listSitemapListsUpdated).toBe(1);

      // Replaying an older export (and then the same newer file) is a no-op.
      const older = writeListSitemapListsGz([{
        list_id: 'l1',
        first_sitemap_date: '2026-11-21T00:00:00Z',
        last_sitemap_date: '2026-11-20T00:00:00Z',
        last_sitemap_lastmod: '',
      }]);
      await importListSitemapListsFile(db, older, counts);
      expect(db.prepare('SELECT * FROM list_sitemap_lists WHERE list_id=?').get('l1')).toEqual(row);
      await importListSitemapListsFile(db, file, counts);
      expect(db.prepare('SELECT * FROM list_sitemap_lists WHERE list_id=?').get('l1')).toEqual(row);
      expect(counts.listSitemapListsUpdated).toBe(3);
    } finally {
      db.close();
    }
  });

  it('inserts a new row and fills a blank lastmod without re-stamping first', async () => {
    const db = makeListSitemapListsDb();
    try {
      const first = writeListSitemapListsGz([{
        list_id: 'l2', first_sitemap_date: '2026-11-14', last_sitemap_date: '2026-11-21', last_sitemap_lastmod: '',
      }]);
      const counts = slCounts();
      await importListSitemapListsFile(db, first, counts);
      expect(counts.listSitemapListsInserted).toBe(1);
      let row = db.prepare('SELECT * FROM list_sitemap_lists WHERE list_id=?').get('l2') as any;
      expect(row.last_sitemap_lastmod).toBeNull();

      const later = writeListSitemapListsGz([{
        list_id: 'l2', first_sitemap_date: '2026-11-15', last_sitemap_date: '2026-11-20',
        last_sitemap_lastmod: '2026-11-21T09:00:00Z',
      }]);
      await importListSitemapListsFile(db, later, counts);
      row = db.prepare('SELECT * FROM list_sitemap_lists WHERE list_id=?').get('l2') as any;
      expect(row.first_sitemap_date).toBe('2026-11-14');
      expect(row.last_sitemap_date).toBe('2026-11-21');
      expect(row.last_sitemap_lastmod).toBe('2026-11-21T09:00:00Z');
      expect(counts.listSitemapListsUpdated).toBe(1);
    } finally {
      db.close();
    }
  });
});

const tagTailHeaders = ['tag_name', 'last_scraped', 'last_page_seen', 'books_added', 'authors_added'];

describe('decodeTagTailRow', () => {
  it('decodes typed fields', () => {
    expect(decodeTagTailRow(tagTailHeaders, ['to-read', '2026-09-01', '12', '5', '3'])).toEqual({
      tagName: 'to-read', lastScraped: '2026-09-01', lastPageSeen: 12, booksAdded: 5, authorsAdded: 3,
    });
  });
  it('returns null when tag_name or last_scraped is missing', () => {
    expect(decodeTagTailRow(tagTailHeaders, [null, '2026-09-01', '1', '1', '1'])).toBeNull();
    expect(decodeTagTailRow(tagTailHeaders, ['to-read', null, '1', '1', '1'])).toBeNull();
  });
});

const tagStateHeaders = ['id', 'run_started_at', 'run_completed'];

describe('decodeTagTailStateRow', () => {
  it('decodes typed fields', () => {
    expect(decodeTagTailStateRow(tagStateHeaders, ['run1', '2026-09-01T00:00:00Z', '1'])).toEqual({
      id: 'run1', runStartedAt: '2026-09-01T00:00:00Z', runCompleted: 1,
    });
  });
  it('returns null when id or run_started_at is missing', () => {
    expect(decodeTagTailStateRow(tagStateHeaders, [null, '2026-09-01', '1'])).toBeNull();
    expect(decodeTagTailStateRow(tagStateHeaders, ['run1', null, '1'])).toBeNull();
  });
});

// ── importBookPagesFile: write-path recompute of the derived columns ──
function makeBookPageDb(): InstanceType<typeof Database> {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE book_page (
    book_id TEXT PRIMARY KEY, publisher TEXT, isbn13 TEXT, isbn10 TEXT, asin TEXT,
    format TEXT, language TEXT, description TEXT, series TEXT, reviews_count TEXT,
    ratings_dist TEXT, ratings_mean REAL, ratings_median INTEGER, ratings_mode INTEGER,
    ratings_variance REAL, ratings_stddev REAL, ratings_skewness REAL, ratings_kurtosis REAL,
    ratings_total INTEGER, currently_reading INTEGER, to_read INTEGER, editions_count INTEGER,
    scraped_at TEXT, first_seen TEXT)`);
  return db;
}

function csvField(s: string): string {
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function writeBookPageGz(values: Record<string, string>[]): string {
  const row = (vals: Record<string, string>) =>
    bookPageHeaders.map((h) => csvField(vals[h] ?? '')).join(',');
  const csv = [bookPageHeaders.join(','), ...values.map(row)].join('\n') + '\n';
  const dir = mkdtempSync(join(tmpdir(), 'import-pages-'));
  const file = join(dir, 'book_page.csv.gz');
  writeFileSync(file, gzipSync(Buffer.from(csv, 'utf8')));
  return file;
}

const emptyCounts = (): ImportCounts => ({
  bookPagesInserted: 0, bookPagesUpdated: 0, bookPagesSkipped: 0,
} as unknown as ImportCounts);

describe('importBookPagesFile derived ratings stats', () => {
  it('populates the derived columns from ratings_dist on insert', async () => {
    const db = makeBookPageDb();
    const file = writeBookPageGz([
      { book_id: '1', ratings_dist: '{"5":2,"4":1}', scraped_at: '2026-09-05T00:00:00Z' },
    ]);
    const counts = emptyCounts();
    await importBookPagesFile(db, file, counts);

    const row = db.prepare('SELECT * FROM book_page WHERE book_id=?').get('1') as any;
    expect(row.ratings_total).toBe(3);
    expect(row.ratings_mean).toBeCloseTo(14 / 3, 12);
    expect(row.ratings_median).toBe(5);
    expect(row.ratings_mode).toBe(5);
    expect(row.ratings_variance).toBeCloseTo(2 / 9, 12);
    expect(row.ratings_stddev).toBeCloseTo(Math.sqrt(2 / 9), 12);
    expect(row.ratings_skewness).not.toBeNull();
    expect(row.ratings_kurtosis).not.toBeNull();
    expect(counts.bookPagesInserted).toBe(1);
    db.close();
  });

  it('writes all-null derived columns when the row has no distribution', async () => {
    const db = makeBookPageDb();
    const file = writeBookPageGz([
      { book_id: '2', scraped_at: '2026-09-05T00:00:00Z' },
    ]);
    await importBookPagesFile(db, file, emptyCounts());

    const row = db.prepare('SELECT * FROM book_page WHERE book_id=?').get('2') as any;
    expect(row.ratings_mean).toBeNull();
    expect(row.ratings_median).toBeNull();
    expect(row.ratings_mode).toBeNull();
    expect(row.ratings_variance).toBeNull();
    expect(row.ratings_stddev).toBeNull();
    expect(row.ratings_skewness).toBeNull();
    expect(row.ratings_kurtosis).toBeNull();
    expect(row.ratings_total).toBeNull();
    db.close();
  });

  it('stamps a fresh scraped_at when a new row has none (fallback preserved)', async () => {
    const db = makeBookPageDb();
    const file = writeBookPageGz([{ book_id: '3', ratings_dist: '{"5":1}' }]);
    await importBookPagesFile(db, file, emptyCounts());

    const row = db.prepare('SELECT * FROM book_page WHERE book_id=?').get('3') as any;
    expect(typeof row.scraped_at).toBe('string');
    expect(Number.isNaN(Date.parse(row.scraped_at))).toBe(false);
    db.close();
  });

  it('skips an existing row whose stored scraped_at is newer', async () => {
    const db = makeBookPageDb();
    db.prepare('INSERT INTO book_page (book_id, scraped_at) VALUES (?, ?)')
      .run('4', '2027-01-01T00:00:00Z');
    const file = writeBookPageGz([
      { book_id: '4', ratings_dist: '{"5":2,"4":1}', scraped_at: '2026-09-05T00:00:00Z' },
    ]);
    const counts = emptyCounts();
    await importBookPagesFile(db, file, counts);

    const row = db.prepare('SELECT * FROM book_page WHERE book_id=?').get('4') as any;
    expect(row.ratings_total).toBeNull();
    expect(counts.bookPagesSkipped).toBe(1);
    db.close();
  });

  it('preserves nonblank page facts while refreshing metrics on a newer scrape', async () => {
    const db = makeBookPageDb();
    db.prepare(`INSERT INTO book_page (book_id, publisher, isbn13, description, reviews_count, ratings_dist, ratings_total, scraped_at)
      VALUES ('5', 'Old House', '111', 'Old desc', '7', '{"5":2,"4":1}', 3, '2026-09-01T00:00:00Z')`).run();
    const file = writeBookPageGz([
      { book_id: '5', publisher: '', isbn13: '222', description: '', reviews_count: '9', ratings_dist: '{"5":5}', scraped_at: '2026-09-10T00:00:00Z' },
    ]);
    await importBookPagesFile(db, file, emptyCounts());

    const row = db.prepare('SELECT * FROM book_page WHERE book_id=?').get('5') as any;
    expect(row.publisher).toBe('Old House');
    expect(row.isbn13).toBe('111');
    expect(row.description).toBe('Old desc');
    expect(row.reviews_count).toBe('9');
    expect(row.ratings_dist).toBe('{"5":5}');
    expect(row.ratings_total).toBe(5);
    expect(row.scraped_at).toBe('2026-09-10T00:00:00Z');
    db.close();
  });

  it('fills blank local page facts from the incoming scrape', async () => {
    const db = makeBookPageDb();
    db.prepare(`INSERT INTO book_page (book_id, publisher, description, scraped_at)
      VALUES ('6', '', NULL, '2026-09-01T00:00:00Z')`).run();
    const file = writeBookPageGz([
      { book_id: '6', publisher: 'New House', description: 'New desc', scraped_at: '2026-09-10T00:00:00Z' },
    ]);
    await importBookPagesFile(db, file, emptyCounts());

    const row = db.prepare('SELECT publisher, description, scraped_at FROM book_page WHERE book_id=?').get('6') as any;
    expect(row.publisher).toBe('New House');
    expect(row.description).toBe('New desc');
    expect(row.scraped_at).toBe('2026-09-10T00:00:00Z');
    db.close();
  });
});
