import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

// Redirect storage to an isolated temp database BEFORE db.ts is imported.
vi.hoisted(() => {
  const tmp = process.env.TMPDIR || process.env.TMP || '/tmp';
  process.env.GOODREADS_DB_PATH = `${tmp}/goodreads-annual-vote-test-${process.pid}-${Date.now()}.db`;
});

import { closeDb, getDb } from './db.ts';
import { selectAnnualTargetBooksForYears } from './listVotePlan.ts';

afterAll(() => {
  closeDb();
  fs.rmSync(process.env.GOODREADS_DB_PATH as string, { force: true });
  fs.rmSync(`${process.env.GOODREADS_DB_PATH}-wal`, { force: true });
  fs.rmSync(`${process.env.GOODREADS_DB_PATH}-shm`, { force: true });
});

function insertBook(
  id: string,
  options: {
    title?: string;
    author?: string;
    authorId?: string;
    workId?: string;
    ratings?: number;
    avgRating?: number;
    published?: string;
    isBad?: number;
  } = {},
): void {
  const db = getDb();
  db.prepare(
    `INSERT INTO books (id, title, author, author_id, work_id, ratings, avg_rating, published, is_bad, last_updated)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    options.title ?? `Book ${id}`,
    options.author ?? 'Author',
    options.authorId ?? 'a1',
    options.workId ?? `w${id}`,
    options.ratings ?? 0,
    options.avgRating ?? 4,
    options.published ?? '1942',
    options.isBad ?? 0,
    '2026-01-01T00:00:00.000Z',
  );
}

function insertPage(bookId: string, isbn13: string | null = null, isbn10: string | null = null): void {
  getDb().prepare(
    'INSERT INTO book_page (book_id, language, isbn13, isbn10, scraped_at) VALUES (?, ?, ?, ?, ?)',
  ).run(bookId, 'English', isbn13, isbn10, '2026-01-01T00:00:00.000Z');
}

describe('selectAnnualTargetBooksForYears', () => {
  it('uses the work representative and ranks all English works by ratings count', () => {
    // Same work, two editions: the higher-ratings edition (101) is representative.
    insertBook('100', { title: 'Work A', workId: 'wa', ratings: 100, published: '1942' });
    insertBook('101', { title: 'Work A', workId: 'wa', ratings: 500, published: '1942' });
    insertPage('100', '9780000000100');
    insertPage('101', '9780000000101');
    // No ISBN: still appears in the ordered target list, then gets skipped.
    insertBook('200', { title: 'Work B', workId: 'wb', ratings: 5000, published: '1942' });
    insertPage('200');
    // Duplicate normalized title/author across different work ids collapses to 400.
    insertBook('300', { title: 'Shared Title', workId: 'wc', ratings: 50, published: '1942' });
    insertPage('300', '9780000000300');
    insertBook('400', { title: 'Shared Title', workId: 'wd', ratings: 70, published: '1942' });
    insertPage('400', '9780000000400');
    // Different year.
    insertBook('500', { title: 'Work E', workId: 'we', ratings: 9000, published: '1943' });
    insertPage('500', '9780000000500');
    // is_bad rows are skipped.
    insertBook('600', { title: 'Work F', workId: 'wf', ratings: 8000, published: '1942', isBad: 1 });
    insertPage('600', '9780000000600');
    insertBook('700', { title: 'Work G', workId: 'wg', ratings: 4000, published: '1942' });
    insertPage('700', '9780000000700');

    const byYear = selectAnnualTargetBooksForYears([1942, 1943]);
    expect(byYear.get(1943)?.map((b) => b.bookId)).toEqual(['500']);
    const targets = byYear.get(1942)!;
    expect(targets.map((b) => b.bookId)).toEqual(['200', '700', '101', '400']);
    expect(targets[0].preferredIsbn).toBeNull();
    expect(targets[1].preferredIsbn).toBe('9780000000700');
  });
});
