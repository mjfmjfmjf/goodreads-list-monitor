import { getDb } from './db.ts';
import { dedupeEnglishWorks, parsePublishedYear, YEAR_MIN_RATINGS } from './publishSite.ts';
import type { BookPageRow } from './publishSite.ts';

export interface YearListTarget {
  year: number;
  listId: string;
}

export const HIGHEST_RATED_YEAR_LISTS: YearListTarget[] = [
  { year: 2026, listId: '419830' },
  { year: 2025, listId: '419829' },
  { year: 2024, listId: '250123' },
  { year: 2023, listId: '418174' },
  { year: 2022, listId: '418205' },
  { year: 2021, listId: '418217' },
  { year: 2020, listId: '418227' },
  { year: 2019, listId: '418261' },
  { year: 2018, listId: '418303' },
  { year: 2017, listId: '418349' },
  { year: 2016, listId: '418852' },
  { year: 2015, listId: '419195' },
  { year: 2014, listId: '419200' },
  { year: 2013, listId: '419422' },
  { year: 2012, listId: '420796' },
  { year: 2011, listId: '421481' },
  { year: 2010, listId: '421599' },
];

export const LIST_ID_BY_YEAR = new Map(HIGHEST_RATED_YEAR_LISTS.map((entry) => [entry.year, entry.listId]));
export const YEAR_BY_LIST_ID = new Map(HIGHEST_RATED_YEAR_LISTS.map((entry) => [entry.listId, entry.year]));

export interface TargetBook {
  bookId: string;
  workId: string;
  title: string;
  author: string;
  year: number;
  avgRating: number;
  ratings: number;
  isbn13: string | null;
  isbn10: string | null;
  preferredIsbn: string | null;
}

export interface TargetSelectionOptions {
  year: number;
  minAvg?: number;
  minRatings?: number;
}

export interface SkippedTarget {
  book: TargetBook;
  reason: 'missing_isbn';
}

export interface VotePlan {
  year: number;
  listId: string;
  targetBooks: TargetBook[]; // all qualifying works in target order
  votableTargets: TargetBook[]; // first pass: has ISBN, capped to vote budget
  skippedMissingIsbn: SkippedTarget[];
  voteBudget: number;
}

export function pickPreferredIsbn(isbn13: string | null | undefined, isbn10: string | null | undefined): string | null {
  const i13 = (isbn13 ?? '').trim();
  if (i13) return i13;
  const i10 = (isbn10 ?? '').trim();
  if (i10) return i10;
  return null;
}

function toInt(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'string') return parseInt(value.replace(/,/g, ''), 10) || 0;
  return 0;
}

export function compareTargetBooks(a: TargetBook, b: TargetBook): number {
  if (a.avgRating !== b.avgRating) return b.avgRating - a.avgRating;
  if (a.ratings !== b.ratings) return b.ratings - a.ratings;
  const aid = Number(a.bookId);
  const bid = Number(b.bookId);
  if (Number.isFinite(aid) && Number.isFinite(bid) && aid !== bid) return aid - bid;
  return a.bookId.localeCompare(b.bookId);
}

export function reasonTextForBook(book: Pick<TargetBook, 'ratings' | 'avgRating'>): string {
  return `ratings=${book.ratings.toLocaleString('en-US')}, avg=${book.avgRating.toFixed(2)}`;
}

// Same English-work source as publishSite (ENGLISH_WORKS_SQL) but keeps ISBN and is_bad.
// The annual-list variant (no year predicate) selects one representative edition
// per work across all English editions, then filters by publication year in JS,
// matching the Top Rated by Year report's order.
function englishWorksWithIsbnSql(options: { year: boolean }): string {
  return `
  WITH english AS (
    SELECT b.id, b.title, b.author, b.author_id, b.work_id, b.published, b.ratings, b.avg_rating,
           b.genres, b.pages, b.first_seen,
           0 AS is_work_rep,
           b.is_bad,
           bp.reviews_count, bp.currently_reading, bp.to_read, bp.editions_count,
           bp.ratings_skewness, bp.ratings_variance, bp.ratings_kurtosis,
           bp.isbn13, bp.isbn10,
           ROW_NUMBER() OVER (
             PARTITION BY b.work_id
             ORDER BY b.ratings DESC, CAST(b.id AS INTEGER) ASC
           ) AS rn
    FROM book_page bp
    JOIN books b ON b.id = bp.book_id
    WHERE bp.language = 'English'
      AND b.work_id IS NOT NULL AND b.work_id != ''
      ${options.year ? "AND b.published LIKE '%' || @yearText || '%'" : ''}
  )
  SELECT id, title, author, author_id, work_id, published, ratings, avg_rating, is_work_rep, is_bad, genres, pages, first_seen,
         reviews_count, currently_reading, to_read, editions_count,
         ratings_skewness, ratings_variance, ratings_kurtosis,
         isbn13, isbn10
  FROM english
  WHERE rn = 1
`;
}

