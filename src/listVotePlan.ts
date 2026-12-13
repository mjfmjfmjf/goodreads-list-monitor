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
  reason: 'missing_isbn' | 'listed_edition_missing_isbn';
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
  workId?: string | null;
  votes: number | null;
  position: number | null;
  reportedRank: number | null;
  isbn13?: string | null;
  isbn10?: string | null;
}

export interface PlannedRemoval {
  bookId: string;
  title?: string;
  currentVotes: number | null;
  reason: 'not_in_target' | 'over_budget' | 'duplicate_work' | 'shared_work';
  safeToRemove: boolean; // false if removal would leave 0 votes
}

export interface PlannedAddition {
  bookId: string;
  title: string;
  preferredIsbn: string;
  reasonText: string;
  targetRank: number; // 1-based in desired final order
  // 'listed_edition' means this work is already on the list under another
  // edition; vote that edition instead of adding a duplicate.
  source: 'target_edition' | 'listed_edition';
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

function otherVotesExcludingMine(book: ExistingListBook, myVotedBookIds: Set<string>): number {
  const total = book.votes == null ? 0 : Math.max(0, Number(book.votes));
  return Math.max(0, total - (myVotedBookIds.has(book.bookId) ? 1 : 0));
}

function listPosition(book: ExistingListBook | undefined): number {
  const position = book?.position;
  if (position == null || !Number.isFinite(position)) return Number.MAX_SAFE_INTEGER;
  return position;
}

// Annual Best Books rule: only vote for works that are NOT already on the list.
// A work where I am the sole voter is kept (removing it would drop the book);
// a work with any other voter is skipped and my vote on it is removed, freeing
// the slot for the next candidate in ratings order.
function buildAnnualVoteActionPlan(args: {
  year: number;
  listId: string;
  targetBooks: TargetBook[];
  existingBooks: ExistingListBook[];
  myVotedBookIds?: Set<string>;
  myVotesDetected?: boolean;
  voteBudget?: number;
}): VoteActionPlan {
  const voteBudget = args.voteBudget ?? 100;
  const existingById = new Map(args.existingBooks.map((b) => [b.bookId, b]));
  const myVotedBookIds = args.myVotedBookIds ?? new Set<string>();
  const notes: string[] = [];

  if (!args.myVotesDetected) {
    notes.push('My-vote detection not run (dry-run/HTTP mode or not available); removals are shown as candidates only, not executable.');
  } else if (myVotedBookIds.size === 0) {
    notes.push('My-vote detection ran: no my-voted books found on this list.');
  }

  // Index listed editions by work so eligibility is decided per work, not per edition.
  const existingByWork = new Map<string, ExistingListBook[]>();
  for (const book of args.existingBooks) {
    const workId = book.workId ? String(book.workId) : '';
    if (!workId) continue;
    const entries = existingByWork.get(workId) ?? [];
    entries.push(book);
    existingByWork.set(workId, entries);
  }

  const workHasOtherVoters = (workId: string): boolean => {
    const entries = existingByWork.get(workId);
    if (!entries) return false;
    return entries.some((entry) => otherVotesExcludingMine(entry, myVotedBookIds) > 0);
  };

  // My votes grouped by work. Only works where I am the sole voter are kept.
  const myVotedByWork = new Map<string, ExistingListBook[]>();
  const myVotesWithoutWork: ExistingListBook[] = [];
  for (const bookId of myVotedBookIds) {
    const book = existingById.get(bookId);
    if (!book) continue;
    const workId = book.workId ? String(book.workId) : '';
    if (!workId) { myVotesWithoutWork.push(book); continue; }
    const entries = myVotedByWork.get(workId) ?? [];
    entries.push(book);
    myVotedByWork.set(workId, entries);
  }

  const targetRankByWork = new Map<string, number>();
  const targetByWork = new Map<string, TargetBook>();
  for (let i = 0; i < args.targetBooks.length; i++) {
    const target = args.targetBooks[i];
    if (!target.workId || targetByWork.has(target.workId)) continue;
    targetByWork.set(target.workId, target);
    targetRankByWork.set(target.workId, i + 1);
  }

  const makeEditionTarget = (target: TargetBook | undefined, edition: ExistingListBook): TargetBook => ({
    bookId: edition.bookId,
    workId: target?.workId ?? (edition.workId ? String(edition.workId) : ''),
    title: edition.title ?? target?.title ?? '',
    author: target?.author ?? '',
    year: target?.year ?? args.year,
    avgRating: target?.avgRating ?? 0,
    ratings: target?.ratings ?? 0,
    isbn13: edition.isbn13 ?? null,
    isbn10: edition.isbn10 ?? null,
    preferredIsbn: pickPreferredIsbn(edition.isbn13, edition.isbn10),
  });

  interface SelectedVote {
    edition: TargetBook;
    rank: number;
    keep: ExistingListBook | null; // null means the edition still has to be added
  }

  const selected: SelectedVote[] = [];
  const overBudgetKeeps: ExistingListBook[] = [];
  const keptIds = new Set<string>();
  const duplicateKeeps = new Set<string>();

  // 1) Keep one vote per work I already own where nobody else has voted.
  for (const [workId, entries] of myVotedByWork) {
    if (workHasOtherVoters(workId)) continue; // unnecessary vote; removed below
    const sorted = [...entries].sort(
      (a, b) => listPosition(a) - listPosition(b) || a.bookId.localeCompare(b.bookId),
    );
    const keep = sorted[0];
    for (const extra of sorted.slice(1)) duplicateKeeps.add(extra.bookId);
    keptIds.add(keep.bookId);
    const target = targetByWork.get(workId);
    selected.push({
      edition: makeEditionTarget(target, keep),
      rank: targetRankByWork.get(workId) ?? Number.MAX_SAFE_INTEGER,
      keep,
    });
  }
  // A vote whose work cannot be resolved is kept rather than risk dropping it.
  for (const book of myVotesWithoutWork) {
    if (keptIds.has(book.bookId)) continue;
    keptIds.add(book.bookId);
    const targetIndex = args.targetBooks.findIndex((t) => t.bookId === book.bookId || (book.workId && t.workId === book.workId));
    selected.push({
      edition: makeEditionTarget(targetIndex >= 0 ? args.targetBooks[targetIndex] : undefined, book),
      rank: targetIndex >= 0 ? targetIndex + 1 : Number.MAX_SAFE_INTEGER,
      keep: book,
    });
  }

  // Keep the highest-ranked sole votes if they alone exceed the budget.
  selected.sort((a, b) => a.rank - b.rank || a.edition.bookId.localeCompare(b.edition.bookId));
  while (selected.length > voteBudget) {
    const dropped = selected.pop()!;
    if (dropped.keep) {
      overBudgetKeeps.push(dropped.keep);
      keptIds.delete(dropped.keep.bookId);
    }
  }

  // 2) Fill the rest of the budget with the next works absent from the list.
  const skipped: SkippedTarget[] = [];
  for (let i = 0; i < args.targetBooks.length && selected.length < voteBudget; i++) {
    const target = args.targetBooks[i];
    const workId = target.workId ? String(target.workId) : '';
    if (workId && existingByWork.has(workId)) continue; // already on the list
    if (existingById.has(target.bookId)) continue; // exact edition already listed
    if (!target.preferredIsbn) {
      skipped.push({ book: target, reason: 'missing_isbn' });
      continue;
    }
    selected.push({ edition: target, rank: i + 1, keep: null });
  }

  selected.sort((a, b) => a.rank - b.rank || a.edition.bookId.localeCompare(b.edition.bookId));

  const votableTargets = selected.map((entry) => entry.edition);
  const additions: PlannedAddition[] = [];
  const reorders: PlannedReorder[] = [];
  selected.forEach((entry, index) => {
    const desiredPosition = index + 1;
    if (entry.keep) {
      reorders.push({
        bookId: entry.edition.bookId,
        title: entry.edition.title,
        desiredPosition,
        currentPosition: entry.keep.position,
      });
    } else {
      additions.push({
        bookId: entry.edition.bookId,
        title: entry.edition.title,
        preferredIsbn: entry.edition.preferredIsbn!,
        reasonText: reasonTextForBook(entry.edition),
        targetRank: desiredPosition,
        source: 'target_edition',
      });
    }
  });

  // 3) Remove shared/duplicate/over-budget votes; never remove a sole vote we kept.
  const removalCandidates: PlannedRemoval[] = [];
  for (const bookId of myVotedBookIds) {
    if (keptIds.has(bookId)) continue;
    const book = existingById.get(bookId);
    const workId = book?.workId ? String(book.workId) : '';
    const shared = workId ? workHasOtherVoters(workId) : false;
    const overBudget = overBudgetKeeps.some((b) => b.bookId === bookId);
    const currentVotes = book?.votes ?? null;
    let reason: PlannedRemoval['reason'];
    let safeToRemove: boolean;
    if (duplicateKeeps.has(bookId)) {
      reason = 'duplicate_work';
      safeToRemove = true;
    } else if (shared) {
      reason = 'shared_work';
      safeToRemove = true;
    } else if (overBudget) {
      reason = 'over_budget';
      safeToRemove = true;
    } else {
      reason = 'not_in_target';
      safeToRemove = currentVotes !== null && currentVotes >= 2;
    }
    removalCandidates.push({ bookId, title: book?.title, currentVotes, reason, safeToRemove });
  }
  removalCandidates.sort((a, b) => (b.currentVotes ?? -1) - (a.currentVotes ?? -1) || a.bookId.localeCompare(b.bookId));

  // Hard safety rule: at no point may a run remove every vote from the list.
  if (myVotedBookIds.size > 0 && removalCandidates.length >= myVotedBookIds.size) {
    let keepIndex = 0;
    let keepPosition = Number.MAX_SAFE_INTEGER;
    removalCandidates.forEach((removal, index) => {
      const position = listPosition(existingById.get(removal.bookId));
      if (position < keepPosition) { keepPosition = position; keepIndex = index; }
    });
    const held = removalCandidates.splice(keepIndex, 1)[0];
    notes.push(`Holding back removal of [${held.bookId}] so at least one vote stays on the list.`);
  }

  const keptCount = selected.filter((entry) => entry.keep !== null).length;
  const sharedRemovals = removalCandidates.filter((r) => r.reason === 'shared_work').length;
  if (keptCount > 0) notes.push(`${keptCount} existing vote(s) kept where you are the only voter.`);
  if (sharedRemovals > 0) {
    notes.push(`${sharedRemovals} vote(s) on works with other voters are removed; those works are skipped and the slots go to the next candidates.`);
  }
  if (selected.length < voteBudget) {
    notes.push(`Only ${selected.length} eligible ISBN-bearing/sole-vote work(s) found for a ${voteBudget}-vote budget.`);
  }
  if (skipped.length > 0) {
    notes.push(`${skipped.length} absent candidate(s) skipped for a missing ISBN.`);
  }

  return {
    year: args.year,
    listId: args.listId,
    targetBooks: args.targetBooks,
    votableTargets,
    skippedMissingIsbn: skipped,
    existingById,
    myVotedBookIds,
    removals: removalCandidates,
    additions,
    reorders,
    notes,
  };
}

export function buildVoteActionPlan(args: {
  year: number;
  listId: string;
  targetBooks: TargetBook[];
  existingBooks: ExistingListBook[];
  myVotedBookIds?: Set<string>;
  myVotesDetected?: boolean;
  voteBudget?: number;
  annualEligibility?: boolean;
}): VoteActionPlan {
  if (args.annualEligibility) return buildAnnualVoteActionPlan(args);
  const voteBudget = args.voteBudget ?? 100;
  const base = buildVotePlan(args.year, args.listId, args.targetBooks, voteBudget);
  const existingById = new Map(args.existingBooks.map((b) => [b.bookId, b]));
  const myVotedBookIds = args.myVotedBookIds ?? new Set<string>();
  const targetIds = new Set(base.votableTargets.map((b) => b.bookId));
  const targetWorkIds = new Set(base.votableTargets.map((b) => b.workId).filter((id) => id !== ''));
  const notes: string[] = [];

  if (!args.myVotesDetected) {
    notes.push('My-vote detection not run (dry-run/HTTP mode or not available); removals are shown as candidates only, not executable.');
  } else if (myVotedBookIds.size === 0) {
    notes.push('My-vote detection ran: no my-voted books found on this list.');
  }

  // Every listed edition, keyed by work, so we never add a second edition of a
  // work the list already contains.
  const existingByWork = new Map<string, ExistingListBook[]>();
  for (const book of args.existingBooks) {
    if (!book.workId) continue;
    const list = existingByWork.get(book.workId) ?? [];
    list.push(book);
    existingByWork.set(book.workId, list);
  }

  const additions: PlannedAddition[] = [];
  const reorders: PlannedReorder[] = [];
  const skipped: SkippedTarget[] = [...base.skippedMissingIsbn];
  const keptVoteIds = new Set<string>();
  let listedEditionAdds = 0;

  for (let i = 0; i < base.votableTargets.length; i++) {
    const target = base.votableTargets[i];
    const targetRank = i + 1;
    const listed = target.workId ? existingByWork.get(target.workId) ?? [] : [];
    const targetListed = existingById.get(target.bookId);

    // If I already voted for this work (target edition or any listed edition),
    // keep that one vote and reorder it to the target position.
    const votedListed = listed.filter((b) => myVotedBookIds.has(b.bookId));
    const votedTarget = targetListed && myVotedBookIds.has(target.bookId) ? targetListed : null;
    const voted = votedTarget ?? votedListed[0] ?? null;
    if (voted) {
      keptVoteIds.add(voted.bookId);
      reorders.push({
        bookId: voted.bookId,
        title: voted.title ?? target.title,
        desiredPosition: targetRank,
        currentPosition: voted.position,
      });
      continue;
    }

    // Work is already on the list under a different edition: vote the listed
    // edition so the list does not gain a duplicate.
    if (listed.length > 0) {
      const candidate = listed.find((b) => pickPreferredIsbn(b.isbn13, b.isbn10)) ?? null;
      if (!candidate) {
        skipped.push({ book: target, reason: 'listed_edition_missing_isbn' });
        continue;
      }
      listedEditionAdds++;
      additions.push({
        bookId: candidate.bookId,
        title: candidate.title ?? target.title,
        preferredIsbn: pickPreferredIsbn(candidate.isbn13, candidate.isbn10)!,
        reasonText: reasonTextForBook(target),
        targetRank,
        source: 'listed_edition',
      });
      continue;
    }

    // New work: add the target (representative) edition by ISBN.
    if (!target.preferredIsbn) {
      skipped.push({ book: target, reason: 'missing_isbn' });
      continue;
    }
    additions.push({
      bookId: target.bookId,
      title: target.title,
      preferredIsbn: target.preferredIsbn,
      reasonText: reasonTextForBook(target),
      targetRank,
      source: 'target_edition',
    });
  }

  // Removals: any vote not kept as a target's one vote. Votes for another
  // edition of a target work are duplicate_work and are cleaned up.
  const removalCandidates: PlannedRemoval[] = [];
  for (const bookId of myVotedBookIds) {
    if (keptVoteIds.has(bookId)) continue;
    const existing = existingById.get(bookId);
    const workId = existing?.workId ?? null;
    const isTargetWork = workId ? targetWorkIds.has(workId) : targetIds.has(bookId);
    const reason: PlannedRemoval['reason'] = isTargetWork ? 'duplicate_work' : 'not_in_target';
    const currentVotes = existing?.votes ?? null;
    const safeToRemove = reason === 'duplicate_work'
      ? true
      : currentVotes === null ? false : currentVotes >= 2;
    removalCandidates.push({
      bookId,
      title: existing?.title,
      currentVotes,
      reason,
      safeToRemove,
    });
  }
  removalCandidates.sort((a, b) => (b.currentVotes ?? -1) - (a.currentVotes ?? -1) || a.bookId.localeCompare(b.bookId));

  if (base.targetBooks.length > voteBudget) {
    notes.push(`Target has ${base.targetBooks.length} qualifying works but vote budget is ${voteBudget}; only the top ${voteBudget} ISBN-bearing targets are planned.`);
  }
  if (skipped.length > 0) {
    notes.push(`${skipped.length} qualifying target works skipped (missing ISBN or listed edition has no ISBN) — pass 1 is ISBN-only.`);
  }
  if (listedEditionAdds > 0) {
    notes.push(`${listedEditionAdds} target work(s) already on the list; voting the listed edition instead of adding a duplicate.`);
  }

  return {
    year: args.year,
    listId: args.listId,
    targetBooks: base.targetBooks,
    votableTargets: base.votableTargets,
    skippedMissingIsbn: skipped,
    existingById,
    myVotedBookIds,
    removals: removalCandidates,
    additions,
    reorders,
    notes,
  };
}
