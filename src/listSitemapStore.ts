import { getDb } from './db.ts';

export type ListSitemapFileStatus = 'pending' | 'in_progress' | 'done' | 'error';

export interface ListSitemapFileRow {
  shardId: number;
  url: string;
  indexLastmod?: string;
  snapshotDate?: string;
  etag?: string;
  lastModified?: string;
  sha256?: string;
  bytesCompressed?: number;
  bytesUncompressed?: number;
  httpStatus?: number;
  durationMs?: number;
  entries?: number;
  lastmodMin?: string;
  lastmodMax?: string;
  cursorListId?: string;
  cursorIndex?: number;
  processedEntries: number;
  newIds: number;
  staleIds: number;
  recentIds: number;
  unchangedIds: number;
  unknownIds: number;
  scraped: number;
  failed: number;
  goneIds: number;
  cappedIds: number;
  passStartedAt?: string;
  passCompletedAt?: string;
  fetchedAt?: string;
  parsedAt?: string;
  status: ListSitemapFileStatus;
  error?: string;
}

const toFileRow = (row: any): ListSitemapFileRow => ({
  shardId: row.shard_id,
  url: row.url,
  indexLastmod: row.index_lastmod ?? undefined,
  snapshotDate: row.snapshot_date ?? undefined,
  etag: row.etag ?? undefined,
  lastModified: row.last_modified ?? undefined,
  sha256: row.sha256 ?? undefined,
  bytesCompressed: row.bytes_compressed ?? undefined,
  bytesUncompressed: row.bytes_uncompressed ?? undefined,
  httpStatus: row.http_status ?? undefined,
  durationMs: row.duration_ms ?? undefined,
  entries: row.entries ?? undefined,
  lastmodMin: row.lastmod_min ?? undefined,
  lastmodMax: row.lastmod_max ?? undefined,
  cursorListId: row.cursor_list_id ?? undefined,
  cursorIndex: row.cursor_index ?? undefined,
  processedEntries: row.processed_entries ?? 0,
  newIds: row.new_ids ?? 0,
  staleIds: row.stale_ids ?? 0,
  recentIds: row.recent_ids ?? 0,
  unchangedIds: row.unchanged_ids ?? 0,
  unknownIds: row.unknown_ids ?? 0,
  scraped: row.scraped ?? 0,
  failed: row.failed ?? 0,
  goneIds: row.gone_ids ?? 0,
  cappedIds: row.capped_ids ?? 0,
  passStartedAt: row.pass_started_at ?? undefined,
  passCompletedAt: row.pass_completed_at ?? undefined,
  fetchedAt: row.fetched_at ?? undefined,
  parsedAt: row.parsed_at ?? undefined,
  status: row.status,
  error: row.error ?? undefined,
});

export function getListSitemapFile(shardId: number): ListSitemapFileRow | undefined {
  const row = getDb().prepare('SELECT * FROM list_sitemap_files WHERE shard_id = ?').get(shardId);
  return row ? toFileRow(row) : undefined;
}

export interface ListSitemapPassInput {
  shardId: number;
  url: string;
  indexLastmod?: string;
  snapshotDate?: string;
  etag?: string;
  lastModified?: string;
  sha256?: string;
  bytesCompressed?: number;
  bytesUncompressed?: number;
  httpStatus?: number;
  durationMs?: number;
  entries?: number;
  lastmodMin?: string;
  lastmodMax?: string;
  fetchedAt: string;
  parsedAt: string;
  passStartedAt: string;
}

const passParams = (input: ListSitemapPassInput) => ({
  shardId: input.shardId,
  url: input.url,
  indexLastmod: input.indexLastmod ?? null,
  snapshotDate: input.snapshotDate ?? null,
  etag: input.etag ?? null,
  lastModified: input.lastModified ?? null,
  sha256: input.sha256 ?? null,
  bytesCompressed: input.bytesCompressed ?? null,
  bytesUncompressed: input.bytesUncompressed ?? null,
  httpStatus: input.httpStatus ?? null,
  durationMs: input.durationMs ?? null,
  entries: input.entries ?? null,
  lastmodMin: input.lastmodMin ?? null,
  lastmodMax: input.lastmodMax ?? null,
  fetchedAt: input.fetchedAt,
  parsedAt: input.parsedAt,
  passStartedAt: input.passStartedAt,
});

