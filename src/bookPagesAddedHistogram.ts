import { getDb } from './db.ts';
import { dayBuckets, weekBuckets, monthBuckets, type PeriodBucket, type BooksAddedUnit } from './booksAddedHistogram.ts';

export interface BookPagesAddedSummary {
  unit: BooksAddedUnit;
  buckets: PeriodBucket[];
  totalBookPages: number;
  missingFirstSeen: number;
  beforeWindow: number;
  addedInWindow: number;
  earliestFirstSeen: string | null;
}

export function loadBookPagesAddedBuckets(
  options: { days?: number; weeks?: number; months?: number; todayIso?: string } = {},
): BookPagesAddedSummary {
  const db = getDb();

  const nDays = options.days ?? 0;
  const nWeeks = options.weeks ?? 0;
  const nMonths = options.months ?? 0;
  const modes = [nDays > 0, nWeeks > 0, nMonths > 0].filter(Boolean).length;
  if (modes > 1) {
    throw new Error('Pass only one of --days, --weeks, --months');
  }

  let buckets: PeriodBucket[];
  let unit: BooksAddedUnit;
  if (nWeeks > 0) { buckets = weekBuckets(nWeeks, options.todayIso); unit = 'week'; }
  else if (nMonths > 0) { buckets = monthBuckets(nMonths, options.todayIso); unit = 'month'; }
  else { buckets = dayBuckets(nDays > 0 ? nDays : 7, options.todayIso); unit = 'day'; }

  const totalBookPages = (db.prepare('SELECT COUNT(*) AS c FROM book_page').get() as any).c;
  const missing = (db.prepare("SELECT COUNT(*) AS c FROM book_page WHERE first_seen IS NULL OR first_seen = ''").get() as any).c;
  const first = (db.prepare("SELECT MIN(first_seen) AS m FROM book_page WHERE first_seen IS NOT NULL AND first_seen != ''").get() as any).m;

  const windowStart = buckets[0].start;
  const beforeWindow = (db.prepare(
    `SELECT COUNT(*) AS c FROM book_page WHERE first_seen IS NOT NULL AND first_seen != '' AND first_seen < ?`
  ).get(windowStart) as any).c;

  // Grouped additions within the window, keyed by bucket start. Join books for
  // ratings so avg/median/max match the books-added report's meaning. The
  // median is computed per bucket (via window functions) rather than by
  // averaging per-day medians, so week/month buckets stay exact.
  const bucketKeySql =
    unit === 'month'
      ? "strftime('%Y-%m', bp.first_seen)"
      : unit === 'week'
        ? "date(bp.first_seen, 'weekday 0', '-6 days')"
        : 'date(bp.first_seen)';
  const grouped = db.prepare(
    `WITH rows AS (
       SELECT ${bucketKeySql} AS k, COALESCE(b.ratings, 0) AS r
       FROM book_page bp
       LEFT JOIN books b ON b.id = bp.book_id
       WHERE bp.first_seen IS NOT NULL AND bp.first_seen != '' AND bp.first_seen >= ? AND date(bp.first_seen) <= ?
     ),
     ranked AS (
       SELECT k, r,
         ROW_NUMBER() OVER (PARTITION BY k ORDER BY r) AS rn,
         COUNT(*) OVER (PARTITION BY k) AS cnt
       FROM rows
     )
     SELECT k, COUNT(*) AS c, SUM(r) AS sr, MAX(r) AS mr,
       AVG(CASE WHEN rn IN ((cnt + 1) / 2, (cnt + 2) / 2) THEN r END) AS med
     FROM ranked
     GROUP BY k`
  ).all(windowStart, buckets[buckets.length - 1].end) as { k: string; c: number; sr: number; mr: number; med: number | null }[];

  const dayToBucket = new Map<string, PeriodBucket>();
  for (const b of buckets) {
    const d = new Date(`${b.start}T00:00:00Z`);
    while (d.toISOString().slice(0, 10) <= b.end) {
      if (unit === 'month') dayToBucket.set(d.toISOString().slice(0, 7), b);
      else dayToBucket.set(d.toISOString().slice(0, 10), b);
      d.setUTCDate(d.getUTCDate() + 1);
    }
  }
  const ratingSum = new Map<string, number>();
  for (const r of grouped) {
    const b = dayToBucket.get(r.k);
    if (b) {
      b.added += r.c;
      ratingSum.set(r.k, (ratingSum.get(r.k) ?? 0) + r.sr);
      b.maxRatings = Math.max(b.maxRatings, r.mr);
      if (r.med != null) b.medianRatings = Math.round(r.med);
    }
  }
  for (const b of buckets) {
    b.avgRatings = b.added > 0 ? Math.round((ratingSum.get(unit === 'month' ? b.label : b.start) ?? 0) / b.added) : 0;
  }

  let running = beforeWindow;
  for (const b of buckets) {
    running += b.added;
    b.total = running;
  }

  let totalsAdded = 0;
  for (const b of buckets) totalsAdded += b.added;

  return {
    unit,
    buckets,
    totalBookPages,
    missingFirstSeen: missing,
    beforeWindow,
    addedInWindow: totalsAdded,
    earliestFirstSeen: first ?? null,
  };
}
