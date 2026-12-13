import fs from 'fs-extra';
import path from 'path';
import zlib from 'zlib';
import { afterAll, describe, expect, it, vi } from 'vitest';

// Isolate the DB before db.js is imported.
vi.hoisted(() => {
  const tmp = process.env.TMPDIR || process.env.TMP || '/tmp';
  process.env.GOODREADS_DB_PATH = `${tmp}/goodreads-export-test-${process.pid}-${Date.now()}.db`;
});

import { closeDb, getDb } from './db.ts';
import { exportBooksAndAuthors, EXPORT_TABLES, EXCLUDED_TABLES } from './exportData.ts';
import { importData, importAuthorsFile } from './importData.ts';

const DB_FILE = process.env.GOODREADS_DB_PATH!;

afterAll(() => {
  closeDb();
  delete process.env.GOODREADS_DB_PATH;
  for (const suffix of ['', '-wal', '-shm']) {
    fs.removeSync(DB_FILE + suffix);
  }
});

function parseGz(file: string): string {
  return zlib.gunzipSync(fs.readFileSync(file)).toString('utf8');
}

function writeGz(file: string, csv: string): void {
  fs.writeFileSync(file, zlib.gzipSync(Buffer.from(csv, 'utf8')));
}

describe('exportBooksAndAuthors', () => {
  it('exports books and authors as gzipped CSVs with header + rows', async () => {
    const db = getDb();
    const outDir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'grdx-'));
    try {
      db.prepare(`INSERT INTO authors (name, id, slug, last_seen, num_ratings) VALUES
        ('George Orwell', '3706', '3706.George_Orwell', '2026-08-28', 11249733)`).run();
      db.prepare(`INSERT INTO books (id, title, author, author_id, ratings, published, last_updated)
        VALUES ('170448', 'Animal Farm', 'George Orwell', '3706', 4784802, '1945', '2026-08-28')`).run();
      db.prepare(`INSERT INTO tag_books (tag_name, book_id, position, shelved, harvested_at)
        VALUES ('to-read', '170448', 1, 100, '2026-08-28T00:00:00Z')`).run();
      db.prepare(`INSERT INTO genres (name, member_count, first_seen, last_updated)
        VALUES ('fiction', 1000000, '2026-08-28', '2026-08-28')`).run();
      db.prepare(`INSERT INTO genre_tag_xref (genre_name, tag_name, kind)
        VALUES ('fiction', 'fiction', 'exact')`).run();
      db.prepare(`INSERT INTO book_page (book_id, publisher, isbn13, format, language, editions_count, scraped_at)
        VALUES ('170448', 'Penguin', '9780451524935', 'Paperback', 'English', 42, '2026-09-05T00:00:00Z')`).run();
      db.prepare(`INSERT INTO tag_stats (tag_name, last_page_seen, estimate_page, estimate_source, updated)
        VALUES ('science-fiction', 10, 25, 'histogram-ratio', '2026-09-01T00:00:00Z')`).run();
      db.prepare(`INSERT INTO lists (list_id, title, last_count, seen_book_ids, ingested, discovery_page, url)
        VALUES ('best-of-fantasy', 'Best Fantasy', 500, '["1","2"]', 1, 3, 'https://www.goodreads.com/list/show/1')`).run();
      db.prepare(`INSERT INTO list_sitemap_lists (list_id, first_sitemap_date, last_sitemap_date, last_sitemap_lastmod)
        VALUES ('gap-list', '2026-11-14', '2026-11-21', '2026-11-21T12:00:00+02:00')`).run();
      db.prepare(`INSERT INTO list_books (list_id, book_id, first_seen, last_seen, gone_at, votes, score, position, reported_rank)
        VALUES ('lb-list', '170448', '2026-11-24T08:00:00Z', '2026-11-25T10:00:00Z', NULL, 32, 3070, 1, 1)`).run();
      db.prepare(`INSERT INTO popular_by_date_book (page_key, book_id, rank, title, work_id, stats_ratings, stats_reviews, stats_avg, scraped_at)
        VALUES ('2026-08', '170448', 3, 'Animal Farm', 'w1', 100, 10, 4.1, '2026-09-01T00:00:00Z')`).run();
      db.prepare(`INSERT INTO tag_tail_scrapes (tag_name, last_scraped, last_page_seen, books_added, authors_added)
        VALUES ('to-read', '2026-09-01T00:00:00Z', 10, 5, 2)`).run();
      db.prepare(`INSERT INTO tag_tail_monitor_state (id, run_started_at, run_completed)
        VALUES ('run-1', '2026-09-01T00:00:00Z', 0)`).run();

      const res = await exportBooksAndAuthors(db, { basename: 'mjf', outDir });
      expect(path.basename(res.booksFile)).toMatch(/^mjf_books_\d{8}-\d{6}\.csv\.gz$/);
      expect(path.basename(res.authorsFile)).toMatch(/^mjf_authors_\d{8}-\d{6}\.csv\.gz$/);
      expect(res.bookCount).toBe(1);
      expect(res.authorCount).toBe(1);

      // All shareable tables are exported (config/browser_scrape/failures/list bookkeeping excluded).
      const byTable = new Map(res.files.map(f => [f.table, f]));
      expect(byTable.get('tag_books')!.count).toBe(1);
      expect(byTable.get('genres')!.count).toBe(1);
      expect(byTable.get('genre_tag_xref')!.count).toBe(1);
      expect(byTable.get('book_page')!.count).toBe(1);
      expect(byTable.get('tag_stats')!.count).toBe(1);
      expect(byTable.get('lists')!.count).toBe(1);
      expect(byTable.get('list_sitemap_lists')!.count).toBe(1);
      expect(byTable.get('list_books')!.count).toBe(1);
      expect(byTable.get('popular_by_date_book')!.count).toBe(1);
      expect(byTable.get('tag_tail_scrapes')!.count).toBe(1);
      expect(byTable.get('tag_tail_monitor_state')!.count).toBe(1);

      const booksCsv = parseGz(res.booksFile);
      expect(booksCsv.split('\n')[0]).toBe('id,title,author,author_id,ratings,avg_rating,published,pages,series_pos,genres,last_updated,tags,requires_auth,is_bad,fail_count,work_id,first_seen,is_work_rep');
      expect(booksCsv).toContain('170448,Animal Farm');
      const authorsCsv = parseGz(res.authorsFile);
      expect(authorsCsv.split('\n')[0]).toBe('id,name,slug,last_seen,average_rating,num_ratings,num_reviews,num_shelves,first_seen,catalog_pages,ratings_rate,source');
      expect(authorsCsv).toContain('3706,George Orwell');

      const tagCsv = parseGz(byTable.get('tag_books')!.path);
      expect(tagCsv.split('\n')[0]).toBe('tag_name,book_id,position,shelved,harvested_at');
      expect(tagCsv).toContain('to-read,170448');
      const genreCsv = parseGz(byTable.get('genres')!.path);
      expect(genreCsv.split('\n')[0]).toBe('name,member_count,first_seen,last_updated');
      expect(genreCsv).toContain('fiction');
      const xrefCsv = parseGz(byTable.get('genre_tag_xref')!.path);
      expect(xrefCsv.split('\n')[0]).toBe('genre_name,tag_name,kind');
      expect(xrefCsv).toContain('fiction,fiction,exact');
      const bookPageCsv = parseGz(byTable.get('book_page')!.path);
      expect(bookPageCsv.split('\n')[0]).toBe('book_id,publisher,isbn13,isbn10,asin,format,language,description,series,reviews_count,ratings_dist,ratings_mean,ratings_median,ratings_mode,ratings_variance,ratings_stddev,ratings_skewness,ratings_kurtosis,ratings_total,currently_reading,to_read,editions_count,scraped_at,first_seen');
      expect(bookPageCsv).toContain('170448,Penguin');
      const tagStatsCsv = parseGz(byTable.get('tag_stats')!.path);
      expect(tagStatsCsv.split('\n')[0]).toBe('tag_name,last_page_seen,estimate_page,estimate_source,updated');
      expect(tagStatsCsv).toContain('science-fiction');
      const listsCsv = parseGz(byTable.get('lists')!.path);
      expect(listsCsv.split('\n')[0]).toBe('list_id,title,last_count,seen_book_ids,ingested,discovery_page,url');
      expect(listsCsv).toContain('best-of-fantasy,Best Fantasy');
      const sitemapCsv = parseGz(byTable.get('list_sitemap_lists')!.path);
      expect(sitemapCsv.split('\n')[0]).toBe('list_id,first_sitemap_date,last_sitemap_date,last_sitemap_lastmod');
      expect(sitemapCsv).toContain('gap-list,2026-11-14,2026-11-21,2026-11-21T12:00:00+02:00');
      const listBooksCsv = parseGz(byTable.get('list_books')!.path);
      expect(listBooksCsv.split('\n')[0]).toBe('list_id,book_id,first_seen,last_seen,gone_at,votes,score,position,reported_rank');
      expect(listBooksCsv).toContain('lb-list,170448,2026-11-24T08:00:00Z,2026-11-25T10:00:00Z,,32,3070,1,1');
      const popCsv = parseGz(byTable.get('popular_by_date_book')!.path);
      expect(popCsv.split('\n')[0]).toBe('page_key,book_id,rank,title,work_id,stats_ratings,stats_reviews,stats_avg,scraped_at');
      expect(popCsv).toContain('2026-08,170448');
      const tailCsv = parseGz(byTable.get('tag_tail_scrapes')!.path);
      expect(tailCsv.split('\n')[0]).toBe('tag_name,last_scraped,last_page_seen,books_added,authors_added');
      expect(tailCsv).toContain('to-read,2026-09-01');
      const stateCsv = parseGz(byTable.get('tag_tail_monitor_state')!.path);
      expect(stateCsv.split('\n')[0]).toBe('id,run_started_at,run_completed');
      expect(stateCsv).toContain('run-1,2026-09-01');
    } finally {
      fs.removeSync(outDir);
    }
  });

  it('escapes CSV special characters in field values', async () => {
    const db = getDb();
    const outDir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'grdxesc-'));
    try {
      db.prepare(`INSERT INTO books (id, title, author, published, last_updated)
        VALUES ('esc1', 'A "quoted", "titled" book', 'Some, "Author"', 'Unknown', '2026-08-28')`).run();

      const res = await exportBooksAndAuthors(db, { basename: 'esc', outDir });
      const csv = parseGz(res.booksFile);
      expect(csv).toContain('"A ""quoted"", ""titled"" book","Some, ""Author"""');
    } finally {
      fs.removeSync(outDir);
    }
  });

  it('rejects an empty or unsafe basename', async () => {
    const db = getDb();
    await expect(exportBooksAndAuthors(db, { basename: '' })).rejects.toThrow();
    await expect(exportBooksAndAuthors(db, { basename: '../evil' })).rejects.toThrow();
  });
});

