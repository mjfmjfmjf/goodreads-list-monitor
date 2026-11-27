import Database from 'better-sqlite3';
import fs from 'fs-extra';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const tmp = process.env.TMPDIR || process.env.TMP || '/tmp';
  process.env.GOODREADS_DB_PATH = `${tmp}/goodreads-statement-cache-${process.pid}-${Date.now()}.db`;
});

import { cachedPrepare, closeDb, getDb } from './db.ts';
import { syncAuthorsToCache } from './storage.ts';

const DB_FILE = process.env.GOODREADS_DB_PATH!;

beforeAll(() => {
  getDb();
});

afterAll(() => {
  closeDb();
  delete process.env.GOODREADS_DB_PATH;
  for (const suffix of ['', '-wal', '-shm']) fs.removeSync(DB_FILE + suffix);
});

describe('prepared-statement cache', () => {
  it('reuses one statement per SQL per connection and sees fresh rows', () => {
    const db = getDb();
    db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES ('cookie', ?)").run('first');

    const stmt = cachedPrepare(db, "SELECT value FROM config WHERE key = 'cookie'");
    expect(cachedPrepare(db, "SELECT value FROM config WHERE key = 'cookie'")).toBe(stmt);
    expect(cachedPrepare(db, "SELECT value FROM config WHERE key = 'userId'")).not.toBe(stmt);
    expect((stmt.get() as any).value).toBe('first');

    db.prepare("UPDATE config SET value = ? WHERE key = 'cookie'").run('second');
    expect((stmt.get() as any).value).toBe('second');
  });

  it('does not share statements across connections', () => {
    const primary = getDb();
    const other = new Database(DB_FILE);
    try {
      const sql = 'SELECT value FROM config WHERE key = ?';
      expect(cachedPrepare(other, sql)).not.toBe(cachedPrepare(primary, sql));
    } finally {
      other.close();
    }
  });

  it('keeps repeated author syncs from preparing new statements', () => {
    const db = getDb();
    const books = Array.from({ length: 25 }, (_, i) => ({
      id: String(i + 1),
      title: `Book ${i + 1}`,
      author: `Author ${i + 1}`,
      authorId: `cache${i + 1}`,
      authorSlug: `cache${i + 1}.author`,
    }));
    syncAuthorsToCache(books, {}, 'statement-cache-test');

    const prepareSpy = vi.spyOn(db, 'prepare');
    try {
      syncAuthorsToCache(books, {}, 'statement-cache-test');
      syncAuthorsToCache(books, {}, 'statement-cache-test');
      expect(prepareSpy).not.toHaveBeenCalled();
    } finally {
      prepareSpy.mockRestore();
    }
  });
});