export function beginListSitemapPass(input: ListSitemapPassInput): void {
  getDb()
    .prepare(`
      INSERT INTO list_sitemap_files (
        shard_id, url, index_lastmod, snapshot_date, etag, last_modified, sha256,
        bytes_compressed, bytes_uncompressed, http_status, duration_ms, entries,
        lastmod_min, lastmod_max, cursor_list_id, cursor_index, processed_entries,
        new_ids, stale_ids, recent_ids, unchanged_ids, unknown_ids, scraped,
        failed, gone_ids, capped_ids, pass_started_at, pass_completed_at,
        fetched_at, parsed_at, status, error
      ) VALUES (
        @shardId, @url, @indexLastmod, @snapshotDate, @etag, @lastModified, @sha256,
        @bytesCompressed, @bytesUncompressed, @httpStatus, @durationMs, @entries,
        @lastmodMin, @lastmodMax, NULL, NULL, 0,
        0, 0, 0, 0, 0, 0,
        0, 0, 0, @passStartedAt, NULL,
        @fetchedAt, @parsedAt, 'in_progress', NULL
      )
      ON CONFLICT(shard_id) DO UPDATE SET
        url=excluded.url,
        index_lastmod=excluded.index_lastmod,
        snapshot_date=excluded.snapshot_date,
        etag=excluded.etag,
        last_modified=excluded.last_modified,
        sha256=excluded.sha256,
        bytes_compressed=excluded.bytes_compressed,
        bytes_uncompressed=excluded.bytes_uncompressed,
        http_status=excluded.http_status,
        duration_ms=excluded.duration_ms,
        entries=excluded.entries,
        lastmod_min=excluded.lastmod_min,
        lastmod_max=excluded.lastmod_max,
        cursor_list_id=NULL,
        cursor_index=NULL,
        processed_entries=0,
        new_ids=0,
        stale_ids=0,
        recent_ids=0,
        unchanged_ids=0,
        unknown_ids=0,
        scraped=0,
        failed=0,
        gone_ids=0,
        capped_ids=0,
        pass_started_at=excluded.pass_started_at,
        pass_completed_at=NULL,
        fetched_at=excluded.fetched_at,
        parsed_at=excluded.parsed_at,
        status='in_progress',
        error=NULL
    `)
    .run(passParams(input));
}

export function resumeListSitemapPass(input: ListSitemapPassInput): void {
  getDb()
    .prepare(`
      UPDATE list_sitemap_files SET
        url=@url,
        index_lastmod=@indexLastmod,
        snapshot_date=@snapshotDate,
        etag=@etag,
        last_modified=@lastModified,
        sha256=@sha256,
        bytes_compressed=@bytesCompressed,
        bytes_uncompressed=@bytesUncompressed,
        http_status=@httpStatus,
        duration_ms=@durationMs,
        entries=@entries,
        lastmod_min=@lastmodMin,
        lastmod_max=@lastmodMax,
        fetched_at=@fetchedAt,
        parsed_at=@parsedAt,
        status='in_progress',
        error=NULL
      WHERE shard_id=@shardId
    `)
    .run(passParams(input));
}

export interface ListSitemapCursorInput {
  shardId: number;
  cursorListId: string | null;
  cursorIndex: number | null;
  processedEntries: number;
  newIds: number;
  staleIds: number;
  recentIds: number;
  unchangedIds: number;
  unknownIds: number;
  scraped: number;
  failed: number;
  goneIds: number;
  cappedIds: number;
}

export function advanceListSitemapCursor(input: ListSitemapCursorInput): void {
  getDb()
    .prepare(`
      UPDATE list_sitemap_files SET
        cursor_list_id=@cursorListId,
        cursor_index=@cursorIndex,
        processed_entries=@processedEntries,
        new_ids=@newIds,
        stale_ids=@staleIds,
        recent_ids=@recentIds,
        unchanged_ids=@unchangedIds,
        unknown_ids=@unknownIds,
        scraped=@scraped,
        failed=@failed,
        gone_ids=@goneIds,
        capped_ids=@cappedIds
      WHERE shard_id=@shardId
    `)
    .run(input);
}

export function completeListSitemapPass(shardId: number, completedAt: string): void {
  getDb()
    .prepare("UPDATE list_sitemap_files SET status='done', pass_completed_at=?, error=NULL WHERE shard_id=?")
    .run(completedAt, shardId);
}

export function markListSitemapFileError(shardId: number, message: string): void {
  getDb()
    .prepare("UPDATE list_sitemap_files SET status='error', error=?, pass_completed_at=? WHERE shard_id=?")
    .run(message.slice(0, 500), new Date().toISOString(), shardId);
}

// ── snapshot ledger + per-list sitemap membership ───────────────────

export interface ListSitemapSnapshotRow {
  snapshotDate: string;
  shardCount: number;
  entries: number | null;
  firstSeenAt: string;
  completedAt: string | null;
  status: 'in_progress' | 'done';
}