describe('import of new tables (fill-blank, don\'t replace good data)', () => {
  it('keeps a good tag_books position/shelved when the imported row is blank', async () => {
    const db = getDb();
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'grdximp-'));
    try {
      db.prepare(`INSERT INTO tag_books (tag_name, book_id, position, shelved, harvested_at)
        VALUES ('history', '991', 5, 300, '2026-08-01T00:00:00Z')`).run();
      const file = path.join(dir, 'tag_books.csv.gz');
      // Imported row has blank position/shelved (older/fresh scrape) — must not clobber 5/300.
      writeGz(file, 'tag_name,book_id,position,shelved,harvested_at\nhistory,991,,,2026-08-28T00:00:00Z\n');
      const counts = await importData(db, { tagBooksFile: file });
      expect(counts.tagBooksUpdated).toBe(1);
      const row = db.prepare('SELECT * FROM tag_books WHERE tag_name=? AND book_id=?').get('history', '991') as any;
      expect(row.position).toBe(5);
      expect(row.shelved).toBe(300);
      expect(row.harvested_at).toBe('2026-08-28T00:00:00Z');
    } finally {
      fs.removeSync(dir);
    }
  });

  it('inserts a new tag_books row when absent', async () => {
    const db = getDb();
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'grdximp2-'));
    try {
      const file = path.join(dir, 'tag_books.csv.gz');
      writeGz(file, 'tag_name,book_id,position,shelved,harvested_at\ngraphic-novels,42,1,,2026-08-28T00:00:00Z\n');
      const counts = await importData(db, { tagBooksFile: file });
      expect(counts.tagBooksInserted).toBe(1);
      const row = db.prepare('SELECT * FROM tag_books WHERE tag_name=? AND book_id=?').get('graphic-novels', '42') as any;
      expect(row.position).toBe(1);
      expect(row.shelved).toBeNull();
    } finally {
      fs.removeSync(dir);
    }
  });

  it("prefers an 'exact' xref kind and never downgrades it", async () => {
    const db = getDb();
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'grdximp3-'));
    try {
      db.prepare(`INSERT INTO genre_tag_xref (genre_name, tag_name, kind) VALUES ('sf', 'science-fiction', 'exact')`).run();
      const file = path.join(dir, 'xref.csv.gz');
      writeGz(file, 'genre_name,tag_name,kind\nsf,science-fiction,cognate\nnew-genre,new-tag,cognate\n');
      const counts = await importData(db, { xrefFile: file });
      expect(counts.xrefUpdated).toBe(1);
      expect(counts.xrefInserted).toBe(1);
      expect((db.prepare('SELECT kind FROM genre_tag_xref WHERE genre_name=? AND tag_name=?').get('sf', 'science-fiction') as any).kind).toBe('exact');
      expect((db.prepare('SELECT kind FROM genre_tag_xref WHERE genre_name=? AND tag_name=?').get('new-genre', 'new-tag') as any).kind).toBe('cognate');
    } finally {
      fs.removeSync(dir);
    }
  });

  it('keeps the newest genre first_seen oldest / last_updated newest', async () => {
    const db = getDb();
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'grdximp4-'));
    try {
      db.prepare(`INSERT INTO genres (name, member_count, first_seen, last_updated)
        VALUES ('fantasy', 500000, '2026-06-01', '2026-08-01')`).run();
      const file = path.join(dir, 'genres.csv.gz');
      writeGz(file, 'name,member_count,first_seen,last_updated\nfantasy,999999,2026-09-01,2026-09-01\n');
      const counts = await importData(db, { genresFile: file });
      expect(counts.genresUpdated).toBe(1);
      const row = db.prepare('SELECT * FROM genres WHERE name=?').get('fantasy') as any;
      expect(row.member_count).toBe(500000); // fill-blank-only: existing good value kept
      expect(row.first_seen).toBe('2026-06-01'); // oldest kept
      expect(row.last_updated).toBe('2026-09-01'); // newest kept
    } finally {
      fs.removeSync(dir);
    }
  });
});

