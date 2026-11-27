import { getDb } from './db.ts';

export type ListCheckOutcome = 'ok' | 'gone' | 'throttled' | 'error' | 'capped';
export type ListCheckSource = 'list_sitemap_gap_checker' | 'list_sitemap_monitor' | 'list_meta_backfill' | 'list_book_backfill';

export interface RecordListCheckInput {
  listId: string;
  source: ListCheckSource;
  outcome: ListCheckOutcome;
  checkedAt?: string;
  httpStatus?: number;
  error?: string;
}

export interface ListCheckRow {
  listId: string;
  checkedAt: string;
  source: string;
  outcome: string;
  httpStatus: number | null;
  error: string | null;
  lastVerifiedAt: string | null;
}

const toRow = (row: any): ListCheckRow => ({
  listId: row.list_id,
  checkedAt: row.checked_at,
  source: row.source,
  outcome: row.outcome,
  httpStatus: row.http_status ?? null,
  error: row.error ?? null,
  lastVerifiedAt: row.last_verified_at ?? null,
});

// Two single-statement autocommit writes (no db.transaction — this runs during
// crawls). Both are idempotent: the latest-state upsert refuses older attempts,
// and the event insert is INSERT OR IGNORE against the (list, time, source)
// unique index. Replaying after a lock retry cannot move state backwards or
// duplicate an event.
export function recordListCheck(input: RecordListCheckInput): void {
  const db = getDb();
  const checkedAt = input.checkedAt ?? new Date().toISOString();
  const lastVerifiedAt = input.outcome === 'ok' ? checkedAt : null;
  const error = input.error ? input.error.slice(0, 500) : null;

  // An out-of-order replay (e.g. a long-paused run finishing after a newer
  // check) must not append a stale event either.
  const existing = db.prepare('SELECT checked_at FROM list_checks WHERE list_id = ?').get(input.listId) as { checked_at: string } | undefined;
  if (existing && checkedAt < existing.checked_at) return;

  db.prepare(`
    INSERT INTO list_checks
      (list_id, checked_at, source, outcome, http_status, error, last_verified_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(list_id) DO UPDATE SET
      checked_at=excluded.checked_at,
      source=excluded.source,
      outcome=excluded.outcome,
      http_status=excluded.http_status,
      error=excluded.error,
      last_verified_at=CASE WHEN excluded.last_verified_at IS NOT NULL
                            THEN excluded.last_verified_at
                            ELSE list_checks.last_verified_at END
    WHERE excluded.checked_at >= list_checks.checked_at
  `).run(
    input.listId,
    checkedAt,
    input.source,
    input.outcome,
    input.httpStatus ?? null,
    error,
    lastVerifiedAt,
  );

  db.prepare(`
    INSERT OR IGNORE INTO list_check_events
      (list_id, checked_at, source, outcome, http_status, error)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(input.listId, checkedAt, input.source, input.outcome, input.httpStatus ?? null, error);
}

export function loadListCheck(listId: string): ListCheckRow | undefined {
  const row = getDb().prepare('SELECT * FROM list_checks WHERE list_id = ?').get(listId);
  return row ? toRow(row) : undefined;
}
