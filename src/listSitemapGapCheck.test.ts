import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const tmp = process.env.TMPDIR || process.env.TMP || '/tmp';
  process.env.GOODREADS_DB_PATH = `${tmp}/goodreads-sitemapgap-check-test-${process.pid}-${Date.now()}.db`;
});

import { closeDb, getDb } from './db.ts';
import { runListSitemapGapCheck, selectGapCandidates } from './listSitemapGapCheck.ts';
import { loadListCheck } from './listChecks.ts';

afterAll(() => closeDb());

const SNAPSHOT = '2026-11-14';
const COMPLETED_AT = '2026-11-21T23:00:00.000Z';
const NOW = Date.parse('2026-11-22T08:00:00.000Z');

function reset(): void {
  const db = getDb();
  for (const table of [
    'list_scrapes', 'list_meta', 'list_tags', 'list_sitemap_lists',
    'list_checks', 'list_check_events', 'list_sitemap_files', 'list_sitemap_snapshots',
  ]) {
    db.exec(`DELETE FROM ${table}`);
  }
  db.prepare(`
    INSERT INTO list_sitemap_snapshots
      (snapshot_date, shard_count, entries, first_seen_at, completed_at, status)
    VALUES (?, 3, 119151, '2026-11-14T00:00:00.000Z', ?, 'done')
  `).run(SNAPSHOT, COMPLETED_AT);
}

const scrapeRow = (id: string, lastScraped = '2026-10-01T00:00:00.000Z'): void => {
  getDb().prepare(`
    INSERT INTO list_scrapes (list_id, list_name, first_scraped, last_scraped)
    VALUES (?, ?, '2026-09-01T00:00:00.000Z', ?)
  `).run(id, `List ${id}`, lastScraped);
};