const ENGLISH_WORKS_WITH_ISBN_SQL = englishWorksWithIsbnSql({ year: true });
const ANNUAL_ENGLISH_WORKS_WITH_ISBN_SQL = englishWorksWithIsbnSql({ year: false });


type EnglishWorkRow = BookPageRow & { isbn13?: string | null; isbn10?: string | null; is_bad?: number | null };

export function selectTargetBooksForYear(options: TargetSelectionOptions): TargetBook[] {
  const minAvg = options.minAvg ?? 4.5;
  const minRatings = options.minRatings ?? YEAR_MIN_RATINGS;
  const rows = getDb().prepare(ENGLISH_WORKS_WITH_ISBN_SQL).all({ yearText: String(options.year) }) as EnglishWorkRow[];
  const deduped = dedupeEnglishWorks(rows) as EnglishWorkRow[];

  const targets: TargetBook[] = [];
  for (const row of deduped) {
    const year = parsePublishedYear(row.published);
    if (year !== options.year) continue;
    if (Number((row as any).is_bad) === 1) continue;
    const ratings = toInt(row.ratings);
    if (ratings < minRatings) continue;
    const avgRating = typeof row.avg_rating === 'number' ? row.avg_rating : Number(row.avg_rating ?? 0);
    if (!Number.isFinite(avgRating) || avgRating < minAvg) continue;
    const isbn13 = (row.isbn13 ?? '').trim() || null;
    const isbn10 = (row.isbn10 ?? '').trim() || null;
    targets.push({
      bookId: String(row.id),
      workId: String(row.work_id ?? ''),
      title: row.title ?? '',
      author: row.author ?? '',
      year,
      avgRating,
      ratings,
      isbn13,
      isbn10,
      preferredIsbn: pickPreferredIsbn(isbn13, isbn10),
    });
  }

  targets.sort(compareTargetBooks);
  return targets;
}

// Publication years for the annual-list voter are not limited to the static
// report window: 1889–2026 all have an annual Goodreads list.
export function parseAnnualPublishedYear(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^(\d{4})/.exec(value);
  if (!match) return null;
  const year = parseInt(match[1], 10);
  return Number.isFinite(year) ? year : null;
}

// Top Rated by Year order: most ratings first, then average rating, then
// highest book id (matching publishSite's report comparator).
export function compareAnnualReportOrder(a: TargetBook, b: TargetBook): number {
  if (a.ratings !== b.ratings) return b.ratings - a.ratings;
  if (a.avgRating !== b.avgRating) return b.avgRating - a.avgRating;
  const aid = Number(a.bookId);
  const bid = Number(b.bookId);
  if (Number.isFinite(aid) && Number.isFinite(bid) && aid !== bid) return bid - aid;
  return b.bookId.localeCompare(a.bookId);
}

// One pass over all English works, grouped by the representative edition's
// publication year. This mirrors the Top Rated by Year report ordering without
// restricting years to the report window.
export function selectAnnualTargetBooksForYears(years: Iterable<number>): Map<number, TargetBook[]> {
  const requested = new Set(Array.from(years, Number));
  const byYear = new Map<number, TargetBook[]>();
  for (const year of requested) byYear.set(year, []);
  if (requested.size === 0) return byYear;

  const rows = getDb().prepare(ANNUAL_ENGLISH_WORKS_WITH_ISBN_SQL).all() as EnglishWorkRow[];
  const deduped = dedupeEnglishWorks(rows) as EnglishWorkRow[];

  for (const row of deduped) {
    const year = parseAnnualPublishedYear(row.published);
    if (year === null || !requested.has(year)) continue;
    if (Number((row as any).is_bad) === 1) continue;
    const ratings = toInt(row.ratings);
    const avgRating = typeof row.avg_rating === 'number' ? row.avg_rating : Number(row.avg_rating ?? 0);
    const isbn13 = (row.isbn13 ?? '').trim() || null;
    const isbn10 = (row.isbn10 ?? '').trim() || null;
    byYear.get(year)!.push({
      bookId: String(row.id),
      workId: String(row.work_id ?? ''),
      title: row.title ?? '',
      author: row.author ?? '',
      year,
      avgRating: Number.isFinite(avgRating) ? avgRating : 0,
      ratings,
      isbn13,
      isbn10,
      preferredIsbn: pickPreferredIsbn(isbn13, isbn10),
    });
  }

  for (const targets of byYear.values()) targets.sort(compareAnnualReportOrder);
  return byYear;
}


