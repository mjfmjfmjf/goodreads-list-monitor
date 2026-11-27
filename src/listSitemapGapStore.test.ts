import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const tmp = process.env.TMPDIR || process.env.TMP || '/tmp';
  process.env.GOODREADS_DB_PATH = `${tmp}/goodreads-sitemapgap-store-test-${process.pid}-${Date.now()}.db`;
});

import { closeDb, getDb } from './db.ts';
import { snapshotDateOf } from './listSitemap.ts';
import {
  getLatestCompleteListSitemapSnapshot,
  getListSitemapSnapshot,
  syncSnapshotFromShards,
  upsertListSitemapMembership,
} from './listSitemapStore.ts';
import { loadListCheck, recordListCheck } from './listChecks.ts';

afterAll(() => closeDb());

beforeEach(() => {
  const db = getDb();
  for (const table of [
    'list_sitemap_files', 'list_sitemap_snapshots', 'list_sitemap_lists',
    'list_checks', 'list_check_events',
  ]) {
    db.exec(`DELETE FROM ${table}`);
  }
});

const addShard = (
  shardId: number,
  snapshotDate: string,
  status: 'in_progress' | 'done',
  entries: number,
  completedAt: string | null,
): void => {
  getDb().prepare(`
    INSERT INTO list_sitemap_files
      (shard_id, url, index_lastmod, snapshot_date, entries, pass_started_at, pass_completed_at, status)
    VALUES (?, ?, ?, ?, ?, '2026-11-21T00:00:00.000Z', ?, ?)
  `).run(
    shardId,
    `https://www.goodreads.com/sitemap.${shardId}.xml.gz`,
    `${snapshotDate}T00:00:00-08:00`,
    snapshotDate,
    entries,
    completedAt,
    status,
  );
};

describe('snapshotDateOf', () => {
  it('takes the date from index_lastmod, not the pass timestamp', () => {
    expect(snapshotDateOf('2026-11-21T16:23:52-08:00')).toBe('2026-11-21');
    expect(snapshotDateOf('2026-11-14')).toBe('2026-11-14');
    expect(snapshotDateOf(undefined)).toBeUndefined();
    expect(snapshotDateOf('not a date')).toBeUndefined();
  });
});

describe('snapshot ledger', () => {
  it('keeps an in-progress generation out of the latest-complete choice', () => {
    addShard(399, '2026-11-14', 'done', 47363, '2026-11-21T22:51:09.987Z');
    addShard(400, '2026-11-14', 'done', 45281, '2026-11-21T22:58:10.564Z');
    addShard(405, '2026-11-21', 'in_progress', 47363, null);
    addShard(406, '2026-11-21', 'done', 45284, '2026-11-22T04:53:15.544Z');

    syncSnapshotFromShards('2026-11-14');
    syncSnapshotFromShards('2026-11-21');

    expect(getListSitemapSnapshot('2026-11-14')).toMatchObject({
      status: 'done', shardCount: 2, entries: 92644,
    });
    expect(getListSitemapSnapshot('2026-11-21')).toMatchObject({
      status: 'in_progress', completedAt: null,
    });
    expect(getLatestCompleteListSitemapSnapshot()?.snapshotDate).toBe('2026-11-14');
  });

  it('marks a generation done only when every shard is done, and ignores empty generations', () => {
    addShard(394, '2026-11-07', 'done', 0, '2026-11-15T02:14:50.229Z');
    addShard(399, '2026-11-14', 'done', 47363, '2026-11-21T22:51:09.987Z');
    addShard(400, '2026-11-14', 'in_progress', 45281, null);

    syncSnapshotFromShards('2026-11-07');
    syncSnapshotFromShards('2026-11-14');
    expect(getLatestCompleteListSitemapSnapshot()).toBeUndefined();

    getDb().prepare("UPDATE list_sitemap_files SET status='done', pass_completed_at=? WHERE shard_id=400")
      .run('2026-11-21T22:58:10.564Z');
    syncSnapshotFromShards('2026-11-14');

    expect(getListSitemapSnapshot('2026-11-14')).toMatchObject({ status: 'done' });
    expect(getLatestCompleteListSitemapSnapshot()?.snapshotDate).toBe('2026-11-14');
  });
});

describe('list sitemap membership', () => {
  it('is monotonic across re-walks and idempotent', () => {
    const rows = () => getDb().prepare('SELECT * FROM list_sitemap_lists ORDER BY list_id').all() as any[];

    expect(upsertListSitemapMembership([
      { id: '10', lastmod: '2026-11-01T00:00:00Z' },
      { id: '20' },
    ], '2026-11-14')).toBe(2);

    upsertListSitemapMembership([
      { id: '10', lastmod: '2026-11-13T00:00:00Z' },
      { id: '20', lastmod: '2026-11-20T00:00:00Z' },
    ], '2026-11-21');
    upsertListSitemapMembership([{ id: '10' }], '2026-11-21');

    expect(rows()).toMatchObject([
      {
        list_id: '10', first_sitemap_date: '2026-11-14', last_sitemap_date: '2026-11-21',
        last_sitemap_lastmod: '2026-11-13T00:00:00Z',
      },
      {
        list_id: '20', first_sitemap_date: '2026-11-14', last_sitemap_date: '2026-11-21',
        last_sitemap_lastmod: '2026-11-20T00:00:00Z',
      },
    ]);
  });

  it('batches large shards without a per-row transaction', () => {
    const entries = Array.from({ length: 1201 }, (_, i) => ({ id: String(i + 1) }));
    expect(upsertListSitemapMembership(entries, '2026-11-14')).toBe(1201);
    const { n } = getDb().prepare('SELECT COUNT(*) n FROM list_sitemap_lists').get() as { n: number };
    expect(n).toBe(1201);
  });
});

describe('list check outcomes', () => {
  it('keeps the newest outcome and the newest verification, without duplicates on replay', () => {
    recordListCheck({ listId: '1', source: 'list_sitemap_gap_checker', outcome: 'ok', checkedAt: '2026-11-20T00:00:00.000Z' });
    recordListCheck({ listId: '1', source: 'list_sitemap_gap_checker', outcome: 'error', checkedAt: '2026-11-21T00:00:00.000Z', httpStatus: 500 });
    recordListCheck({ listId: '1', source: 'list_sitemap_gap_checker', outcome: 'error', checkedAt: '2026-11-21T00:00:00.000Z', httpStatus: 500 });
    recordListCheck({ listId: '1', source: 'list_sitemap_gap_checker', outcome: 'ok', checkedAt: '2026-11-19T00:00:00.000Z' });

    expect(loadListCheck('1')).toMatchObject({
      outcome: 'error', checkedAt: '2026-11-21T00:00:00.000Z',
      lastVerifiedAt: '2026-11-20T00:00:00.000Z',
    });
    const events = getDb().prepare('SELECT * FROM list_check_events WHERE list_id=?').all('1') as any[];
    expect(events).toHaveLength(2);
  });
});
