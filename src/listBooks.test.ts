import fs from 'fs-extra';
import os from 'os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const tmp = process.env.TMPDIR || process.env.TMP || os.tmpdir();
  process.env.GOODREADS_DB_PATH = `${tmp}/goodreads-listbooks-${process.pid}-${Date.now()}.db`;
});

import { closeDb, getDb } from './db.ts';
import { importData } from './importData.ts';
import {
  globalListPosition,
  markListBooksReconciled,
  reconcileListBooks,
  upsertListBook,
} from './listBooks.ts';

const DB_FILE = process.env.GOODREADS_DB_PATH!;
const T1 = '2026-11-25T10:00:00Z';
const T2 = '2026-11-25T12:00:00Z';
const T3 = '2026-11-25T14:00:00Z';
const T4 = '2026-11-25T16:00:00Z';
const CSV_HEADER = 'list_id,book_id,first_seen,last_seen,gone_at,votes,score,position,reported_rank';

function writeGz(file: string, csv: string): void {
  fs.writeFileSync(file, zlib.gzipSync(Buffer.from(csv, 'utf8')));
}

afterAll(() => {
  closeDb();
  delete process.env.GOODREADS_DB_PATH;
  for (const suffix of ['', '-wal', '-shm']) fs.removeSync(DB_FILE + suffix);
});

beforeEach(() => {
  const db = getDb();
  db.exec('DELETE FROM list_books');
  db.exec('DELETE FROM list_scrapes');
});

function row(listId = 'list-1', bookId = 'book-1'): any {
  return getDb().prepare('SELECT * FROM list_books WHERE list_id = ? AND book_id = ?').get(listId, bookId);
}

describe('globalListPosition', () => {
  it('turns a page-local ordinal into a counted global position', () => {
    expect([globalListPosition(1, 1), globalListPosition(1, 100), globalListPosition(9, 1)]).toEqual([1, 100, 801]);
  });
});

describe('upsertListBook', () => {
  it('records first/last seen and all four observation metrics', () => {
    upsertListBook({
      listId: 'list-1', bookId: 'book-1', seenAt: T1,
      votes: 32, score: 3070, position: 1, reportedRank: 1,
    });
    expect(row()).toMatchObject({
      list_id: 'list-1', book_id: 'book-1',
      first_seen: T1, last_seen: T1, gone_at: null,
      votes: 32, score: 3070, position: 1, reported_rank: 1,
    });
  });

  it('a newer sighting refreshes metrics and clears gone_at', () => {
    upsertListBook({ listId: 'list-1', bookId: 'book-1', seenAt: T1, votes: 2, score: 10, position: 5, reportedRank: 5 });
    getDb().prepare("UPDATE list_books SET gone_at = ? WHERE list_id = ? AND book_id = ?").run(T2, 'list-1', 'book-1');

    upsertListBook({ listId: 'list-1', bookId: 'book-1', seenAt: T3, votes: 9, score: 90, position: 8, reportedRank: 8 });

    expect(row()).toMatchObject({
      first_seen: T1, last_seen: T3, gone_at: null,
      votes: 9, score: 90, position: 8, reported_rank: 8,
    });
  });

  it('an older replay cannot overwrite newer metrics or resurrect a gone book', () => {
    upsertListBook({ listId: 'list-1', bookId: 'book-1', seenAt: T2, votes: 9, score: 90, position: 8, reportedRank: 8 });
    getDb().prepare("UPDATE list_books SET gone_at = ? WHERE list_id = ? AND book_id = ?").run(T2, 'list-1', 'book-1');

    upsertListBook({ listId: 'list-1', bookId: 'book-1', seenAt: T1, votes: 1, score: 10, position: 2, reportedRank: 2 });

    expect(row()).toMatchObject({
      first_seen: T1, last_seen: T2, gone_at: T2,
      votes: 9, score: 90, position: 8, reported_rank: 8,
    });
  });

  it('NULL metrics on a newer sighting preserve previously known values', () => {
    upsertListBook({ listId: 'list-1', bookId: 'book-1', seenAt: T1, votes: 5, score: 100, position: 3, reportedRank: 3 });
    upsertListBook({ listId: 'list-1', bookId: 'book-1', seenAt: T2, votes: null, score: null });

    expect(row()).toMatchObject({
      last_seen: T2, votes: 5, score: 100, position: 3, reported_rank: 3,
    });
  });
});