const metaRow = (id: string, over: Record<string, unknown> = {}): void => {
  const row = {
    num_books: 100, num_voters: 10, num_likes: 5,
    created_at: '2010-01-01', creator_id: '1', creator_name: 'Creator',
    first_seen: '2026-09-01T00:00:00.000Z', last_seen: '2026-10-01T00:00:00.000Z',
    ...over,
  };
  getDb().prepare(`
    INSERT INTO list_meta
      (list_id, num_books, num_voters, num_likes, created_at, creator_id, creator_name,
       first_seen, last_seen, meta_missing)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, row.num_books, row.num_voters, row.num_likes, row.created_at,
    row.creator_id, row.creator_name, row.first_seen, row.last_seen,
    (row as any).meta_missing ?? 0,
  );
};

const membership = (id: string, lastSitemapDate: string): void => {
  getDb().prepare(`
    INSERT INTO list_sitemap_lists
      (list_id, first_sitemap_date, last_sitemap_date, last_sitemap_lastmod)
    VALUES (?, ?, ?, ?)
  `).run(id, lastSitemapDate, lastSitemapDate, `${lastSitemapDate}T00:00:00.000Z`);
};

const check = (id: string, outcome: string, checkedAt: string, lastVerifiedAt: string | null = null): void => {
  getDb().prepare(`
    INSERT INTO list_checks
      (list_id, checked_at, source, outcome, last_verified_at)
    VALUES (?, ?, 'list_sitemap_gap_checker', ?, ?)
  `).run(id, checkedAt, outcome, lastVerifiedAt);
};

const event = (id: string, outcome: string, checkedAt: string): void => {
  getDb().prepare(`
    INSERT INTO list_check_events (list_id, checked_at, source, outcome)
    VALUES (?, ?, 'list_sitemap_gap_checker', ?)
  `).run(id, checkedAt, outcome);
};

const listPageHtml = (): string => `<!doctype html><html><body>
  <div class="stacked">
    <div>1,234 books · 56 voters · list created May 1st, 2013 by <a href="/user/show/42-jane">Jane Doe</a>.</div>
    <div>Tags: <a class="actionLinkLite" href="/list/show_tag/romance">romance</a></div>
  </div>
  <div class="likeItContainer"><span class="likesCount">78 likes</span></div>
</body></html>`;

const baseDeps = (fetchPage: (id: string) => Promise<string>) => ({
  fetchPage,
  probe: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
  sleep: async () => {},
  now: () => NOW,
});

const baseOptions = { snapshot: SNAPSHOT, limit: 10 };

describe('selectGapCandidates', () => {
  beforeEach(reset);

  const run = (over: Record<string, unknown> = {}) => selectGapCandidates({
    snapshotDate: SNAPSHOT, snapshotCompletedAt: COMPLETED_AT,
    limit: 100, now: NOW, ...over,
  });

  it('includes dropped and never-seen lists, excludes lists in the snapshot', () => {
    scrapeRow('1'); // no membership → never seen
    scrapeRow('2'); membership('2', '2026-11-07'); // dropped
    scrapeRow('3'); membership('3', SNAPSHOT); // present → excluded
    scrapeRow('4', '2026-11-22T01:00:00.000Z'); membership('4', '2026-11-07'); // scraped since → excluded

    expect(run()).toEqual(['1', '2']);
  });

  it('skips gone, already-verified-since-snapshot and meta_missing lists', () => {
    scrapeRow('1'); check('1', 'gone', COMPLETED_AT);
    scrapeRow('2'); check('2', 'ok', '2026-11-21T23:30:00.000Z', '2026-11-21T23:30:00.000Z');
    scrapeRow('3'); metaRow('3', { meta_missing: 1 });
    scrapeRow('4'); check('4', 'error', '2026-11-22T06:00:00.000Z'); // retryable

    expect(run()).toEqual(['4']);
  });

  it('applies the trailing-window error ceiling and keyset cursor', () => {
    for (const id of ['1', '2', '3', '4']) scrapeRow(id);
    event('1', 'error', '2026-11-20T00:00:00.000Z');
    event('1', 'throttled', '2026-11-21T00:00:00.000Z');
    event('1', 'error', '2026-11-21T12:00:00.000Z'); // 3 → still allowed
    event('2', 'error', '2026-11-19T00:00:00.000Z');
    event('2', 'error', '2026-11-21T12:00:00.000Z');
    event('2', 'error', '2026-11-21T13:00:00.000Z'); // 3 → still allowed
    event('3', 'error', '2026-11-21T12:00:00.000Z');
    event('3', 'error', '2026-11-21T13:00:00.000Z');
    event('3', 'error', '2026-11-21T14:00:00.000Z');
    event('3', 'error', '2026-11-21T15:00:00.000Z'); // 4 → withheld
    event('3', 'error', '2026-10-01T00:00:00.000Z'); // outside window

    expect(run()).toEqual(['1', '2', '4']);
    expect(run({ maxRecentErrors: 1 })).toEqual(['4']);
    expect(run({ after: '2' })).toEqual(['4']);
  });
});

describe('runListSitemapGapCheck', () => {
  beforeEach(reset);

  it('dry run lists candidates without reading pages or writing outcomes', async () => {
    scrapeRow('1');
    const fetchPage = vi.fn(async () => listPageHtml());
    const result = await runListSitemapGapCheck({ ...baseOptions, dryRun: true }, baseDeps(fetchPage));

    expect(result).toMatchObject({ snapshotDate: SNAPSHOT, candidates: 1, checked: 0 });
    expect(fetchPage).not.toHaveBeenCalled();
    expect(loadListCheck('1')).toBeUndefined();
  });

  it('records ok, refreshes meta and writes exactly one event per list', async () => {
    scrapeRow('1');
    const result = await runListSitemapGapCheck(baseOptions, baseDeps(async () => listPageHtml()));

    expect(result).toMatchObject({ checked: 1, ok: 1, failed: 0, lastListId: '1' });
    expect(loadListCheck('1')).toMatchObject({
      outcome: 'ok', source: 'list_sitemap_gap_checker',
    });
    expect(loadListCheck('1')?.lastVerifiedAt).toBeTruthy();
    const events = getDb().prepare('SELECT * FROM list_check_events WHERE list_id=?').all('1') as any[];
    expect(events).toHaveLength(1);
    expect(events[0].outcome).toBe('ok');
    const meta = getDb().prepare('SELECT num_books, num_voters, num_likes FROM list_meta WHERE list_id=?').get('1') as any;
    expect(meta).toMatchObject({ num_books: 1234, num_voters: 56, num_likes: 78 });
  });

  it('marks 404 gone, sets meta_missing, and keeps a prior verification', async () => {
    scrapeRow('1');
    check('1', 'ok', '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z');
    const err: any = new Error('Not Found');
    err.response = { status: 404 };
    const result = await runListSitemapGapCheck(baseOptions, baseDeps(async () => { throw err; }));

    expect(result).toMatchObject({ checked: 1, gone: 1, stoppedForThrottle: false });
    expect(loadListCheck('1')).toMatchObject({ outcome: 'gone', httpStatus: 404 });
    expect(loadListCheck('1')?.lastVerifiedAt).toBe('2026-11-20T00:00:00.000Z');
    const meta = getDb().prepare('SELECT meta_missing FROM list_meta WHERE list_id=?').get('1') as any;
    expect(meta.meta_missing).toBe(1);
  });

  it('aborts on throttle without retrying or marching through the queue', async () => {
    for (const id of ['1', '2', '3']) scrapeRow(id);
    const err: any = new Error('Accepted');
    err.response = { status: 202 };
    const fetchPage = vi.fn(async () => { throw err; });
    const result = await runListSitemapGapCheck(baseOptions, baseDeps(fetchPage));

    expect(result).toMatchObject({ checked: 0, throttled: 1, stoppedForThrottle: true, lastListId: '1' });
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(loadListCheck('1')?.outcome).toBe('throttled');
    expect(loadListCheck('2')).toBeUndefined();
    expect(loadListCheck('3')).toBeUndefined();
  });

  it('saves progress on connectivity loss without recording a failure', async () => {
    for (const id of ['1', '2', '3']) scrapeRow(id);
    const err: any = new Error('socket hang up');
    err.code = 'ECONNRESET';
    const fetchPage = vi.fn(async (id: string) => {
      if (id === '2') throw err;
      return listPageHtml();
    });
    const sleep = vi.fn(async () => {});
    const result = await runListSitemapGapCheck(baseOptions, { ...baseDeps(fetchPage), sleep });

    expect(result).toMatchObject({ checked: 1, ok: 1, stoppedForConnectivity: true, lastListId: '1' });
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(loadListCheck('2')).toBeUndefined();
    expect(loadListCheck('3')).toBeUndefined();
  });

  it('honors --limit, keyset resume and the time budget', async () => {
    for (const id of ['1', '2', '3']) scrapeRow(id);
    let tick = 0;
    const now = () => NOW + (tick++ * 60_000);
    const fetchPage = vi.fn(async () => listPageHtml());

    await runListSitemapGapCheck({ ...baseOptions, limit: 2 }, { ...baseDeps(fetchPage), now });
    expect(fetchPage).toHaveBeenCalledTimes(2);

    fetchPage.mockClear();
    const resumed = await runListSitemapGapCheck(
      { ...baseOptions, after: '2', maxMinutes: 1 },
      { ...baseDeps(fetchPage), now: () => NOW },
    );
    expect(resumed.lastListId).toBe('3');
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });
});