describe('export → import round-trip preserves new tables and columns', () => {
  it('restores books.first_seen/requires_auth/fail_count, authors.stats, book_page, tag_stats, and lists', async () => {
    const db = getDb();
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'grdxrt-'));
    try {
      db.prepare(`INSERT INTO books (id, title, author, author_id, ratings, avg_rating, published, last_updated, requires_auth, is_bad, fail_count, work_id, first_seen)
        VALUES ('rt1', 'Round Trip', 'George Orwell', '3706', 100, 4.0, '1945', '2026-08-01', 1, 0, 4, 'w1', '2026-01-01')`).run();
      db.prepare(`INSERT INTO authors (name, id, slug, last_seen, num_ratings)
        VALUES ('Round Trip Author', 'rt3706', 'rt3706.Round_Trip_Author', '2026-08-28', 10)`).run();
      db.prepare(`INSERT INTO book_page (book_id, publisher, isbn13, format, language, editions_count, scraped_at)
        VALUES ('rt1', 'Secker', '9781234567897', 'Hardback', 'English', 5, '2026-09-05T00:00:00Z')`).run();
      db.prepare(`INSERT INTO tag_stats (tag_name, last_page_seen, estimate_page, estimate_source, updated)
        VALUES ('fiction', 7, 12, 'ratio', '2026-09-01T00:00:00Z')`).run();
      db.prepare(`INSERT INTO lists (list_id, title, last_count, seen_book_ids, ingested, discovery_page, url)
        VALUES ('l1', 'List One', 10, '["3","4"]', 0, 1, 'https://example.com/1')`).run();
      db.prepare(`INSERT INTO list_meta (list_id, num_books, num_voters, num_likes, num_changed, last_changed, first_seen, last_seen)
        VALUES ('l1', 10, 5, 2, 2, '2026-09-02T00:00:00Z', '2026-09-01T00:00:00Z', '2026-09-03T00:00:00Z')`).run();

      const res = await exportBooksAndAuthors(db, { basename: 'rt', outDir: dir });

      db.exec('DELETE FROM books; DELETE FROM authors; DELETE FROM tag_books; DELETE FROM genres; DELETE FROM genre_tag_xref; DELETE FROM book_page; DELETE FROM tag_stats; DELETE FROM lists; DELETE FROM list_meta;');

      const byTable = new Map(res.files.map(f => [f.table, f.path]));
      const counts = await importData(db, {
        booksFile: byTable.get('books')!,
        authorsFile: byTable.get('authors')!,
        tagBooksFile: byTable.get('tag_books')!,
        genresFile: byTable.get('genres')!,
        xrefFile: byTable.get('genre_tag_xref')!,
        bookPageFile: byTable.get('book_page')!,
        tagStatsFile: byTable.get('tag_stats')!,
        listsFile: byTable.get('lists')!,
        listMetaFile: byTable.get('list_meta')!,
      });

      // The shared test DB already holds rows from earlier tests, so the exports
// contain more than just this test's fixtures; the row-level assertions below
// are what pin the round-trip behavior.
      expect(counts.booksInserted).toBeGreaterThanOrEqual(1);
      expect(counts.authorsInserted).toBeGreaterThanOrEqual(1);
      expect(counts.bookPagesInserted).toBeGreaterThanOrEqual(1);
      expect(counts.tagStatsInserted).toBeGreaterThanOrEqual(1);
      expect(counts.listsInserted).toBeGreaterThanOrEqual(1);

      const book = db.prepare('SELECT * FROM books WHERE id=?').get('rt1') as any;
      expect(book.first_seen).toBe('2026-01-01'); // preserved, not re-stamped to import time
      expect(book.last_updated).toBe('2026-08-01'); // imported stamp preserved, not re-stamped
      expect(book.requires_auth).toBe(1);
      expect(book.fail_count).toBe(4);
      expect(book.work_id).toBe('w1');
      const author = db.prepare('SELECT * FROM authors WHERE name=?').get('Round Trip Author') as any;
      expect(author.first_seen).toBeNull(); // not exported in the fixture (null)
      const page = db.prepare('SELECT * FROM book_page WHERE book_id=?').get('rt1') as any;
      expect(page.publisher).toBe('Secker');
      expect(page.isbn13).toBe('9781234567897');
      expect(page.editions_count).toBe(5);
      const ts = db.prepare('SELECT * FROM tag_stats WHERE tag_name=?').get('fiction') as any;
      expect(ts.last_page_seen).toBe(7);
      expect(ts.estimate_source).toBe('ratio');
      const list = db.prepare('SELECT * FROM lists WHERE list_id=?').get('l1') as any;
      expect(JSON.parse(list.seen_book_ids)).toEqual(['3', '4']);
      expect(list.ingested).toBe(0);
      const listMeta = db.prepare('SELECT * FROM list_meta WHERE list_id=?').get('l1') as any;
      expect(listMeta.num_changed).toBe(2);
      expect(listMeta.last_changed).toBe('2026-09-02T00:00:00Z');
    } finally {
      fs.removeSync(dir);
    }
  });

  it('keeps newest book_page metrics without erasing facts, and unions lists.seen_book_ids on re-import', async () => {
    const db = getDb();
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'grdxrt2-'));
    try {
      db.prepare(`INSERT INTO book_page (book_id, publisher, scraped_at)
        VALUES ('7', 'Old House', '2026-09-01T00:00:00Z')`).run();
      db.prepare(`INSERT INTO lists (list_id, title, last_count, seen_book_ids, ingested, discovery_page, url)
        VALUES ('l9', 'Nine', 2, '["1","2"]', 1, 2, 'https://example.com/9')`).run();

      // Newer scrape advances the timestamp but keeps the nonblank publisher;
      // older scrape is skipped entirely.
      const newer = path.join(dir, 'bp_newer.csv.gz');
      writeGz(newer, 'book_id,publisher,isbn13,isbn10,asin,format,language,description,series,reviews_count,ratings_dist,currently_reading,to_read,editions_count,scraped_at\n7,New House,,,,,,,,,,,,,2026-09-10T00:00:00Z\n');
      const counts = await importData(db, { bookPageFile: newer });
      expect(counts.bookPagesUpdated).toBe(1);
      const kept = db.prepare('SELECT publisher, scraped_at FROM book_page WHERE book_id=?').get('7') as any;
      expect(kept.publisher).toBe('Old House');
      expect(kept.scraped_at).toBe('2026-09-10T00:00:00Z');

      const older = path.join(dir, 'bp_older.csv.gz');
      writeGz(older, 'book_id,publisher,isbn13,isbn10,asin,format,language,description,series,reviews_count,ratings_dist,currently_reading,to_read,editions_count,scraped_at\n7,Stale House,,,,,,,,,,,,,2026-08-01T00:00:00Z\n');
      const counts2 = await importData(db, { bookPageFile: older });
      expect(counts2.bookPagesSkipped).toBe(1);
      expect((db.prepare('SELECT publisher FROM book_page WHERE book_id=?').get('7') as any).publisher).toBe('Old House');

      // lists.seen_book_ids union: merged with existing set.
      const listsFile = path.join(dir, 'lists.csv.gz');
      writeGz(listsFile, 'list_id,title,last_count,seen_book_ids,ingested,discovery_page,url\nl9,Nine,3,["3"],1,5,https://example.com/9\n');
      const counts3 = await importData(db, { listsFile });
      expect(counts3.listsUpdated).toBe(1);
      const list = db.prepare('SELECT seen_book_ids FROM lists WHERE list_id=?').get('l9') as any;
      expect(JSON.parse(list.seen_book_ids)).toEqual(['1', '2', '3']);
    } finally {
      fs.removeSync(dir);
    }
  });
});

