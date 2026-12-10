import path from 'path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchWithRetryMock } = vi.hoisted(() => {
  const tmp = process.env.TMPDIR || process.env.TMP || '/tmp';
  process.env.GOODREADS_DB_PATH = `${tmp}/goodreads-listbookbackfill-${process.pid}-${Date.now()}.db`;
  return { fetchWithRetryMock: vi.fn() };
});

// Keep the real utils (connectivity/error helpers) but replace the network call
// so the real scraper page loop can be exercised offline.
vi.mock('./utils.ts', async () => {
  const actual = await vi.importActual<typeof import('./utils.ts')>('./utils.ts');
  return { ...actual, fetchWithRetry: fetchWithRetryMock };
});

import { loadListCheck } from './listChecks.ts';
import {
  formatBackfillMemoryLine,
  runListBookBackfill,
  selectListBookBackfillCandidates,
  type ListBookBackfillOptions,
} from './listBookBackfill.ts';
import { closeDb, DB_PATH, getDb } from './db.ts';
import type { ScrapeListBooksResult } from './scraper.ts';

afterAll(() => {
  closeDb();
});

const NOW = new Date('2026-12-01T00:00:00.000Z');

function reset(): void {
  const db = getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS list_walk (
      list_id TEXT PRIMARY KEY,
      title TEXT,
      status TEXT NOT NULL,
      current_page INTEGER,
      scraped_at TEXT NOT NULL,
      last_reconciled_at TEXT,
      reachable_capped INTEGER NOT NULL DEFAULT 0
    );
    DELETE FROM list_books;
    DELETE FROM list_meta;
    DELETE FROM list_scrapes;
    DELETE FROM lists;
    DELETE FROM list_tags;
    DELETE FROM list_sitemap_lists;
    DELETE FROM list_check_events;
    DELETE FROM list_checks;
    DELETE FROM list_walk;
    DELETE FROM books;
    DELETE FROM authors;
    DELETE FROM author_slugs;
  `);
  fetchWithRetryMock.mockReset();
}

function scrapeRow(listId: string, firstScraped = '2026-01-01T00:00:00.000Z', lastReconciled: string | null = null): void {
  getDb()
    .prepare('INSERT INTO list_scrapes (list_id, list_name, first_scraped, last_scraped, last_reconciled_at) VALUES (?, ?, ?, ?, ?)')
    .run(listId, `List ${listId}`, firstScraped, firstScraped, lastReconciled);
}

function walkRow(listId: string, scrapedAt = '2026-01-01T00:00:00.000Z', lastReconciled: string | null = null): void {
  getDb()
    .prepare('INSERT INTO list_walk (list_id, status, scraped_at, last_reconciled_at) VALUES (?, ?, ?, ?)')
    .run(listId, 'done', scrapedAt, lastReconciled);
}

function metaRow(listId: string, numBooks: number, firstSeen = '2026-01-01T00:00:00.000Z'): void {
  getDb()
    .prepare('INSERT INTO list_meta (list_id, num_books, first_seen, last_seen) VALUES (?, ?, ?, ?)')
    .run(listId, numBooks, firstSeen, firstSeen);
}

function checkRow(listId: string, checkedAt: string, outcome = 'gone'): void {
  getDb()
    .prepare('INSERT INTO list_checks (list_id, checked_at, source, outcome) VALUES (?, ?, ?, ?)')
    .run(listId, checkedAt, 'list_sitemap_monitor', outcome);
}

function fakeResult(over: Partial<ScrapeListBooksResult> = {}): ScrapeListBooksResult {
  return {
    books: [],
    pagesRead: 1,
    completed: true,
    completionReason: 'natural',
    reconcileEligible: true,
    lastStatus: 200,
    ...over,
  };
}

function listPageHtml(bookIds: string[], hasNext: boolean, extraPagination = ''): string {
  const rows = bookIds.map((id, index) => `
    <tr itemscope itemtype="http://schema.org/Book">
      <td class="number">${index + 1}</td>
      <td>
        <a class="bookTitle" itemprop="url" href="/book/show/${id}-slug"><span itemprop="name">Book ${id}</span></a>
        <a class="authorName" href="/author/show/77.Author">Author</a>
        <a class="bookTitle" href="/book/show/${id}-slug">Book ${id}</a>
      </td>
    </tr>`).join('');
  return `<!doctype html><html><head><title>Test List (${bookIds.length} books) | Goodreads</title></head><body>
    <div class="stacked">
      <div>2 books · 10 voters · list created May 1st, 2013 by <a href="/user/show/1-u">U</a>.</div>
      <div>Tags: <a class="actionLinkLite" href="/list/show_tag/fiction">fiction</a></div>
    </div>
    <div id="all_votes"><table class="tableList">${rows}</table></div>
    ${hasNext ? '<div class="pagination"><a class="next_page" href="?page=2">next</a></div>' : extraPagination}
  </body></html>`;
}

describe('test DB isolation', () => {
  it('never opens the production database', () => {
    expect(path.resolve(DB_PATH)).not.toBe(path.join(process.cwd(), 'goodreads.db'));
  });
});

describe('formatBackfillMemoryLine', () => {
  const MIB = 1024 * 1024;

  it('reports heap growth, native buffers, and the retained result count', () => {
    const line = formatBackfillMemoryLine({
      completed: 100,
      total: 1000,
      heapUsedBytes: 256 * MIB,
      heapDeltaBytes: 16 * MIB,
      heapLimitBytes: 512 * MIB,
      rssBytes: 300 * MIB,
      maxRssKb: 310 * 1024,
      externalBytes: 8 * MIB,
      arrayBuffersBytes: 4 * MIB,
      mallocedBytes: 12 * MIB,
      peakMallocBytes: 20 * MIB,
      nativeContexts: 3,
      oldSpaceUsedBytes: 180 * MIB,
      largeSpaceUsedBytes: 40 * MIB,
      results: 88,
    });

    expect(line).toContain('[mem 100/1,000]');
    expect(line).toContain('heap=256.0MiB (+16.0MiB)');
    expect(line).toContain('limit=512.0MiB');
    expect(line).toContain('rss=300.0MiB');
    expect(line).toContain('maxRSS=310.0MiB');
    expect(line).toContain('ext=8.0MiB');
    expect(line).toContain('bufs=4.0MiB');
    expect(line).toContain('malloc=12.0MiB');
    expect(line).toContain('peak=20.0MiB');
    expect(line).toContain('contexts=3');
    expect(line).toContain('old=180.0MiB');
    expect(line).toContain('large=40.0MiB');
    expect(line).toContain('results=88');
  });

  it('shows a negative heap delta', () => {
    const line = formatBackfillMemoryLine({
      completed: 200,
      total: 1000,
      heapUsedBytes: 240 * MIB,
      heapDeltaBytes: -16 * MIB,
      heapLimitBytes: 512 * MIB,
      rssBytes: 300 * MIB,
      maxRssKb: 310 * 1024,
      externalBytes: 8 * MIB,
      arrayBuffersBytes: 4 * MIB,
      mallocedBytes: 12 * MIB,
      peakMallocBytes: 20 * MIB,
      nativeContexts: 3,
      oldSpaceUsedBytes: 180 * MIB,
      largeSpaceUsedBytes: 40 * MIB,
      results: 88,
    });

    expect(line).toContain('heap=240.0MiB (-16.0MiB)');
  });
});

describe('selectListBookBackfillCandidates', () => {
  beforeEach(reset);

  it('orders by earliest discovery and excludes a fresh COALESCE watermark', () => {
    scrapeRow('100', '2026-01-02T00:00:00.000Z');
    scrapeRow('200', '2026-01-01T00:00:00.000Z');
    scrapeRow('300', '2026-01-03T00:00:00.000Z', '2026-11-20T00:00:00.000Z'); // fresh
    walkRow('400', '2026-01-04T00:00:00.000Z', '2026-10-01T00:00:00.000Z'); // stale
    getDb().prepare('INSERT INTO lists (list_id, title) VALUES (?, ?)').run('500', 'List 500');

    expect(selectListBookBackfillCandidates({ now: NOW })).toEqual(['200', '100', '400', '500']);
  });

  it('supports id, size, and stale orders deterministically', () => {
    scrapeRow('100', '2026-01-01T00:00:00.000Z');
    scrapeRow('20', '2026-01-02T00:00:00.000Z');
    scrapeRow('3', '2026-01-03T00:00:00.000Z');
    metaRow('100', 50);
    metaRow('20', 500);
    metaRow('3', 200);

    expect(selectListBookBackfillCandidates({ now: NOW, order: 'id' })).toEqual(['3', '20', '100']);
    expect(selectListBookBackfillCandidates({ now: NOW, order: 'size' })).toEqual(['20', '3', '100']);
  });

  it('puts never-reconciled lists first in stale order', () => {
    scrapeRow('100', '2026-01-01T00:00:00.000Z', '2026-10-15T00:00:00.000Z');
    scrapeRow('200', '2026-01-02T00:00:00.000Z');
    scrapeRow('300', '2026-01-03T00:00:00.000Z', '2026-11-29T00:00:00.000Z'); // fresh

    expect(selectListBookBackfillCandidates({ now: NOW, order: 'stale' })).toEqual(['200', '100']);
  });

  it('restricts to walked ids with --only-walked', () => {
    scrapeRow('100');
    walkRow('200');
    getDb().prepare('INSERT INTO list_sitemap_lists (list_id, first_sitemap_date, last_sitemap_date) VALUES (?, ?, ?)')
      .run('300', '2026-01-01', '2026-01-01');

    expect(selectListBookBackfillCandidates({ now: NOW, onlyWalked: true })).toEqual(['200']);
  });

  it('skips ids confirmed gone in the trailing 30 days but retries older tombstones', () => {
    scrapeRow('100');
    scrapeRow('200');
    scrapeRow('300');
    checkRow('100', '2026-11-20T00:00:00.000Z', 'gone');
    checkRow('200', '2026-10-01T00:00:00.000Z', 'gone');
    checkRow('300', '2026-11-25T00:00:00.000Z', 'ok');

    expect(selectListBookBackfillCandidates({ now: NOW })).toEqual(['200', '300']);
  });
});

describe('runListBookBackfill', () => {
  beforeEach(reset);

  it('does no fetching or writing in a dry run', async () => {
    scrapeRow('100');
    const scrapeList = vi.fn(async () => fakeResult());

    const results = await runListBookBackfill({ dryRun: true, scrapeList });

    expect(results).toEqual([]);
    expect(scrapeList).not.toHaveBeenCalled();
    expect(getDb().prepare('SELECT 1 FROM list_checks WHERE list_id = ?').get('100')).toBeUndefined();
  });

  it('reads every page, honors the page-wait hook, and reconciles a natural finish', async () => {
    scrapeRow('100', '2026-01-01T00:00:00.000Z');
    getDb().prepare(`
      INSERT INTO list_books (list_id, book_id, first_seen, last_seen)
      VALUES (?, ?, ?, ?)
    `).run('100', 'old', '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z');

    fetchWithRetryMock.mockImplementation(async (url: string) => {
      const page = Number(new URL(url).searchParams.get('page') ?? '1');
      return {
        status: 200,
        data: page === 1 ? listPageHtml(['11'], true) : listPageHtml(['22'], false),
      } as any;
    });
    const waitBetweenPages = vi.fn(async () => {});
    const wait = vi.fn(async () => {});

    const results = await runListBookBackfill({ wait, waitBetweenPages });

    expect(results).toMatchObject([{
      listId: '100',
      listName: 'Test List',
      pagesRead: 2,
      books: 2,
      completionReason: 'natural',
      outcome: 'ok',
    }]);
    expect(waitBetweenPages).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
    expect(fetchWithRetryMock).toHaveBeenCalledTimes(2);

    const rows = getDb().prepare('SELECT book_id, gone_at FROM list_books WHERE list_id = ? ORDER BY book_id').all('100') as Array<{ book_id: string; gone_at: string | null }>;
    expect(rows.find((row) => row.book_id === 'old')?.gone_at).not.toBeNull();
    expect(rows.filter((row) => row.book_id === '11' || row.book_id === '22').every((row) => row.gone_at === null)).toBe(true);

    const scrape = getDb().prepare('SELECT last_reconciled_at, reachable_capped FROM list_scrapes WHERE list_id = ?').get('100') as any;
    expect(scrape.last_reconciled_at).not.toBeNull();
    expect(scrape.reachable_capped).toBe(0);
    const meta = getDb().prepare('SELECT num_books FROM list_meta WHERE list_id = ?').get('100') as any;
    expect(meta.num_books).toBe(2);
    const tags = getDb().prepare('SELECT tag_name FROM list_tags WHERE list_id = ?').all('100') as Array<{ tag_name: string }>;
    expect(tags.map((tag) => tag.tag_name)).toEqual(['fiction']);
    expect(selectListBookBackfillCandidates()).toEqual([]);
  });

  it('logs fetch retries without changing the retry decision', async () => {
    scrapeRow('100');
    fetchWithRetryMock.mockImplementation(async (
      _url: string,
      _config: unknown,
      _retries: unknown,
      onFailure?: (error: unknown, attempt: number, willRetry: boolean) => void,
    ) => {
      // Simulate one retryable 202 that the real fetchWithRetry then recovered
      // from; the mock returns the successful page immediately.
      onFailure?.({ response: { status: 202 }, message: 'Received 202 (Accepted) interstitial' }, 0, true);
      return { status: 200, data: listPageHtml(['11'], false) } as any;
    });

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    let loggedLines: string[] = [];
    try {
      await runListBookBackfill({ wait: async () => {}, waitBetweenPages: async () => {} });
      loggedLines = logSpy.mock.calls.map((call) => String(call[0]));
    } finally {
      logSpy.mockRestore();
    }

    const retryLine = loggedLines.find((line) => line.includes('↻ retry'));
    expect(retryLine).toContain('list=100');
    expect(retryLine).toContain('page=1');
    expect(retryLine).toContain('http=202');
    expect(retryLine).toContain('attempt=1');
    expect(retryLine).toContain('willRetry=true');
  });

  it('forces a full GC after 100 pages even when that is one list', async () => {
    scrapeRow('100');
    const originalGc = (globalThis as any).gc;
    const gc = vi.fn();
    (globalThis as any).gc = gc;
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    let loggedLines: string[] = [];
    try {
      await runListBookBackfill({
        scrapeList: async () => fakeResult({
          books: [{ id: '1' } as any],
          pagesRead: 100,
          completionReason: 'user-cap',
          reconcileEligible: false,
        }),
        wait: async () => {},
        waitBetweenPages: async () => {},
      });
      loggedLines = logSpy.mock.calls.map((call) => String(call[0]));
    } finally {
      if (originalGc === undefined) delete (globalThis as any).gc;
      else (globalThis as any).gc = originalGc;
      logSpy.mockRestore();
    }

    expect(gc).toHaveBeenCalledTimes(1);
    expect(loggedLines.some((line) => line.includes('[gc 1 list(s) / 100 page(s)]'))).toBe(true);
  });

  it('records a Goodreads 100-page cap as capped', async () => {
    scrapeRow('100');
    const scrapeList = vi.fn(async () => fakeResult({
      books: [{ id: '1' } as any],
      pagesRead: 100,
      completionReason: 'site-cap',
      reconcileEligible: true,
    }));

    const results = await runListBookBackfill({ scrapeList, maxPages: 100 });

    expect(results).toMatchObject([{ listId: '100', outcome: 'capped', pagesRead: 100 }]);
    expect(loadListCheck('100')?.outcome).toBe('capped');
    expect(scrapeList).toHaveBeenCalledWith('100', 100, 'list_book_backfill', expect.any(Object));
  });

  it('does not reconcile on a user-imposed max-pages cap', async () => {
    scrapeRow('100', '2026-01-01T00:00:00.000Z');
    getDb().prepare(`
      INSERT INTO list_books (list_id, book_id, first_seen, last_seen)
      VALUES (?, ?, ?, ?)
    `).run('100', 'old', '2000-01-01T00:00:00.000Z', '2000-01-01T00:00:00.000Z');
    fetchWithRetryMock.mockImplementation(async () => ({ status: 200, data: listPageHtml(['11'], true) } as any));

    const results = await runListBookBackfill({
      maxPages: 1,
      waitBetweenPages: vi.fn(async () => {}),
    });

    expect(results).toEqual([]);
    expect(fetchWithRetryMock).toHaveBeenCalledTimes(1);
    expect(loadListCheck('100')?.outcome).toBe('error');
    const old = getDb().prepare('SELECT gone_at FROM list_books WHERE list_id = ? AND book_id = ?').get('100', 'old') as any;
    const scrape = getDb().prepare('SELECT last_reconciled_at FROM list_scrapes WHERE list_id = ?').get('100') as any;
    expect(old.gone_at).toBeNull();
    expect(scrape.last_reconciled_at).toBeNull();
  });

  it('stops on a throttle after recording it', async () => {
    scrapeRow('100');
    scrapeRow('200');
    const scrapeList = vi.fn(async (listId: string) => listId === '100'
      ? fakeResult({ completed: false, completionReason: 'error', reconcileEligible: false, lastStatus: 202 })
      : fakeResult());
    const wait = vi.fn(async () => {});

    await expect(runListBookBackfill({ scrapeList, wait })).rejects.toThrow(/throttled/i);

    expect(scrapeList).toHaveBeenCalledTimes(1);
    expect(wait).not.toHaveBeenCalled();
    expect(loadListCheck('100')?.outcome).toBe('throttled');
  });

  it('paces between lists and marks dead ids gone without stopping', async () => {
    scrapeRow('100');
    scrapeRow('200');
    const scrapeList = vi.fn(async (listId: string) => listId === '100'
      ? fakeResult({ books: [], completed: false, completionReason: 'error', reconcileEligible: false, lastStatus: 404 })
      : fakeResult());
    const wait = vi.fn(async () => {});

    const results = await runListBookBackfill({ scrapeList, wait });

    expect(scrapeList).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(loadListCheck('100')?.outcome).toBe('gone');
    expect(loadListCheck('200')?.outcome).toBe('ok');
    expect(results).toMatchObject([{ listId: '200', outcome: 'ok' }]);
  });

  it('passes the configured page wait into the real scraper', async () => {
    scrapeRow('100');
    fetchWithRetryMock.mockImplementation(async () => ({ status: 200, data: listPageHtml(['11'], false) } as any));
    const waitBetweenPages = vi.fn(async () => {});

    await runListBookBackfill({ waitBetweenPages });

    // One page means no inter-page wait is needed.
    expect(waitBetweenPages).not.toHaveBeenCalled();
    expect((fetchWithRetryMock.mock.calls[0] as any[])[0]).toContain('page=1');
  });

  it('finishes naturally on a one-page list with a decorative next_page label', async () => {
    scrapeRow('100');
    fetchWithRetryMock.mockImplementation(async () => ({
      status: 200,
      data: listPageHtml(['11'], false, '<div class="pagination"><span class="next_page">Next →</span></div>'),
    } as any));
    const waitBetweenPages = vi.fn(async () => {});

    const results = await runListBookBackfill({ waitBetweenPages });

    expect(results).toMatchObject([{
      listId: '100',
      pagesRead: 1,
      books: 1,
      completionReason: 'natural',
      outcome: 'ok',
    }]);
    expect(fetchWithRetryMock).toHaveBeenCalledTimes(1);
    expect(waitBetweenPages).not.toHaveBeenCalled();
    expect(loadListCheck('100')?.outcome).toBe('ok');
    expect(getDb().prepare('SELECT last_reconciled_at FROM list_scrapes WHERE list_id = ?').get('100') as any)
      .toMatchObject({ last_reconciled_at: expect.any(String) });
  });

  it('honors a caller-supplied nondefault read budget', async () => {
    scrapeRow('100');
    const scrapeList = vi.fn(async () => fakeResult({ completionReason: 'user-cap', reconcileEligible: false }));
    const options: ListBookBackfillOptions = { scrapeList, maxPages: 7 };

    await runListBookBackfill(options);

    expect(scrapeList).toHaveBeenCalledWith('100', 7, 'list_book_backfill', expect.any(Object));
    expect(loadListCheck('100')?.outcome).toBe('error');
  });
});