export function buildVotePlan(year: number, listId: string, targetBooks: TargetBook[], voteBudget = 100): VotePlan {
  const votableTargets: TargetBook[] = [];
  const skippedMissingIsbn: SkippedTarget[] = [];

  for (const book of targetBooks) {
    if (!book.preferredIsbn) {
      skippedMissingIsbn.push({ book, reason: 'missing_isbn' });
      continue;
    }
    if (votableTargets.length < voteBudget) {
      votableTargets.push(book);
    }
  }

  return { year, listId, targetBooks, votableTargets, skippedMissingIsbn, voteBudget };
}

export interface ExistingListBook {
  bookId: string;
  title?: string;
  votes: number | null;
  position: number | null;
  reportedRank: number | null;
}

export interface PlannedRemoval {
  bookId: string;
  title?: string;
  currentVotes: number | null;
  reason: 'not_in_target' | 'over_budget';
  safeToRemove: boolean; // false if removal would leave 0 votes
}

export interface PlannedAddition {
  bookId: string;
  title: string;
  preferredIsbn: string;
  reasonText: string;
  targetRank: number; // 1-based in desired final order
}

export interface PlannedReorder {
  bookId: string;
  title: string;
  desiredPosition: number; // 1-based
  currentPosition: number | null;
}

export interface VoteActionPlan {
  year: number;
  listId: string;
  targetBooks: TargetBook[];
  votableTargets: TargetBook[];
  skippedMissingIsbn: SkippedTarget[];
  existingById: Map<string, ExistingListBook>;
  myVotedBookIds: Set<string>; // empty until Playwright spike fills it
  removals: PlannedRemoval[];
  additions: PlannedAddition[];
  reorders: PlannedReorder[];
  notes: string[];
}

export function buildVoteActionPlan(args: {
  year: number;
  listId: string;
  targetBooks: TargetBook[];
  existingBooks: ExistingListBook[];
  myVotedBookIds?: Set<string>;
  myVotesDetected?: boolean;
  voteBudget?: number;
}): VoteActionPlan {
  const voteBudget = args.voteBudget ?? 100;
  const base = buildVotePlan(args.year, args.listId, args.targetBooks, voteBudget);
  const existingById = new Map(args.existingBooks.map((b) => [b.bookId, b]));
  const myVotedBookIds = args.myVotedBookIds ?? new Set<string>();
  const targetIds = new Set(base.votableTargets.map((b) => b.bookId));
  const notes: string[] = [];

  if (!args.myVotesDetected) {
    notes.push('My-vote detection not run (dry-run/HTTP mode or not available); removals are shown as candidates only, not executable.');
  } else if (myVotedBookIds.size === 0) {
    notes.push('My-vote detection ran: no my-voted books found on this list.');
  }

  // Removals: my votes on books not in target, highest-voter books first.
  const removalCandidates: PlannedRemoval[] = [];
  for (const bookId of myVotedBookIds) {
    if (targetIds.has(bookId)) continue;
    const existing = existingById.get(bookId);
    const currentVotes = existing?.votes ?? null;
    const safeToRemove = currentVotes === null ? false : currentVotes >= 2;
    removalCandidates.push({
      bookId,
      title: existing?.title,
      currentVotes,
      reason: 'not_in_target',
      safeToRemove,
    });
  }
  removalCandidates.sort((a, b) => (b.currentVotes ?? -1) - (a.currentVotes ?? -1) || a.bookId.localeCompare(b.bookId));

  // Additions: target books missing from list (or not currently present) in target order.
  const additions: PlannedAddition[] = [];
  for (let i = 0; i < base.votableTargets.length; i++) {
    const book = base.votableTargets[i];
    if (existingById.has(book.bookId)) continue;
    additions.push({
      bookId: book.bookId,
      title: book.title,
      preferredIsbn: book.preferredIsbn!,
      reasonText: reasonTextForBook(book),
      targetRank: i + 1,
    });
  }

  // Reorders: desired final positions for votable targets that exist on list.
  const reorders: PlannedReorder[] = [];
  for (let i = 0; i < base.votableTargets.length; i++) {
    const book = base.votableTargets[i];
    const existing = existingById.get(book.bookId);
    if (!existing) continue;
    reorders.push({
      bookId: book.bookId,
      title: book.title,
      desiredPosition: i + 1,
      currentPosition: existing.position,
    });
  }

  if (base.targetBooks.length > voteBudget) {
    notes.push(`Target has ${base.targetBooks.length} qualifying works but vote budget is ${voteBudget}; only the top ${voteBudget} ISBN-bearing targets are planned.`);
  }
  if (base.skippedMissingIsbn.length > 0) {
    notes.push(`${base.skippedMissingIsbn.length} qualifying target works skipped (missing ISBN) — pass 1 is ISBN-only.`);
  }

  return {
    year: args.year,
    listId: args.listId,
    targetBooks: base.targetBooks,
    votableTargets: base.votableTargets,
    skippedMissingIsbn: base.skippedMissingIsbn,
    existingById,
    myVotedBookIds,
    removals: removalCandidates,
    additions,
    reorders,
    notes,
  };
}