describe('CSV round-trip with embedded newlines and the new tables', () => {
  it('round-trips a book_page.description containing newlines', async () => {
    const db = getDb();
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'grdxml-'));
    try {
      const desc = 'Line one\nLine two, with comma\n"quoted"';
      db.prepare(`INSERT INTO book_page (book_id, publisher, description, scraped_at) VALUES ('ml1', 'Pub', ?, '2026-09-09T00:00:00Z')`).run(desc);

      const res = await exportBooksAndAuthors(db, { basename: 'ml', outDir: dir });
      db.exec('DELETE FROM book_page;');

      const byTable = new Map(res.files.map(f => [f.table, f.path]));
      await importData(db, { bookPageFile: byTable.get('book_page')! });

      const row = db.prepare('SELECT * FROM book_page WHERE book_id=?').get('ml1') as any;
      expect(row.description).toBe(desc);
      expect(row.publisher).toBe('Pub');
    } finally {
      fs.removeSync(dir);
    }
  });

  it('round-trips popular_by_date_book, tag_tail_scrapes, and tag_tail_monitor_state', async () => {
    const db = getDb();
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'grdxrt3-'));
    try {
      db.prepare(`INSERT INTO popular_by_date_book (page_key, book_id, rank, title, work_id, stats_ratings, stats_reviews, stats_avg, scraped_at)
        VALUES ('f:2026-08', 'pop1', 3, 'Popular One', 'w9', 100, 10, 4.1, '2026-09-01T00:00:00Z')`).run();
      db.prepare(`INSERT INTO tag_tail_scrapes (tag_name, last_scraped, last_page_seen, books_added, authors_added)
        VALUES ('hist-rt', '2026-09-01T00:00:00Z', 12, 5, 3)`).run();
      db.prepare(`INSERT INTO tag_tail_monitor_state (id, run_started_at, run_completed)
        VALUES ('run-rt', '2026-09-01T00:00:00Z', 1)`).run();

      const res = await exportBooksAndAuthors(db, { basename: 'rt3', outDir: dir });
      db.exec('DELETE FROM popular_by_date_book; DELETE FROM tag_tail_scrapes; DELETE FROM tag_tail_monitor_state;');

      const byTable = new Map(res.files.map(f => [f.table, f.path]));
      const counts = await importData(db, {
        popularByDateFile: byTable.get('popular_by_date_book')!,
        tagTailsFile: byTable.get('tag_tail_scrapes')!,
        tagTailStateFile: byTable.get('tag_tail_monitor_state')!,
      });
      expect(counts.popularByDateInserted).toBeGreaterThanOrEqual(1);
      expect(counts.tagTailsInserted).toBeGreaterThanOrEqual(1);
      expect(counts.tagTailStateInserted).toBeGreaterThanOrEqual(1);

      const pop = db.prepare('SELECT * FROM popular_by_date_book WHERE book_id=?').get('pop1') as any;
      expect(pop.rank).toBe(3);
      expect(pop.title).toBe('Popular One');
      expect(pop.stats_avg).toBe(4.1);
      const tail = db.prepare('SELECT * FROM tag_tail_scrapes WHERE tag_name=?').get('hist-rt') as any;
      expect(tail.last_page_seen).toBe(12);
      expect(tail.books_added).toBe(5);
      const st = db.prepare('SELECT * FROM tag_tail_monitor_state WHERE id=?').get('run-rt') as any;
      expect(st.run_completed).toBe(1);
    } finally {
      fs.removeSync(dir);
    }
  });

  it('imports two distinct ids sharing a name (collision a name-PK table cannot represent)', async () => {
    const db = getDb();
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'grcol-'));
    try {
      const file = path.join(dir, 'authors.csv.gz');
      writeGz(file, [
        'id,name,slug,last_seen,num_ratings',
        'col100,Alex Smith,col100.Alex_Smith,2026-01-01,5',
        'col200,Alex Smith,col200.Alex_Smith,2026-01-02,7',
      ].join('\n'));
      const counts = { authorsInserted: 0, authorsUpdated: 0 } as any;
      await importAuthorsFile(db, file, counts);
      const first = db.prepare("SELECT id FROM authors WHERE name='Alex Smith' ORDER BY id").all() as { id: string }[];
      expect(first.map((r) => r.id)).toEqual(['col100', 'col200']);

      await importAuthorsFile(db, file, counts);
      const again = db.prepare("SELECT COUNT(*) AS n FROM authors WHERE name='Alex Smith'").get() as { n: number };
      expect(again.n).toBe(2);
    } finally {
      fs.removeSync(dir);
    }
  });

  it('round-trips list_tags with from_sidebar/from_directory provenance preserved', async () => {
    const db = getDb();
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'grltprv-'));
    try {
      db.prepare(`INSERT INTO list_tags (list_id, tag_name, first_seen, last_seen, from_sidebar, from_directory)
        VALUES ('ltp', 'side', '2026-01-01', '2026-01-05', 1, 0)`) .run();
      db.prepare(`INSERT INTO list_tags (list_id, tag_name, first_seen, last_seen, from_sidebar, from_directory)
        VALUES ('ltp', 'both', '2026-02-02', '2026-02-03', 1, 1)`) .run();

      const res = await exportBooksAndAuthors(db, { basename: 'ltp', outDir: dir });
      db.exec('DELETE FROM list_tags;');
      const byTable = new Map(res.files.map(f => [f.table, f.path]));
      const counts = await importData(db, { listTagsFile: byTable.get('list_tags')! });
      expect(counts.listTagsInserted).toBe(2);

      const side = db.prepare('SELECT * FROM list_tags WHERE tag_name=?').get('side') as any;
      expect(side.from_sidebar).toBe(1);
      expect(side.from_directory).toBe(0);
      const both = db.prepare('SELECT * FROM list_tags WHERE tag_name=?').get('both') as any;
      expect(both.from_sidebar).toBe(1);
      expect(both.from_directory).toBe(1);

      // A directory-only export must NOT clear an existing sidebar flag.
      db.prepare('UPDATE list_tags SET from_sidebar=1 WHERE tag_name=?').run('both');
      const again = await importData(db, { listTagsFile: byTable.get('list_tags')! });
      expect(again.listTagsUpdated).toBe(2);
      expect((db.prepare('SELECT * FROM list_tags WHERE tag_name=?').get('both') as any).from_sidebar).toBe(1);
    } finally {
      fs.removeSync(dir);
    }
  });

  it('round-trips author_slugs and list_tag_walk_history', async () => {
    const db = getDb();
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'grashu-'));
    try {
      db.prepare(`INSERT INTO author_slugs (author_id, slug, name, first_seen, last_seen)
        VALUES ('as1', 'as1.slug', 'Alice', '2026-01-01', '2026-01-05')`) .run();
      db.prepare(`INSERT INTO list_tag_walk_history (tag_name, first_walked, last_walked, num_walks, num_lists)
        VALUES ('walkhist', '2026-03-01', '2026-03-04', 2, 12)`) .run();

      const res = await exportBooksAndAuthors(db, { basename: 'ash', outDir: dir });
      db.exec('DELETE FROM author_slugs; DELETE FROM list_tag_walk_history;');
      const byTable = new Map(res.files.map(f => [f.table, f.path]));
      const counts = await importData(db, {
        authorSlugsFile: byTable.get('author_slugs')!,
        listTagWalkHistoryFile: byTable.get('list_tag_walk_history')!,
      });
      expect(counts.authorSlugsInserted).toBe(1);
      expect(counts.listTagWalkHistoryInserted).toBe(1);

      const slug = db.prepare('SELECT * FROM author_slugs WHERE author_id=?').get('as1') as any;
      expect(slug.name).toBe('Alice');
      expect(slug.first_seen).toBe('2026-01-01');
      expect(slug.last_seen).toBe('2026-01-05');
      const hist = db.prepare('SELECT * FROM list_tag_walk_history WHERE tag_name=?').get('walkhist') as any;
      expect(hist.num_walks).toBe(2);
      expect(hist.num_lists).toBe(12);
    } finally {
      fs.removeSync(dir);
    }
  });

  it('round-trips list_sitemap_lists and never moves the ledger backwards on replay', async () => {
    const db = getDb();
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'grdxsl-'));
    try {
      db.exec('DELETE FROM list_sitemap_lists;');
      db.prepare(`INSERT INTO list_sitemap_lists (list_id, first_sitemap_date, last_sitemap_date, last_sitemap_lastmod)
        VALUES ('sl-roundtrip', '2026-11-14', '2026-11-21', '2026-11-21T12:00:00+02:00')`).run();

      const res = await exportBooksAndAuthors(db, { basename: 'sl', outDir: dir });
      db.exec('DELETE FROM list_sitemap_lists;');
      const byTable = new Map(res.files.map(f => [f.table, f.path]));
      const counts = await importData(db, { listSitemapListsFile: byTable.get('list_sitemap_lists')! });
      expect(counts.listSitemapListsInserted).toBeGreaterThanOrEqual(1);

      const row = db.prepare('SELECT * FROM list_sitemap_lists WHERE list_id=?').get('sl-roundtrip') as any;
      expect(row.first_sitemap_date).toBe('2026-11-14');
      expect(row.last_sitemap_date).toBe('2026-11-21');
      expect(row.last_sitemap_lastmod).toBe('2026-11-21T12:00:00+02:00');

      const older = path.join(dir, 'older.csv.gz');
      writeGz(older, 'list_id,first_sitemap_date,last_sitemap_date,last_sitemap_lastmod\nsl-roundtrip,2026-11-15,2026-11-20,2026-11-20T00:00:00Z\n');
      const replay = await importData(db, { listSitemapListsFile: older });
      expect(replay.listSitemapListsUpdated).toBe(1);
      const after = db.prepare('SELECT * FROM list_sitemap_lists WHERE list_id=?').get('sl-roundtrip') as any;
      expect(after).toEqual(row);
    } finally {
      fs.removeSync(dir);
    }
  });

  it('round-trips list_books and keeps newer sightings on replay', async () => {
    const db = getDb();
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'grdxlb-'));
    try {
      db.exec("DELETE FROM list_books WHERE list_id = 'lb-roundtrip';");
      db.prepare(`INSERT INTO list_books (list_id, book_id, first_seen, last_seen, gone_at, votes, score, position, reported_rank)
        VALUES ('lb-roundtrip', '42', '2026-11-24T08:00:00Z', '2026-11-25T10:00:00Z', NULL, 32, 3070, 1, 1)`).run();

      const res = await exportBooksAndAuthors(db, { basename: 'lb', outDir: dir });
      db.exec("DELETE FROM list_books WHERE list_id = 'lb-roundtrip';");
      const byTable = new Map(res.files.map(f => [f.table, f.path]));
      const counts = await importData(db, { listBooksFile: byTable.get('list_books')! });
      expect(counts.listBooksInserted).toBeGreaterThanOrEqual(1);

      const row = db.prepare("SELECT * FROM list_books WHERE list_id = 'lb-roundtrip' AND book_id = '42'").get() as any;
      expect(row).toEqual({
        list_id: 'lb-roundtrip', book_id: '42',
        first_seen: '2026-11-24T08:00:00Z', last_seen: '2026-11-25T10:00:00Z', gone_at: null,
        votes: 32, score: 3070, position: 1, reported_rank: 1,
      });

      const older = path.join(dir, 'older-list-books.csv.gz');
      writeGz(older, 'list_id,book_id,first_seen,last_seen,gone_at,votes,score,position,reported_rank\nlb-roundtrip,42,2026-11-24T08:00:00Z,2026-11-24T09:00:00Z,2026-11-24T10:00:00Z,1,10,2,2\n');
      const replay = await importData(db, { listBooksFile: older });
      expect(replay.listBooksUpdated).toBe(1);
      expect(db.prepare("SELECT * FROM list_books WHERE list_id = 'lb-roundtrip' AND book_id = '42'").get()).toEqual(row);
    } finally {
      fs.removeSync(dir);
    }
  });

  it('accounts for every schema table in EXPORT_TABLES or EXCLUDED_TABLES', () => {
    const db = getDb();
    const schemaTables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map(r => r.name);
    const covered = new Set<string>([...EXPORT_TABLES, ...EXCLUDED_TABLES]);
    expect(schemaTables.filter(t => !covered.has(t))).toEqual([]);
    for (const t of EXPORT_TABLES) expect([...EXCLUDED_TABLES]).not.toContain(t);
    // list_tag_walks is the retiring legacy per-(tag,list) membership table:
    // excluded (never exported), not exported (a receiver can't import it).
    expect(EXPORT_TABLES).not.toContain('list_tag_walks');
    expect(EXCLUDED_TABLES).toContain('list_tag_walks');

    // The report-facing sitemap membership ledger is shared; snapshot/check
    // bookkeeping stays operational. Neither legacy work/list tag tables move.
    expect(EXPORT_TABLES).toContain('list_sitemap_lists');
    expect(EXCLUDED_TABLES).not.toContain('list_sitemap_lists');
    for (const t of ['list_sitemap_snapshots', 'list_checks', 'list_check_events']) {
      expect(EXCLUDED_TABLES).toContain(t);
      expect(EXPORT_TABLES).not.toContain(t);
    }
    expect(EXCLUDED_TABLES).toContain('work_tag_books');
  });
});