describe('reconcileListBooks', () => {
  it('marks only stale active rows and never re-stamps an existing gone_at', () => {
    upsertListBook({ listId: 'list-1', bookId: 'stale', seenAt: T1 });
    upsertListBook({ listId: 'list-1', bookId: 'seen', seenAt: T2 });
    upsertListBook({ listId: 'list-1', bookId: 'already-gone', seenAt: T1 });
    getDb().prepare("UPDATE list_books SET gone_at = ? WHERE book_id = ?").run(T1, 'already-gone');

    expect(reconcileListBooks('list-1', { now: T3, walkStartedAt: T2 })).toBe(1);
    expect(row('list-1', 'stale').gone_at).toBe(T3);
    expect(row('list-1', 'seen').gone_at).toBeNull();
    expect(row('list-1', 'already-gone').gone_at).toBe(T1);

    expect(reconcileListBooks('list-1', { now: T4, walkStartedAt: T2 })).toBe(0);
    expect(row('list-1', 'stale').gone_at).toBe(T3);
  });
});

describe('markListBooksReconciled', () => {
  it('stamps both ledgers without changing num_scraped', () => {
    const db = getDb();
    db.prepare(`
      INSERT INTO list_scrapes (list_id, list_name, first_scraped, last_scraped, num_scraped)
      VALUES (?, ?, ?, ?, ?)
    `).run('list-1', 'Test list', T1, T1, 2);
    db.exec(`
      CREATE TABLE IF NOT EXISTS list_walk (
        list_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        scraped_at TEXT NOT NULL,
        last_reconciled_at TEXT,
        reachable_capped INTEGER NOT NULL DEFAULT 0
      )
    `);
    db.prepare('INSERT INTO list_walk (list_id, status, scraped_at) VALUES (?, ?, ?)').run('list-1', 'done', T1);

    markListBooksReconciled('list-1', { at: T3, reachableCapped: true });

    const scrape = db.prepare('SELECT * FROM list_scrapes WHERE list_id = ?').get('list-1') as any;
    expect(scrape).toMatchObject({ last_reconciled_at: T3, reachable_capped: 1, num_scraped: 2 });
    const walk = db.prepare('SELECT * FROM list_walk WHERE list_id = ?').get('list-1') as any;
    expect(walk).toMatchObject({ last_reconciled_at: T3, reachable_capped: 1 });
  });

  it('creates a ledger-only list_scrapes row when none exists', () => {
    const db = getDb();
    markListBooksReconciled('cap-only', { at: T3, reachableCapped: true });
    const scrape = db.prepare('SELECT * FROM list_scrapes WHERE list_id = ?').get('cap-only') as any;
    expect(scrape).toMatchObject({
      first_scraped: T3, last_scraped: T3,
      last_reconciled_at: T3, reachable_capped: 1,
    });
    expect(scrape.num_scraped).toBeNull();
  });
});

describe('list_books import merge', () => {
  it('imports rows and only lets a strictly newer sighting change state', async () => {
    const db = getDb();
    const file = path.join(os.tmpdir(), `listbooks-import-${process.pid}-${Date.now()}.csv.gz`);
    try {
      writeGz(file, `${CSV_HEADER}\nimp-list,imp-book,2026-11-24T08:00:00Z,${T2},,32,3070,1,1\n`);
      const first = await importData(db, { listBooksFile: file });
      expect(first.listBooksInserted).toBe(1);
      expect(row('imp-list', 'imp-book')).toMatchObject({
        first_seen: '2026-11-24T08:00:00Z', last_seen: T2, gone_at: null,
        votes: 32, score: 3070, position: 1, reported_rank: 1,
      });

      db.prepare('UPDATE list_books SET gone_at = ? WHERE list_id = ? AND book_id = ?').run(T2, 'imp-list', 'imp-book');
      writeGz(file, `${CSV_HEADER}\nimp-list,imp-book,2026-11-24T08:00:00Z,${T1},2026-11-24T00:00:00Z,1,10,2,2\n`);
      const older = await importData(db, { listBooksFile: file });
      expect(older.listBooksUpdated).toBe(1);
      expect(row('imp-list', 'imp-book')).toMatchObject({
        last_seen: T2, gone_at: T2, votes: 32, score: 3070, position: 1, reported_rank: 1,
      });

      writeGz(file, `${CSV_HEADER}\nimp-list,imp-book,${T1},${T3},,9,90,8,8\n`);
      await importData(db, { listBooksFile: file });
      expect(row('imp-list', 'imp-book')).toMatchObject({
        first_seen: '2026-11-24T08:00:00Z', last_seen: T3, gone_at: null,
        votes: 9, score: 90, position: 8, reported_rank: 8,
      });
    } finally {
      fs.removeSync(file);
    }
  });
});
