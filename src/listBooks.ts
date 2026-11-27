import { getDb } from './db.ts';
import { withDbLockRetry } from './utils.ts';

// One row per observed (list, book) membership. All per-observation metrics
// describe the latest sighting; gone_at keeps the FIRST confirmed absence and
// is cleared only by a strictly newer reappearance. See PLAN-list-books.md.
export interface ListBookObservation {
  listId: string;
  bookId: string;
  seenAt: string;
  votes?: number | null;
  score?: number | null;
  position?: number | null;
  reportedRank?: number | null;
}

// Goodreads renumbers td.number-style ranks per page, while membership rows
// need a stable counted ordinal across the whole walk. Page size is 100.
export function globalListPosition(page: number, pagePosition: number): number {
  return (page - 1) * 100 + pagePosition;
}

const UPSERT_SQL = `
  INSERT INTO list_books (list_id, book_id, first_seen, last_seen, gone_at, votes, score, position, reported_rank)
  VALUES (@listId, @bookId, @seenAt, @seenAt, NULL, @votes, @score, @position, @reportedRank)
  ON CONFLICT(list_id, book_id) DO UPDATE SET
    first_seen = MIN(list_books.first_seen, excluded.first_seen),
    last_seen  = MAX(list_books.last_seen, excluded.last_seen),
    -- Only a strictly newer sighting may change current-state fields. Replayed
    -- older HTML must not clear gone_at or overwrite newer metrics.
    gone_at = CASE
      WHEN excluded.last_seen > list_books.last_seen THEN NULL
      ELSE list_books.gone_at
    END,
    votes = CASE
      WHEN excluded.last_seen > list_books.last_seen
        THEN COALESCE(excluded.votes, list_books.votes)
      ELSE list_books.votes
    END,
    score = CASE
      WHEN excluded.last_seen > list_books.last_seen
        THEN COALESCE(excluded.score, list_books.score)
      ELSE list_books.score
    END,
    position = CASE
      WHEN excluded.last_seen > list_books.last_seen
        THEN COALESCE(excluded.position, list_books.position)
      ELSE list_books.position
    END,
    reported_rank = CASE
      WHEN excluded.last_seen > list_books.last_seen
        THEN COALESCE(excluded.reported_rank, list_books.reported_rank)
      ELSE list_books.reported_rank
    END
`;

let cachedUpsert: { db: unknown; stmt: any } | undefined;

function upsertStatement(db: any): any {
  if (!cachedUpsert || cachedUpsert.db !== db) {
    cachedUpsert = { db, stmt: db.prepare(UPSERT_SQL) };
  }
  return cachedUpsert.stmt;
}

// Deliberately one autocommit statement per row (never a db.transaction, never
// inside a read iterator). Callers upsert every parsed row BEFORE their skip
// checks so skipped-but-present books are never marked gone.
export function upsertListBook(obs: ListBookObservation): void {
  const db = getDb();
  withDbLockRetry(() => {
    upsertStatement(db).run({
      listId: obs.listId,
      bookId: obs.bookId,
      seenAt: obs.seenAt,
      votes: obs.votes ?? null,
      score: obs.score ?? null,
      position: obs.position ?? null,
      reportedRank: obs.reportedRank ?? null,
    });
  });
}

export function upsertListBooks(rows: ListBookObservation[]): void {
  for (const row of rows) upsertListBook(row);
}

// Mark active rows not seen during this walk as gone. Callers must only invoke
// this after a genuinely complete read; see reconcileEligible in scraper.ts.
// gone_at is set only once — a second confirmed absence leaves the first date.
export function reconcileListBooks(
  listId: string,
  opts: { now: string; walkStartedAt: string }
): number {
  const db = getDb();
  return withDbLockRetry(() => {
    const info = db.prepare(`
      UPDATE list_books
         SET gone_at = @now
       WHERE list_id = @listId
         AND gone_at IS NULL
         AND last_seen < @walkStartedAt
    `).run({ listId, now: opts.now, walkStartedAt: opts.walkStartedAt });
    return info.changes;
  });
}

// Stamp reconciliation freshness directly. Does NOT call upsertListScrape so
// reconciliation-only passes never inflate num_scraped. A list_scrapes row may
// not exist yet (e.g. a site-capped axios walk), so create a ledger-only row
// with NULL num_scraped. list_walk is browser-only and lazily created, so its
// columns are guarded and an existing row is updated in place.
export function markListBooksReconciled(
  listId: string,
  opts: { at: string; reachableCapped?: boolean }
): void {
  const db = getDb();
  const capped = opts.reachableCapped ? 1 : 0;
  withDbLockRetry(() => {
    db.prepare(`
      INSERT INTO list_scrapes (list_id, list_name, first_scraped, last_scraped, num_scraped, last_reconciled_at, reachable_capped)
      VALUES (@listId, NULL, @at, @at, NULL, @at, @capped)
      ON CONFLICT(list_id) DO UPDATE SET
        last_reconciled_at = excluded.last_reconciled_at,
        reachable_capped = excluded.reachable_capped
    `).run({ listId, at: opts.at, capped });

    const walkCols = db.prepare('PRAGMA table_info(list_walk)').all() as { name: string }[];
    if (walkCols.some(c => c.name === 'last_reconciled_at') && walkCols.some(c => c.name === 'reachable_capped')) {
      db.prepare(`
        UPDATE list_walk
           SET last_reconciled_at = @at, reachable_capped = @capped
         WHERE list_id = @listId
      `).run({ listId, at: opts.at, capped });
    }
  });
}