const toSnapshotRow = (row: any): ListSitemapSnapshotRow => ({
  snapshotDate: row.snapshot_date,
  shardCount: row.shard_count,
  entries: row.entries ?? null,
  firstSeenAt: row.first_seen_at,
  completedAt: row.completed_at ?? null,
  status: row.status,
});

// Recomputed from the shard rows rather than incremented, so a retried pass or
// an old crawler replaying a shard cannot double-count. One statement, no
// transaction — safe alongside the live crawlers.
export function syncSnapshotFromShards(snapshotDate: string): void {
  getDb()
    .prepare(`
      INSERT INTO list_sitemap_snapshots
        (snapshot_date, shard_count, entries, first_seen_at, completed_at, status)
      SELECT snapshot_date,
             COUNT(*),
             SUM(entries),
             MIN(COALESCE(pass_started_at, fetched_at, parsed_at, datetime('now'))),
             CASE WHEN SUM(CASE WHEN status != 'done' THEN 1 ELSE 0 END) = 0
                  THEN MAX(pass_completed_at) ELSE NULL END,
             CASE WHEN SUM(CASE WHEN status != 'done' THEN 1 ELSE 0 END) = 0
                  THEN 'done' ELSE 'in_progress' END
      FROM list_sitemap_files
      WHERE snapshot_date = ?
      GROUP BY snapshot_date
      ON CONFLICT(snapshot_date) DO UPDATE SET
        shard_count=excluded.shard_count,
        entries=excluded.entries,
        completed_at=excluded.completed_at,
        status=excluded.status
    `)
    .run(snapshotDate);
}

export function getListSitemapSnapshot(snapshotDate: string): ListSitemapSnapshotRow | undefined {
  const row = getDb().prepare('SELECT * FROM list_sitemap_snapshots WHERE snapshot_date = ?').get(snapshotDate);
  return row ? toSnapshotRow(row) : undefined;
}

// Zero-entry shards (the old 2026-11-07 rows) are not a usable generation.
export function getLatestCompleteListSitemapSnapshot(): ListSitemapSnapshotRow | undefined {
  const row = getDb()
    .prepare(`SELECT * FROM list_sitemap_snapshots
              WHERE status='done' AND COALESCE(entries, 0) > 0
              ORDER BY snapshot_date DESC LIMIT 1`)
    .get();
  return row ? toSnapshotRow(row) : undefined;
}

export interface ListSitemapMembershipEntry {
  id: string;
  lastmod?: string;
}

const MEMBERSHIP_CHUNK = 500;

// Batched single statements — never one .run() per list inside a read iterator,
// never a wrapping db.transaction. Monotonic on re-walk: first date only moves
// backwards, last date only forwards, lastmod keeps the newest observation.
export function upsertListSitemapMembership(entries: ListSitemapMembershipEntry[], snapshotDate: string): number {
  const db = getDb();
  let written = 0;

  for (let i = 0; i < entries.length; i += MEMBERSHIP_CHUNK) {
    const chunk = entries.slice(i, i + MEMBERSHIP_CHUNK);
    if (chunk.length === 0) continue;
    const values = Array.from({ length: chunk.length }, () => '(?, ?, ?, ?)').join(', ');
    const params: (string | null)[] = [];
    for (const entry of chunk) {
      params.push(entry.id, snapshotDate, snapshotDate, entry.lastmod ?? null);
    }
    db.prepare(`
      INSERT INTO list_sitemap_lists
        (list_id, first_sitemap_date, last_sitemap_date, last_sitemap_lastmod)
      VALUES ${values}
      ON CONFLICT(list_id) DO UPDATE SET
        first_sitemap_date = CASE WHEN excluded.first_sitemap_date < list_sitemap_lists.first_sitemap_date
                                  THEN excluded.first_sitemap_date
                                  ELSE list_sitemap_lists.first_sitemap_date END,
        last_sitemap_date = CASE WHEN excluded.last_sitemap_date > list_sitemap_lists.last_sitemap_date
                                 THEN excluded.last_sitemap_date
                                 ELSE list_sitemap_lists.last_sitemap_date END,
        last_sitemap_lastmod = CASE
          WHEN excluded.last_sitemap_lastmod IS NULL THEN list_sitemap_lists.last_sitemap_lastmod
          WHEN list_sitemap_lists.last_sitemap_lastmod IS NULL THEN excluded.last_sitemap_lastmod
          WHEN julianday(excluded.last_sitemap_lastmod) > julianday(list_sitemap_lists.last_sitemap_lastmod)
            THEN excluded.last_sitemap_lastmod
          ELSE list_sitemap_lists.last_sitemap_lastmod END
    `).run(...params);
    written += chunk.length;
  }

  return written;
}
