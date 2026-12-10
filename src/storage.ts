import fs from 'fs-extra';
import path from 'path';
import { parseSeriesPos } from './seriesPos.ts';
import { cachedPrepare, getDb, refreshWorkRep, TAG_PAGE_ESTIMATE_BACKFILL_SQL } from './db.ts';

export interface ListState {
  title: string;
  lastCount: number;
  seenBookIds: string[];
  ingested?: boolean;
  discoveryPage?: number;
  url?: string;
}

export interface CachedBook {
  id: string;
  title: string;
  author: string;
  authorId?: string;
  ratings: string;
  avgRating?: string;
  published: string;
  pages?: string;
  seriesPos?: number;
  genres?: string[];
  lastUpdated: string;
  tags?: { [tagName: string]: number };
  tagCount?: number;
  requiresAuth?: boolean;
  isBad?: boolean;
  failCount?: number;
  workId?: string;
  firstSeen?: string;
  isWorkRep?: boolean;
}

export interface State {
  userId: string;
  lists: {
    [listId: string]: ListState;
  };
}

export interface BookCache {
  [bookId: string]: CachedBook;
}

export interface Config {
  cookie?: string;
}

export interface AuthorCacheEntry {
  id: string;
  name?: string;
  slug: string;
  lastSeen: string;
  firstSeen?: string;
  averageRating?: string;
  numRatings?: string;
  numReviews?: string;
  numShelves?: string;
  catalogPages?: number;
  failCount?: number;
  lastError?: string;
  ratingsRate?: number;
  source?: string;
}

// Does `authors` still carry the legacy strike counter? Checked once per process
// and cached: the migration that drops it runs with crawlers stopped, so the
// answer cannot change under a running sweep.
let legacyFailCountCol: boolean | undefined;
function legacyFailCountColumnPresent(db: any): boolean {
  if (legacyFailCountCol === undefined) {
    try {
      const cols = db.prepare('PRAGMA table_info(authors)').all() as { name: string }[];
      legacyFailCountCol = cols.some((c) => c.name === 'fail_count');
    } catch {
      legacyFailCountCol = false;
    }
  }
  return legacyFailCountCol;
}

// The whole ledger as authorId -> failCount, for candidate selection. One query
// instead of one per candidate: the ledger is small (hundreds of rows) and the
// sweeps filter tens of thousands of candidates.
//
// Until `author-ledger-migrate --apply` drops `authors.fail_count`, the two
// ledgers must be UNIONED, not swapped. They barely overlap (on the live DB 569
// ids are only in the legacy column, 721 only in the ledger) because the legacy
// counter was written by years of past crawls. Filtering on the ledger alone
// silently re-admitted every author the legacy counter had already retired at
// the threshold — 519 never-crawled authors at fail_count >= 5, which is how a
// `--sortBy topRatings` queue GREW (235,645 -> 235,907) instead of shrinking.
// Take the max so an author is skipped if EITHER ledger says it is exhausted.
export function getDatabase(): any {
  return getDb();
}

export function loadStrikeMap(): Map<string, number> {
  const db = getDb();
  const merged = new Map<string, number>();
  for (const r of db.prepare('SELECT author_id, fail_count FROM author_scrape_failures').all() as any[]) {
    merged.set(r.author_id, r.fail_count ?? 0);
  }
  if (legacyFailCountColumnPresent(getDb())) {
    for (const r of db.prepare('SELECT id, fail_count FROM authors WHERE fail_count > 0').all() as any[]) {
      merged.set(r.id, Math.max(merged.get(r.id) ?? 0, r.fail_count ?? 0));
    }
  }
  return merged;
}

// Minimum time between two stats observations before a per-day ratings-growth
// rate is recorded, so a back-to-back scrape (or an unlucky same-day update)
// can't blow up Δ/day into an astronomical ranking.
export const GROWTH_RATE_MIN_DAYS = 1;

export interface AuthorCache {
  [authorId: string]: AuthorCacheEntry;
}

export interface AuthorStats {
  averageRating?: string;
  numRatings?: string;
  numReviews?: string;
  numShelves?: string;
  name?: string;
  slug?: string;
}

const parseNum = (s?: string): number => parseInt((s || '0').replace(/,/g, ''), 10) || 0;

export function updateAuthorStats(entry: AuthorCacheEntry, stats: AuthorStats): boolean {
  const existingRatings = parseNum(entry.numRatings);
  const existingReviews = parseNum(entry.numReviews);
  const newRatings = parseNum(stats.numRatings);
  const newReviews = parseNum(stats.numReviews);

  if (newRatings < existingRatings || newReviews < existingReviews) return false;

  // Was this author already stats-captured? A minted author (created by a
  // book/list walk, numRatings undefined) has no baseline, so the first scrape
  // only establishes one — the growth rate needs a second observation.
  const hadPriorCapture = entry.numRatings !== undefined;
  const priorSeenMs = hadPriorCapture ? Date.parse(entry.lastSeen ?? '') : Number.NaN;

  let changed = false;
  if (stats.averageRating !== undefined && entry.averageRating !== stats.averageRating) {
    entry.averageRating = stats.averageRating;
    changed = true;
  }
  if (stats.numRatings !== undefined && entry.numRatings !== stats.numRatings) {
    entry.numRatings = stats.numRatings;
    changed = true;
  }
  if (stats.numReviews !== undefined && entry.numReviews !== stats.numReviews) {
    entry.numReviews = stats.numReviews;
    changed = true;
  }
  if (stats.numShelves !== undefined && entry.numShelves !== stats.numShelves) {
    entry.numShelves = stats.numShelves;
    changed = true;
  }

  // Ratings-growth rate: Δratings / days since the previous stats observation
  // (last_seen was stamped at that scrape). Only updated when ratings actually
  // grew and the window is meaningful; otherwise the previous rate is kept.
  if (changed && newRatings > existingRatings && hadPriorCapture && Number.isFinite(priorSeenMs) && priorSeenMs > 0) {
    const elapsedDays = (Date.now() - priorSeenMs) / 86400000;
    if (elapsedDays >= GROWTH_RATE_MIN_DAYS) {
      entry.ratingsRate = Math.round(((newRatings - existingRatings) / elapsedDays) * 100) / 100;
    }
  }

  if (changed) entry.lastSeen = new Date().toISOString();
  return changed;
}

// ── Books ──────────────────────────────────────────────────────────

function rowToBook(row: any): CachedBook {
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    authorId: row.author_id || undefined,
    ratings: String(row.ratings ?? 0),
    avgRating: row.avg_rating != null ? String(row.avg_rating) : undefined,
    published: row.published,
    pages: row.pages != null ? String(row.pages) : undefined,
    seriesPos: row.series_pos ?? undefined,
    genres: row.genres ? JSON.parse(row.genres) : undefined,
    lastUpdated: row.last_updated,
    tags: row.tags ? JSON.parse(row.tags) : undefined,
    requiresAuth: row.requires_auth === 1,
    isBad: row.is_bad === 1,
    failCount: row.fail_count || undefined,
    workId: row.work_id || undefined,
    firstSeen: row.first_seen || undefined,
    isWorkRep: row.is_work_rep === 1,
  };
}

export function loadBookCache(): BookCache {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM books').all();
  const cache: BookCache = {};
  for (const row of rows) {
    const book = rowToBook(row);
    cache[book.id] = book;
  }
  return cache;
}

// Stream the full `books` table one row at a time as CachedBook objects,
// O(1) memory — the replacement for loadBookCache() in iteration-only
// consumers (histograms, summaries, audits, sync helpers). The caller may
// `break` early; better-sqlite3 frees the statement once the cursor (and the
// generator) is garbage collected.
//
// `opts.minRatings` (when > 0) is pushed into SQL as `WHERE ratings >= ?` so
// the scan seeks idx_books_ratings and only rowToBook()s the matching slice —
// the difference between scanning ~13M rows (each with a JSON.parse of
// genres/tags) and a few hundred thousand. Rows with NULL ratings are excluded
// by the predicate, which matches the JS `parseNum(ratings) >= minRatings`
// check for any min > 0 (NULL maps to 0, which is never >= min > 0).
export function* iterateBooks(opts: { minRatings?: number } = {}): Generator<CachedBook> {
  const min = opts.minRatings ?? 0;
  const useMin = min > 0;
  const stmt = getDb().prepare(`SELECT * FROM books${useMin ? ' WHERE ratings >= ?' : ''}`);
  const cursor = useMin ? stmt.iterate(min) : stmt.iterate();
  for (const row of cursor) {
    yield rowToBook(row);
  }
}

// Stream the full `authors` table one row at a time as AuthorCacheEntry objects,
// O(1) memory — the replacement for loadAuthorCache() in iteration-only
// consumers (status, topology, selection/review commands). Scan/filter/sort over
// the whole table still reads all rows (that data is the input), but it never
// materializes the ~960k-row id-keyed object at once.
export function* iterateAuthors(): Generator<AuthorCacheEntry & { name: string }> {
  const stmt = getDb().prepare('SELECT * FROM authors');
  for (const row of stmt.iterate()) {
    yield rowToAuthor(row);
  }
}

// Stream arbitrary projection rows (e.g. 'SELECT ratings, work_id FROM books')
// for SQL-side aggregation, keeping memory flat. Rows are raw DB columns, NOT
// CachedBook objects — use only the columns you select.
export function* streamRows<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Generator<T> {
  const stmt = getDb().prepare(sql);
  for (const row of stmt.iterate(...(params as any[]))) {
    yield row as T;
  }
}

const BOOK_UPSERT_SQL = `
  INSERT INTO books (id, title, author, author_id, ratings, avg_rating, published, pages, series_pos, genres, last_updated, tags, requires_auth, is_bad, fail_count, work_id, first_seen)
  VALUES (@id, @title, @author, @authorId, @ratings, @avgRating, @published, @pages, @seriesPos, @genres, @lastUpdated, @tags, @requiresAuth, @isBad, @failCount, @workId, COALESCE(@firstSeen, @lastUpdated))
  ON CONFLICT(id) DO UPDATE SET
    title=excluded.title, author=excluded.author, author_id=excluded.author_id,
    ratings=excluded.ratings, avg_rating=excluded.avg_rating, published=excluded.published,
    pages=excluded.pages, series_pos=excluded.series_pos, genres=excluded.genres,
    last_updated=excluded.last_updated, tags=excluded.tags,
    requires_auth=excluded.requires_auth, is_bad=excluded.is_bad, fail_count=excluded.fail_count,
    work_id=COALESCE(excluded.work_id, work_id),
    first_seen=COALESCE(books.first_seen, excluded.first_seen)
`;

function bindBook(book: CachedBook) {
  return {
    id: book.id,
    title: book.title,
    author: book.author,
    authorId: book.authorId || null,
    ratings: parseNum(book.ratings),
    // A book with no ratings has no average to scrape — record it as 0 so the
    // field is populated, not NULL. A book WITH ratings but no avg is a scrape
    // gap and must stay NULL so it stays detectable/backfillable.
    avgRating: book.avgRating ? parseFloat(book.avgRating) : (parseNum(book.ratings) === 0 ? 0 : null),
    published: book.published,
    pages: book.pages ? parseInt(book.pages, 10) : null,
    seriesPos: book.seriesPos ?? null,
    genres: book.genres ? JSON.stringify(book.genres) : null,
    lastUpdated: book.lastUpdated,
    tags: book.tags ? JSON.stringify(book.tags) : null,
    requiresAuth: book.requiresAuth ? 1 : 0,
    isBad: book.isBad ? 1 : 0,
    failCount: book.failCount ?? null,
    workId: book.workId || null,
    firstSeen: book.firstSeen || null,
  };
}

export function upsertBook(book: CachedBook): void {
  const db = getDb();
  db.prepare(BOOK_UPSERT_SQL).run(bindBook(book));
  if (book.workId) refreshWorkRep(db, book.workId);
}

export function getBook(id: string): CachedBook | undefined {
  const row = getDb().prepare('SELECT * FROM books WHERE id = ?').get(id) as any;
  return row ? rowToBook(row) : undefined;
}

export function countBooks(): number {
  const row = getDb().prepare('SELECT COUNT(*) AS c FROM books').get() as any;
  return row?.c ?? 0;
}

export function countAuthors(): number {
  const row = getDb().prepare('SELECT COUNT(*) AS c FROM authors').get() as any;
  return row?.c ?? 0;
}

export function deleteBook(id: string): boolean {
  return getDb().prepare('DELETE FROM books WHERE id = ?').run(id).changes > 0;
}

// One author credited on an author-page book row. A multi-author edition links
// every credit, but only the first link supplies `authorId`; the rest used to be
// dropped, which left their ids referenced by `books.author_id` with no
// `authors` row.
export interface AuthorCredit {
  id: string;
  name?: string;
  slug?: string;
}

export interface AuthorPageBookRow {
  id: string;
  title: string;
  author: string;
  authorId?: string;
  ratings?: string;
  avgRating?: string;
  published?: string;
  workId?: string;
  credits?: AuthorCredit[];
}

export type AuthorPageMergeOutcome =
  | { kind: 'insert'; book: CachedBook }
  | { kind: 'update'; book: CachedBook }
  | { kind: 'skip' };

const BLANK_SENTINELS = new Set(['unknown', 'null', 'unknown author', 'n/a']);
const isBlank = (s?: string | null) => !s || !s.trim() || BLANK_SENTINELS.has(s.trim().toLowerCase());

export function computeAuthorPageMerge(existing: CachedBook | undefined, inc: AuthorPageBookRow): AuthorPageMergeOutcome {
  const now = new Date().toISOString();
  if (!existing) {
    return {
      kind: 'insert',
      book: {
        id: inc.id,
        title: inc.title,
        author: inc.author,
        authorId: inc.authorId,
        ratings: String(parseNum(inc.ratings)),
        avgRating: inc.avgRating,
        published: inc.published ?? 'Unknown',
        workId: inc.workId,
        lastUpdated: now,
        requiresAuth: false,
        isBad: false,
      },
    };
  }
  const patch: Partial<CachedBook> = {};
  if (isBlank(existing.title) && !isBlank(inc.title)) patch.title = inc.title;
  if (isBlank(existing.author) && !isBlank(inc.author)) patch.author = inc.author;
  if (!existing.authorId && inc.authorId) patch.authorId = inc.authorId;
  if ((parseNum(existing.ratings) === 0) && parseNum(inc.ratings) > 0) patch.ratings = String(parseNum(inc.ratings));
  if (!existing.avgRating && inc.avgRating) patch.avgRating = inc.avgRating;
  if (isBlank(existing.published) && !isBlank(inc.published)) patch.published = inc.published;
  if (!existing.workId && inc.workId) patch.workId = inc.workId;
  if (Object.keys(patch).length === 0) return { kind: 'skip' };
  return { kind: 'update', book: { ...existing, ...patch, lastUpdated: now } };
}

// Mint every author credited on the page, not just the page owner. A row's
// `author_id` comes from its first author link, so co-authors on multi-author
// editions would otherwise be referenced by `books.author_id` but never get an
// `authors` row — the author-page merge was the one ingestion path that skipped
// the author sync every other path runs. Reusing `syncAuthorsToCache` keeps the
// write path non-destructive: an existing row keeps its scraped name/stats and
// only gets the observed slug refreshed.
function syncAuthorCreditsFromAuthorPage(books: AuthorPageBookRow[]): void {
  const seen = new Set<string>();
  const credits: { author: string; authorId: string; authorSlug: string }[] = [];
  for (const book of books) {
    for (const credit of book.credits ?? []) {
      const id = String(credit.id || '');
      const name = credit.name?.trim();
      const slug = credit.slug?.trim();
      if (!id || !name || !slug || seen.has(id)) continue;
      seen.add(id);
      credits.push({ author: name, authorId: id, authorSlug: slug });
    }
  }
  if (credits.length) syncAuthorsToCache(credits, {}, 'author_page_merge');
}

export function mergeBooksFromAuthorPage(books: AuthorPageBookRow[]): { inserted: number; updated: number; skipped: number } {
  const db = getDb();
  syncAuthorCreditsFromAuthorPage(books);
  const result = { inserted: 0, updated: 0, skipped: 0 };
  const updateStmt = db.prepare(`
    UPDATE books SET
      title = COALESCE(@title, title),
      author = COALESCE(@author, author),
      author_id = COALESCE(@authorId, author_id),
      ratings = COALESCE(@ratings, ratings),
      avg_rating = COALESCE(@avgRating, avg_rating),
      published = COALESCE(@published, published),
      work_id = COALESCE(@workId, work_id),
      last_updated = @lastUpdated
    WHERE id = @id
  `);
  for (const inc of books) {
    if (!inc.id) continue;
    const existing = getBook(inc.id);
    const outcome = computeAuthorPageMerge(existing, inc);
    if (outcome.kind === 'insert') {
      upsertBook(outcome.book);
      result.inserted++;
    } else if (outcome.kind === 'update') {
      const b = outcome.book;
      updateStmt.run({
        id: b.id,
        title: b.title ?? null,
        author: b.author ?? null,
        authorId: b.authorId || null,
        ratings: b.ratings ? parseNum(b.ratings) : null,
        avgRating: b.avgRating ? parseFloat(b.avgRating) : (parseNum(b.ratings) === 0 ? 0 : null),
        published: b.published ?? null,
        workId: b.workId || null,
        lastUpdated: b.lastUpdated,
      });
      if (b.workId) refreshWorkRep(db, b.workId);
      result.updated++;
    } else {
      result.skipped++;
    }
  }
  return result;
}


// ── Tag books ─────────────────────────────────────────────────────

export interface TagBookRow {
  tagName: string;
  bookId: string;
  position?: number;
  shelved?: number;
  harvestedAt: string;
}

// Upsert a tag membership. PK is (tag_name, book_id), so re-reading a tag
// refreshes an existing row's position + timestamp rather than duplicating it.
// Different books can share the same position across reads — each stays its own
// (tag, book) row, accumulating historical tag → book → position mappings over time.
export function upsertTagBooks(tag: string, books: { id: string; position?: number; shelved?: number }[]): void {
  const db = getDb();
  if (!books.length) return;
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO tag_books (tag_name, book_id, position, shelved, harvested_at)
    VALUES (@tagName, @bookId, @position, @shelved, @harvestedAt)
    ON CONFLICT(tag_name, book_id) DO UPDATE SET
      position = excluded.position,
      shelved = excluded.shelved,
      harvested_at = excluded.harvested_at
  `);
  for (const book of books) {
    if (!book.id) continue;
    stmt.run({
      tagName: tag,
      bookId: book.id,
      position: book.position ?? null,
      shelved: book.shelved ?? null,
      harvestedAt: now,
    });
  }
}

export function loadTagBooks(tag?: string, bookId?: string): TagBookRow[] {
  const db = getDb();
  const clauses: string[] = [];
  const params: any[] = [];
  if (tag !== undefined) {
    clauses.push('tag_name = ?');
    params.push(tag);
  }
  if (bookId !== undefined) {
    clauses.push('book_id = ?');
    params.push(bookId);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db.prepare(`SELECT * FROM tag_books ${where} ORDER BY tag_name, position`).all(...params) as any[];
  return rows.map(row => ({
    tagName: row.tag_name,
    bookId: row.book_id,
    position: row.position ?? undefined,
    shelved: row.shelved ?? undefined,
    harvestedAt: row.harvested_at,
  }));
}

// ── Tag shelf page stats ─────────────────────────────────────────
// Per-tag knowledge about how many pages its Goodreads shelf actually has.
// `last_page_seen` is measured from the shelf's own pagination footer during a
// scrape; `estimate_page` is a probable value backfilled for tags scraped
// before that measurement existed (harvest-derived or member-count-guess).

export interface TagStatsRow {
  tagName: string;
  lastPageSeen: number | null;
  estimatePage: number | null;
  estimateSource: string | null;
  updated: string;
}

export function persistShelfPageCount(tag: string, pages: number): void {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO tag_stats (tag_name, last_page_seen, updated)
    VALUES (@tagName, @pages, @now)
    ON CONFLICT(tag_name) DO UPDATE SET
      last_page_seen = excluded.last_page_seen,
      updated = excluded.updated
  `).run({ tagName: tag, pages, now });
}

export function getKnownShelfPages(tag: string): number | null {
  const row = getDb().prepare(
    'SELECT COALESCE(last_page_seen, estimate_page) AS pages FROM tag_stats WHERE tag_name = ?'
  ).get(tag) as any;
  return row && typeof row.pages === 'number' ? row.pages : null;
}

// ── Work shelf scrapes (/work/shelves/<workId>) ─────────────────────
// Tracks when we last scraped all user shelves for a work so we don't
// re-scrape too frequently. The actual shelf memberships are stored in
// work_tag_books (keyed by work_id) to avoid polluting tag_books which is
// keyed by edition/book id and consumed by many tools.
export function getLastWorkShelfScrape(bookId: string): string | null {
  const row = getDb().prepare(
    'SELECT scraped_at FROM work_shelf_scrapes WHERE book_id = ?'
  ).get(bookId) as any;
  return row?.scraped_at ?? null;
}

export function recordWorkShelfScrape(bookId: string, tagsCount: number): void {
  const db = getDb();
  db.prepare(`
    INSERT INTO work_shelf_scrapes (book_id, scraped_at, tags_count)
    VALUES (@bookId, @scrapedAt, @tagsCount)
    ON CONFLICT(book_id) DO UPDATE SET
      scraped_at = excluded.scraped_at,
      tags_count = excluded.tags_count
  `).run({ bookId, scrapedAt: new Date().toISOString(), tagsCount });
}

export function upsertWorkShelfTags(workId: string, shelves: { tag: string; shelved: number }[]): void {
  // Write to work_tag_books keyed by work_id (not edition book_id). Position
  // is not meaningful on /work/shelves page, so leave it null. Normalize tags
  // to lowercase (AGENTS: lowercased at storage).
  const db = getDb();
  if (!shelves.length) return;
  const now = new Date().toISOString();
  const stmt = db.prepare(`
    INSERT INTO work_tag_books (work_id, tag_name, position, shelved, harvested_at)
    VALUES (@workId, @tagName, NULL, @shelved, @harvestedAt)
    ON CONFLICT(work_id, tag_name) DO UPDATE SET
      shelved = excluded.shelved,
      harvested_at = excluded.harvested_at
  `);
  for (const s of shelves) {
    const tag = (s.tag || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (!tag) continue;
    stmt.run({ workId, tagName: tag, shelved: s.shelved ?? null, harvestedAt: now });
  }
  recordWorkShelfScrape(workId, shelves.length);
}

// The last page count actually MEASURED from a live pagination footer, ignoring
// the backfilled estimate_page guess. That estimate is a shelf_book_count/50
// division and can be wildly off (e.g. "manga" estimates 125,293 pages against
// a real shelf ~3 orders of magnitude smaller), so it is fine for capping a
// first-ever crawl but NOT safe as the start of a tail read. The tag-recent-
// monitor (PLAN-tag-recent-monitor.md) anchors on the tag_books xref instead and
// only falls back to this for a tag with no xref rows at all.
export function getMeasuredShelfPages(tag: string): number | null {
  const row = getDb().prepare('SELECT last_page_seen FROM tag_stats WHERE tag_name = ?').get(tag) as any;
  return row && typeof row.last_page_seen === 'number' ? row.last_page_seen : null;
}

// Batched anchor lookup for a whole tag list: how far down each tag's shelf we
// have already harvested, derived from tag_books itself. `position` is the
// book's GLOBAL 1-based shelf position (scraper.ts: `bookPos = (startPage - 1) * 50`,
// then incremented), so max_position / BOOKS_PER_SHELF_PAGE is the last page we
// read for that tag — a far better tail anchor than a page number, and it needs
// no live request. One chunked query per 400 tags (~1.3s for the full 4,084).
export interface TagAnchorRow {
  bookCount: number;
  maxPosition: number | null;
  measuredPage: number | null;
}

export function loadTagAnchors(tags: string[]): Map<string, TagAnchorRow> {
  const db = getDb();
  const out = new Map<string, TagAnchorRow>();
  const CHUNK = 400;
  for (let i = 0; i < tags.length; i += CHUNK) {
    const slice = tags.slice(i, i + CHUNK);
    const placeholders = slice.map(() => '?').join(',');
    const rows = db.prepare(`
      SELECT t.tag_name, COUNT(*) AS book_count, MAX(t.position) AS max_position, s.last_page_seen
      FROM tag_books t
      LEFT JOIN tag_stats s ON s.tag_name = t.tag_name
      WHERE t.tag_name IN (${placeholders})
      GROUP BY t.tag_name
    `).all(...slice) as any[];
    for (const r of rows) {
      out.set(String(r.tag_name), {
        bookCount: r.book_count ?? 0,
        maxPosition: r.max_position ?? null,
        measuredPage: typeof r.last_page_seen === 'number' ? r.last_page_seen : null,
      });
    }
  }
  return out;
}

export function loadTagStats(tag?: string): TagStatsRow[] {
  const db = getDb();
  const rows = tag !== undefined
    ? db.prepare('SELECT * FROM tag_stats WHERE tag_name = ?').all(tag)
    : db.prepare('SELECT * FROM tag_stats ORDER BY tag_name').all();
  return (rows as any[]).map(r => ({
    tagName: r.tag_name,
    lastPageSeen: r.last_page_seen ?? null,
    estimatePage: r.estimate_page ?? null,
    estimateSource: r.estimate_source ?? null,
    updated: r.updated,
  }));
}

// Re-runs the tag_stats estimate backfill against the current DB (idempotent:
// rows already present, including measured last_page_seen values, are kept).
export function backfillTagPageEstimates(): void {
  getDb().exec(TAG_PAGE_ESTIMATE_BACKFILL_SQL);
}

// ── Goodreads /shelf directory snapshot ───────────────────────────
// Separates the directory's advertised "# books" count and popularity rank
// from our crawl bookkeeping (tag_stats) and the different /genres/list counts
// (genres.member_count). One row per tag, refreshed on each directory scrape.

export interface ShelfTagDirectoryRow {
  tagName: string;
  bookCount: number;
  rank: number;
  scrapedAt: string;
}

export function upsertShelfTagDirectory(rows: ShelfTagDirectoryRow[]): void {
  const db = getDb();
  if (rows.length === 0) return;
  const stmt = db.prepare(`
    INSERT INTO shelf_tag_directory (tag_name, book_count, rank, scraped_at)
    VALUES (@tagName, @bookCount, @rank, @scrapedAt)
    ON CONFLICT(tag_name) DO UPDATE SET
      book_count = excluded.book_count,
      rank = excluded.rank,
      scraped_at = excluded.scraped_at
  `);
  for (const row of rows) {
    const tagName = row.tagName.trim().toLowerCase();
    if (!tagName) continue;
    stmt.run({ tagName, bookCount: row.bookCount, rank: row.rank, scrapedAt: row.scrapedAt });
  }
}

export function loadShelfTagDirectory(limit = 1000): ShelfTagDirectoryRow[] {
  return getDb()
    .prepare(
      `SELECT tag_name AS tagName, book_count AS bookCount, rank, scraped_at AS scrapedAt
       FROM shelf_tag_directory
       ORDER BY book_count DESC, rank ASC
       LIMIT ?`,
    )
    .all(limit) as ShelfTagDirectoryRow[];
}

// ── List scrapes ────────────────────────────────────────────────
// Record which lists have been scraped all the way to the end, so repeat
// walks can skip recently-harvested lists without re-crawling them.

export interface ListScrapeRow {
  listId: string;
  listName: string;
  firstScraped: string;
  lastScraped: string;
  numScraped: number;             // completed scrapes (1 on first, +1 per re-crawl)
  numBooksScraped: number | null; // books in the last completed crawl
}

// numBooksScraped = books returned by the last completed crawl. Pass null
// (default) to leave a previously-recorded count untouched; pass 0 for a gone
// list. Every call increments the completed-scrape counter (num_scraped).
export function upsertListScrape(
  listId: string,
  listName: string | null,
  now = new Date().toISOString(),
  numBooksScraped: number | null = null,
): void {
  getDb().prepare(`
    INSERT INTO list_scrapes (list_id, list_name, first_scraped, last_scraped, num_scraped, num_books_scraped)
    VALUES (@listId, @listName, @now, @now, 1, @numBooksScraped)
    ON CONFLICT(list_id) DO UPDATE SET
      list_name = COALESCE(excluded.list_name, list_scrapes.list_name),
      last_scraped = excluded.last_scraped,
      num_scraped = COALESCE(list_scrapes.num_scraped, 0) + 1,
      num_books_scraped = COALESCE(excluded.num_books_scraped, list_scrapes.num_books_scraped)
  `).run({ listId, listName, now, numBooksScraped });
}

export function loadListScrape(listId: string): ListScrapeRow | undefined {
  const row = getDb().prepare('SELECT * FROM list_scrapes WHERE list_id = ?').get(listId) as any;
  return row
    ? {
        listId: row.list_id,
        listName: row.list_name,
        firstScraped: row.first_scraped,
        lastScraped: row.last_scraped,
        numScraped: Number(row.num_scraped ?? 0),
        numBooksScraped: row.num_books_scraped ?? null,
      }
    : undefined;
}

// ── List header metadata ─────────────────────────────────────────
// The list page's right-hand sidebar states how many books/voters it has, when
// it was created and by whom, and how many likes it has. This is read on page 1
// of EVERY list read (partial crawls included), so unlike list_scrapes it is not
// a "completed crawl" ledger. Counts track the latest read; the creation date
// and creator are immutable and only ever fill in. last_seen advances on every
// accepted read; last_changed/num_changed advance only when a tracked header
// value (books, voters, likes, created, creator) actually differs.

export interface ListMeta {
  numBooks?: number;
  numVoters?: number;
  createdAt?: string; // YYYY-MM-DD
  // Raw header date as Goodreads rendered it, e.g. "May 1st, 2013" or a
  // year-less "January 17th" (current-year lists). Kept so the year assumed for
  // createdAt can be audited/corrected later.
  createdAtRaw?: string;
  creatorId?: string;
  creatorName?: string;
  numLikes?: number;
  // Set when a read found no parseable header metadata (dead/deleted/static page).
  metaMissing?: boolean;
  // Set when the page states "This is a static list."
  isStatic?: boolean;
}

export interface ListMetaRow extends ListMeta {
  listId: string;
  firstSeen: string;
  lastSeen: string;
  lastChanged: string | null;
  numChanged: number;
}

// Only report-facing header values count as a change. meta_missing/is_static
// are operational flags (dead page, static list), and first_seen/last_seen are
// observation times; none of them bump num_changed.
const LIST_META_VALUE_CHANGED_SQL = `(COALESCE(@numBooks, num_books) IS NOT num_books
  OR COALESCE(@numVoters, num_voters) IS NOT num_voters
  OR COALESCE(@numLikes, num_likes) IS NOT num_likes
  OR COALESCE(created_at, @createdAt) IS NOT created_at
  OR COALESCE(created_at_raw, @createdAtRaw) IS NOT created_at_raw
  OR COALESCE(creator_id, @creatorId) IS NOT creator_id
  OR COALESCE(creator_name, @creatorName) IS NOT creator_name)`;

export function upsertListMeta(listId: string, meta: ListMeta, now = new Date().toISOString()): void {
  const hasAny = meta.numBooks != null || meta.numVoters != null || meta.createdAt != null ||
    meta.createdAtRaw != null || meta.creatorId != null || meta.creatorName != null ||
    meta.numLikes != null || meta.metaMissing != null || meta.isStatic != null;
  // A page we could not parse at all and know nothing about must not mint a row.
  if (!hasAny) return;
  const metaMissing = meta.metaMissing ? 1 : 0;
  const isStatic = meta.isStatic ? 1 : 0;
  getDb().prepare(`
    INSERT INTO list_meta (list_id, num_books, num_voters, created_at, created_at_raw, creator_id, creator_name, num_likes, meta_missing, is_static, num_changed, last_changed, first_seen, last_seen)
    VALUES (@listId, @numBooks, @numVoters, @createdAt, @createdAtRaw, @creatorId, @creatorName, @numLikes, @metaMissing, @isStatic, 0, NULL, @now, @now)
    ON CONFLICT(list_id) DO UPDATE SET
      num_books = COALESCE(@numBooks, num_books),
      num_voters = COALESCE(@numVoters, num_voters),
      created_at = COALESCE(created_at, @createdAt),
      created_at_raw = COALESCE(created_at_raw, @createdAtRaw),
      creator_id = COALESCE(creator_id, @creatorId),
      creator_name = COALESCE(creator_name, @creatorName),
      num_likes = COALESCE(@numLikes, num_likes),
      meta_missing = CASE WHEN @metaMissing = 1 THEN 1 ELSE meta_missing END,
      is_static = CASE WHEN @isStatic = 1 THEN 1 ELSE is_static END,
      num_changed = COALESCE(num_changed, 0) + CASE WHEN ${LIST_META_VALUE_CHANGED_SQL} THEN 1 ELSE 0 END,
      last_changed = CASE WHEN ${LIST_META_VALUE_CHANGED_SQL} THEN @now ELSE last_changed END,
      last_seen = @now
  `).run({
    listId,
    numBooks: meta.numBooks ?? null,
    numVoters: meta.numVoters ?? null,
    createdAt: meta.createdAt ?? null,
    createdAtRaw: meta.createdAtRaw ?? null,
    creatorId: meta.creatorId ?? null,
    creatorName: meta.creatorName ?? null,
    numLikes: meta.numLikes ?? null,
    metaMissing,
    isStatic,
    now,
  });
}

export function loadListMeta(listId: string): ListMetaRow | undefined {
  const row = getDb().prepare('SELECT * FROM list_meta WHERE list_id = ?').get(listId) as any;
  if (!row) return undefined;
  return {
    listId: row.list_id,
    numBooks: row.num_books ?? undefined,
    numVoters: row.num_voters ?? undefined,
    createdAt: row.created_at ?? undefined,
    createdAtRaw: row.created_at_raw ?? undefined,
    creatorId: row.creator_id ?? undefined,
    creatorName: row.creator_name ?? undefined,
    numLikes: row.num_likes ?? undefined,
    metaMissing: !!row.meta_missing,
    isStatic: !!row.is_static,
    firstSeen: row.first_seen,
    lastSeen: row.last_seen,
    lastChanged: row.last_changed ?? null,
    numChanged: Number(row.num_changed ?? 0),
  };
}

// ── List tags ────────────────────────────────────────────────────
// The unified list↔tag xref: a list's "Tags:" sidebar (list/show/<id>, e.g.
// list 35080 carries 1000000, goodreads-statistics, million, ...) AND the
// Listopia directory membership recorded by a walk of that tag. One row per
// (list, tag); from_sidebar / from_directory say which routes taught us.
// first_seen is never re-stamped; last_seen advances on each read, so the pair
// records both "we have seen this tag" and "we still saw it at <last_seen>".

export interface ListTagRow {
  listId: string;
  tagName: string;
  firstSeen: string;
  lastSeen: string;
}

export function loadListTags(listId: string): ListTagRow[] {
  const rows = getDb().prepare(
    'SELECT * FROM list_tags WHERE list_id = ? ORDER BY tag_name',
  ).all(listId) as any[];
  return rows.map(r => ({ listId: r.list_id, tagName: r.tag_name, firstSeen: r.first_seen, lastSeen: r.last_seen }));
}

// ── List tags xref + directory walk history ────────────────────────
// list_tags is the ONE list↔tag xref. Two routes learn an association:
//   from_sidebar   — the list's own "Tags:" sidebar (a walk OF the list);
//   from_directory — the Listopia /list/tag/<tag> directory (a walk of the
//                    TAG that enumerated this list).
// "Did I walk this directory tag, when, and what did it yield?" lives one
// table over, in list_tag_walk_history.

// Idempotent single-statement upserts (no db.transaction) so these are safe to
// call from a crawl that already holds the database-wide write lock.

export function upsertListTags(listId: string, tags: string[], now = new Date().toISOString()): void {
  const stmt = getDb().prepare(`
    INSERT INTO list_tags (list_id, tag_name, first_seen, last_seen, from_sidebar, from_directory)
    VALUES (@listId, @tagName, @now, @now, 1, 0)
    ON CONFLICT(list_id, tag_name) DO UPDATE SET
      last_seen = excluded.last_seen,
      from_sidebar = 1
  `);
  for (const tagName of tags) {
    if (!tagName) continue;
    stmt.run({ listId, tagName, now });
  }
}

// Directory membership: every list the tag's directory yielded, marked as
// learned through that route. A sidebar row that later gets re-found by a walk
// keeps its original first_seen and flips on from_directory — one xref, both
// facts, no second table to keep in sync.
export function recordListTagMembership(tagName: string, listIds: string[], now = new Date().toISOString()): void {
  const tagName_lc = tagName.toLowerCase();
  const stmt = getDb().prepare(`
    INSERT INTO list_tags (list_id, tag_name, first_seen, last_seen, from_sidebar, from_directory)
    VALUES (@listId, @tagName, @now, @now, 0, 1)
    ON CONFLICT(list_id, tag_name) DO UPDATE SET
      first_seen = MIN(list_tags.first_seen, excluded.first_seen),
      last_seen = MAX(list_tags.last_seen, excluded.last_seen),
      from_directory = 1
  `);
  for (const listId of listIds) {
    stmt.run({ listId, tagName: tagName_lc, now });
  }
}

// One history row per directory tag: first/last walk, walk count, and how many
// lists the directory yielded. numLists is NULL only when membership is
// genuinely unknown (a pre-unification walk). Lowercased on write because
// Goodreads treats /show_tag/Dutch and /show_tag/dutch as the same tag.
export function recordListTagWalkHistory(tagName: string, numLists: number | null, now = new Date().toISOString()): void {
  getDb().prepare(`
    INSERT INTO list_tag_walk_history (tag_name, first_walked, last_walked, num_walks, num_lists)
    VALUES (@tagName, @now, @now, 1, @numLists)
    ON CONFLICT(tag_name) DO UPDATE SET
      first_walked = MIN(list_tag_walk_history.first_walked, excluded.first_walked),
      last_walked = MAX(list_tag_walk_history.last_walked, excluded.last_walked),
      num_walks = list_tag_walk_history.num_walks + 1,
      num_lists = excluded.num_lists
  `).run({ tagName: tagName.toLowerCase(), now, numLists });
}

export interface ListTagWalkHistoryRow {
  tagName: string;
  firstWalked: string;
  lastWalked: string;
  walks: number;
  lists: number | null;
}

export function loadListTagWalkHistory(): ListTagWalkHistoryRow[] {
  const rows = getDb().prepare(
    'SELECT * FROM list_tag_walk_history ORDER BY tag_name',
  ).all() as any[];
  return rows.map(r => ({
    tagName: r.tag_name,
    firstWalked: r.first_walked,
    lastWalked: r.last_walked,
    walks: Number(r.num_walks),
    lists: r.num_lists == null ? null : Number(r.num_lists),
  }));
}

// Just the tag names, for filtering a report. Sorted+deduped by SQL, then
// lowercased in JS so rows seeded before normalization still match — DISTINCT
// and ORDER BY are case-sensitive in SQLite, so 'Dutch' and 'dutch' would both
// survive and defeat the filter otherwise.
export function loadWalkedTagNames(): string[] {
  const rows = getDb().prepare('SELECT DISTINCT tag_name FROM list_tag_walk_history ORDER BY tag_name').all() as any[];
  return [...new Set(rows.map(r => (r.tag_name as string).toLowerCase()))].sort();
}

export function countListTagWalks(): { tags: number; withMembership: number } {
  const row = getDb().prepare(`
    SELECT COUNT(*) AS tags,
           COUNT(num_lists) AS withMembership
    FROM list_tag_walk_history
  `).get() as any;
  return { tags: row.tags, withMembership: row.withMembership };
}

// Per-walk-tag rollup for reports: how many lists the directory yielded, how
// many walks ran, and when the last walk finished. `lists` is 0 for a tag
// walked before membership was recorded (num_lists NULL) and 0 for a
// never-walked tag — callers distinguish those by key presence.
export function loadWalkTagStats(): Map<string, { lists: number; walkedAt: string; walks: number }> {
  const rows = getDb().prepare(`
    SELECT tag_name, last_walked, num_lists, num_walks
    FROM list_tag_walk_history
  `).all() as any[];
  return new Map(rows.map((r) => [String(r.tag_name).toLowerCase(), {
    lists: r.num_lists == null ? 0 : Number(r.num_lists),
    walkedAt: r.last_walked ? String(r.last_walked) : '',
    walks: Number(r.num_walks) || 1,
  }]));
}

// ── Tag tail monitor tracking ──────────────────────────────────────
// The tag-recent-monitor (see PLAN-tag-recent-monitor.md) tail-scrapes the
// tags a greedy set-cover needs to reach 100% tag_books coverage, to discover
// NEW books/authors. One row per tag records when its tail was last read and
// what the scrape found; tag_tail_monitor_state holds the in-flight pass so a
// restarted run resumes from where it stopped instead of re-reading every tag.

export interface TagTailScrapeRow {
  tagName: string;
  lastScraped: string;
  lastPageSeen: number | null;
  booksAdded: number;
  authorsAdded: number;
}

export function upsertTagTailScrape(tag: string, info: { lastPageSeen?: number | null; booksAdded?: number; authorsAdded?: number }): void {
  const db = getDb();
  const now = new Date().toISOString();
  db.prepare(`
    INSERT INTO tag_tail_scrapes (tag_name, last_scraped, last_page_seen, books_added, authors_added)
    VALUES (@tagName, @now, @lastPageSeen, @booksAdded, @authorsAdded)
    ON CONFLICT(tag_name) DO UPDATE SET
      last_scraped = excluded.last_scraped,
      last_page_seen = excluded.last_page_seen,
      books_added = excluded.books_added,
      authors_added = excluded.authors_added
  `).run({ tagName: tag, now, lastPageSeen: info.lastPageSeen ?? null, booksAdded: info.booksAdded ?? 0, authorsAdded: info.authorsAdded ?? 0 });
}

export function loadTagTailScrape(tag: string): TagTailScrapeRow | undefined {
  const row = getDb().prepare('SELECT * FROM tag_tail_scrapes WHERE tag_name = ?').get(tag) as any;
  return row ? {
    tagName: row.tag_name,
    lastScraped: row.last_scraped,
    lastPageSeen: row.last_page_seen ?? null,
    booksAdded: row.books_added ?? 0,
    authorsAdded: row.authors_added ?? 0,
  } : undefined;
}

// Tags whose tail was read after `since` (ISO) — used to skip a tag when
// resuming an in-flight pass that already covered it.
export function loadRecentTagTailScrapes(since: string): Set<string> {
  const rows = getDb().prepare('SELECT tag_name FROM tag_tail_scrapes WHERE last_scraped >= ?').all(since) as any[];
  return new Set(rows.map(r => String(r.tag_name)));
}

export interface TagTailState {
  runStartedAt: string;
  runCompleted: boolean;
}

export function loadTagTailState(): TagTailState | undefined {
  const row = getDb().prepare("SELECT * FROM tag_tail_monitor_state WHERE id = '1'").get() as any;
  return row ? { runStartedAt: row.run_started_at, runCompleted: !!row.run_completed } : undefined;
}

export function saveTagTailState(state: TagTailState): void {
  getDb().prepare(`
    INSERT INTO tag_tail_monitor_state (id, run_started_at, run_completed)
    VALUES ('1', @runStartedAt, @runCompleted)
    ON CONFLICT(id) DO UPDATE SET
      run_started_at = excluded.run_started_at,
      run_completed = excluded.run_completed
  `).run({ runStartedAt: state.runStartedAt, runCompleted: state.runCompleted ? 1 : 0 });
}

export interface SyncBooksOutcome {
  inserted: number;
  updated: number;
}

export async function syncBooksToCache(books: any[], bookCache: BookCache): Promise<SyncBooksOutcome> {
  const db = getDb();
  const outcome: SyncBooksOutcome = { inserted: 0, updated: 0 };

  const upsertStmt = db.prepare(BOOK_UPSERT_SQL);

  const parseRatings = (r: string | undefined) => parseInt((r || '0').replace(/,/g, ''), 10);

  for (const book of books) {
    // Compare against the current DB row (not just the caller's snapshot)
    // so concurrent writers can't be regressed by stale values.
    const snap = bookCache[book.id];
    const existing = getBook(book.id) ?? snap;
    const isNew = !existing;

    const existingRatingsNum = parseRatings(existing?.ratings);
    const newRatingsNum = parseRatings(book.ratings);

    const hasBetterTitle = existing?.title === 'Unknown' && book.title !== 'Unknown';
    const hasBetterAuthor = existing?.author === 'Unknown' && book.author !== 'Unknown';
    const hasBetterAuthorId = !existing?.authorId && book.authorId;
    const hasBetterDate = (existing?.published === 'Unknown' || !existing?.published) && (book.published && book.published !== 'Unknown');
    const hasBetterPages = !existing?.pages && book.pages;
    const hasBetterRatings = newRatingsNum > existingRatingsNum;
    const hasBetterAvgRating = book.avgRating && book.avgRating !== existing?.avgRating;
    const newSeriesPos = book.title !== 'Unknown' ? parseSeriesPos(book.title) : undefined;
    const hasBetterSeriesPos = existing?.seriesPos === undefined && newSeriesPos !== undefined;
    const hasChangedSeriesPos = existing?.seriesPos !== undefined && newSeriesPos !== undefined && newSeriesPos !== existing.seriesPos;

    if (isNew || hasBetterTitle || hasBetterAuthor || hasBetterAuthorId || hasBetterDate || hasBetterPages || hasBetterRatings || hasBetterAvgRating || hasBetterSeriesPos || hasChangedSeriesPos) {
      const merged: CachedBook = {
        id: book.id,
        title: book.title !== 'Unknown' ? book.title : (existing?.title || 'Unknown'),
        author: book.author !== 'Unknown' ? book.author : (existing?.author || 'Unknown'),
        authorId: book.authorId || existing?.authorId,
        ratings: hasBetterRatings ? book.ratings : (existing?.ratings || '0'),
        avgRating: book.avgRating || existing?.avgRating,
        published: (book.published && book.published !== 'Unknown') ? book.published : (existing?.published || 'Unknown'),
        pages: book.pages || existing?.pages,
        seriesPos: newSeriesPos !== undefined ? newSeriesPos : existing?.seriesPos,
        lastUpdated: new Date().toISOString(),
        tags: existing?.tags || (book.tagCount !== undefined ? {} : undefined),
        genres: existing?.genres,
        requiresAuth: existing?.requiresAuth,
        isBad: existing?.isBad,
        failCount: existing?.failCount,
      };

      if (book.tagCount !== undefined && !merged.tags) merged.tags = {};

      bookCache[book.id] = merged;

      upsertStmt.run(bindBook(merged));

      if (isNew) outcome.inserted++;
      else outcome.updated++;
    }
  }
  return outcome;
}

// ── Authors ────────────────────────────────────────────────────────

function rowToAuthor(row: any): AuthorCacheEntry & { name: string } {
  return {
    name: row.name,
    id: row.id,
    slug: row.slug,
    lastSeen: row.last_seen,
    firstSeen: row.first_seen ?? undefined,
    averageRating: row.average_rating != null ? String(row.average_rating) : undefined,
    numRatings: row.num_ratings ? String(row.num_ratings) : undefined,
    numReviews: row.num_reviews ? String(row.num_reviews) : undefined,
    numShelves: row.num_shelves ? String(row.num_shelves) : undefined,
    catalogPages: row.catalog_pages ?? undefined,
    failCount: row.fail_count ?? undefined,
    lastError: row.last_error ?? undefined,
    ratingsRate: row.ratings_rate ?? undefined,
    source: row.source ?? undefined,
  } as any;
}

// Authors are keyed by Goodreads id. The in-memory cache is id-keyed so that
// same-id name/slug variants (which the old name-PK table collapsed) are
// preserved. `name` travels on the entry for display.
export function loadAuthorCache(): AuthorCache {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM authors').all();
  const cache: AuthorCache = {};
  for (const row of rows) {
    const author = rowToAuthor(row);
    cache[author.id] = author;
  }
  return cache;
}

export function getAuthorById(id: string): AuthorCacheEntry | undefined {
  const db = getDb();
  const row = cachedPrepare(db, 'SELECT * FROM authors WHERE id = ?').get(id) as any;
  return row ? rowToAuthor(row) : undefined;
}

// Transitional name lookup for call sites that only carry a display name.
// Names are no longer unique; returns the most-recently-seen match. New code
// should resolve the author id and use getAuthorById.
export function getAuthor(name: string): AuthorCacheEntry | undefined {
  const row = getDb()
    .prepare('SELECT * FROM authors WHERE name = ? ORDER BY last_seen DESC LIMIT 1')
    .get(name) as any;
  return row ? rowToAuthor(row) : undefined;
}

export function findAuthorBySlug(slug: string): { key: string; entry: AuthorCacheEntry } | undefined {
  const row = getDb()
    .prepare('SELECT * FROM authors WHERE slug = ? ORDER BY last_seen DESC LIMIT 1')
    .get(slug) as any;
  return row ? { key: row.name as string, entry: rowToAuthor(row) } : undefined;
}

// True when an author with this id already has a cache row. The author-one
// --file batch uses it to skip ids it has already ingested on a prior run.
export function authorExistsById(id: string): boolean {
  return !!getDb().prepare('SELECT 1 FROM authors WHERE id = ? LIMIT 1').get(id);
}

function bindAuthor(id: string, e: AuthorCacheEntry) {
  return {
    id,
    name: e.name ?? null,
    slug: e.slug,
    lastSeen: e.lastSeen,
    firstSeen: e.firstSeen ?? null,
    averageRating: e.averageRating ? parseFloat(e.averageRating) : null,
    numRatings: parseNum(e.numRatings),
    numReviews: parseNum(e.numReviews),
    numShelves: parseNum(e.numShelves),
    catalogPages: e.catalogPages ?? null,
    failCount: e.failCount ?? null,
    ratingsRate: e.ratingsRate ?? null,
    source: e.source ?? null,
  };
}

const AUTHOR_UPSERT_SQL = `
  INSERT INTO authors (id, name, slug, last_seen, first_seen, average_rating, num_ratings, num_reviews, num_shelves, catalog_pages, ratings_rate, source)
  VALUES (@id, @name, @slug, @lastSeen, COALESCE(@firstSeen, @lastSeen), @averageRating, @numRatings, @numReviews, @numShelves, @catalogPages, @ratingsRate, @source)
  ON CONFLICT(id) DO UPDATE SET
    name=COALESCE(excluded.name, name), slug=excluded.slug, last_seen=excluded.last_seen,
    first_seen=COALESCE(authors.first_seen, excluded.first_seen),
    average_rating=CASE
      WHEN excluded.average_rating IS NOT NULL AND excluded.average_rating > 0
      THEN excluded.average_rating
      ELSE authors.average_rating
    END,
    num_ratings=CASE WHEN excluded.num_ratings > authors.num_ratings THEN excluded.num_ratings ELSE authors.num_ratings END,
    num_reviews=CASE WHEN excluded.num_reviews > authors.num_reviews THEN excluded.num_reviews ELSE authors.num_reviews END,
    num_shelves=CASE WHEN excluded.num_shelves > authors.num_shelves THEN excluded.num_shelves ELSE authors.num_shelves END,
    catalog_pages=CASE
      WHEN excluded.catalog_pages IS NOT NULL AND (authors.catalog_pages IS NULL OR excluded.catalog_pages > authors.catalog_pages)
      THEN excluded.catalog_pages
      ELSE authors.catalog_pages
    END,
    ratings_rate=COALESCE(excluded.ratings_rate, authors.ratings_rate),
    source=CASE
      WHEN authors.source IS NULL OR authors.source = '' OR authors.source = 'unknown'
      THEN COALESCE(excluded.source, authors.source)
      ELSE authors.source
    END
`;

export function upsertAuthorById(id: string, entry: AuthorCacheEntry): void {
  getDb().prepare(AUTHOR_UPSERT_SQL).run(bindAuthor(id, entry));
}

// Transitional name-keyed wrapper: resolves the id from the entry (or the
// existing row) and writes id-first. Prefer upsertAuthorById.
export function upsertAuthor(name: string, entry: AuthorCacheEntry): void {
  const id = entry.id || getAuthor(name)?.id;
  if (!id) return;
  if (!entry.name) entry.name = name;
  upsertAuthorById(id, entry);
}

// ── Author slug history ledger ─────────────────────────────────
// Records every slug an author id has been seen under. Identity is always the
// id; slugs are display/lookup aliases and may change over time. Single-statement
// autocommit upsert: first_seen is set on insert, last_seen advances on every
// sighting. History only — never used to resolve identity.

export interface AuthorSlugRow {
  authorId: string;
  slug: string;
  name?: string;
  firstSeen: string;
  lastSeen: string;
}

export function upsertAuthorSlug(
  authorId: string,
  slug: string,
  name?: string,
  ts = new Date().toISOString(),
): void {
  if (!authorId || !slug) return;
  getDb()
    .prepare(`
      INSERT INTO author_slugs (author_id, slug, name, first_seen, last_seen)
      VALUES (@id, @slug, @name, @ts, @ts)
      ON CONFLICT(author_id, slug) DO UPDATE SET
        last_seen=excluded.last_seen,
        name=COALESCE(excluded.name, name)
    `)
    .run({ id: authorId, slug, name: name ?? null, ts });
}

export function loadAuthorSlugs(): AuthorSlugRow[] {
  const rows = getDb().prepare('SELECT * FROM author_slugs').all() as any[];
  return rows.map((r) => ({
    authorId: r.author_id,
    slug: r.slug,
    name: r.name ?? undefined,
    firstSeen: r.first_seen,
    lastSeen: r.last_seen,
  }));
}

// ── Author scrape-failure tracking ─────────────────────────────
// Persists author ids that failed to scrape (e.g. orphan ids that 404), so a
// later run can skip re-trying the same bad ids instead of hammering them.

// THE failure threshold. There is exactly one strike ledger (`author_scrape_failures`,
// keyed by author id) and one limit, read by every sweep and by the single-book
// author-page lookup. It used to be two ledgers with two limits (5 on
// `authors.fail_count`, 3 here), so one scrape failure could burn a strike in both
// and an author retired at 3 by one path still looked live to the other.
//
// 5 rather than 3: softer. A Goodreads blip on a 404 id costs nothing if retried a
// few times over weeks, and the softer number avoids permanently discarding an
// author on one transient failure.
export const AUTHOR_FAIL_LIMIT = 5;

export interface AuthorScrapeFailure {
  authorId: string;
  failCount: number;
  lastError?: string;
  firstSeen: string;
  lastSeen: string;
}

// A 404/410 author page is a durable, verified answer from Goodreads ("no such
// author"), not a transient blip, so it is worth more than one strike. The long
// tail is mostly dead ids, and one strike per attempt burns five Goodreads
// round trips to retire each one; weighting by reason retires them in two.
// Only a genuine 404/410 qualifies — a 403 is just as likely to be throttling
// (and is classified as a strike only because that is the pre-existing policy),
// so it stays worth exactly one.
const HARD_GONE_STRIKES = 3;

export function strikeWeight(reason: string | undefined): number {
  return /^(HTTP )?4(?:04|10)\b/.test(reason ?? '') ? HARD_GONE_STRIKES : 1;
}

// Saturating, weighted strike recorder.
//
// The cap is the important half: `fail_count` used to grow without bound while
// AUTHOR_FAIL_LIMIT stayed at 5, so any author selected from a stale run-start
// snapshot (or bumped by a concurrent writer) printed the nonsense "Consecutive
// failure 6/5". An author at the limit is skipped, so a strike beyond the limit
// is never information — it is a bug in the selector. MIN() makes 6/5
// structurally impossible and keeps the ledger bounded.
export function recordAuthorScrapeFailure(authorId: string, reason: string, weight?: number): void {
  const db = getDb();
  const now = new Date().toISOString();
  // One upsert, no read-then-write: fail_count increments atomically, so two
  const row = db.prepare('SELECT fail_count FROM author_scrape_failures WHERE author_id = ?').get(authorId) as any;
  const strikes = weight ?? strikeWeight(reason);
  const failCount = Math.min((row?.fail_count ?? 0) + strikes, AUTHOR_FAIL_LIMIT);
  db.prepare(`
    INSERT INTO author_scrape_failures (author_id, fail_count, last_error, first_seen, last_seen)
    VALUES (@id, @failCount, @error, @now, @now)
    ON CONFLICT(author_id) DO UPDATE SET
      fail_count = excluded.fail_count,
      last_error = excluded.last_error,
      last_seen = excluded.last_seen
  `).run({ id: authorId, failCount, error: reason.slice(0, 200), now });
}

// Has this author already retired? Reads the LIVE ledger for every candidate.
//
// The obvious optimisation is to snapshot `author_scrape_failures` once per run
// (`loadStrikeMap`) and filter against that, but the snapshot is only as fresh as
// the moment it was taken and the ledger is written by every other sweep, by
// `author-ledger-migrate`, and by any manual correction. A stale snapshot
// therefore selects an author that is already retired, and the crawl spends a
// real Goodreads request re-confirming a 404 it already knows five times over —
// which is exactly how a 5-strike author got scraped and printed "6/5".
//
// Re-reading is affordable because it is one indexed primary-key probe per
// candidate: measured at 1.4µs each over the full 236,274-author untouched
// queue (339ms total), against ~1.8s of polite inter-author delay per candidate.
// There is no reason to trade correctness for a fraction of a percent.
export function isRetiredAuthor(authorId: string): boolean {
  return (loadAuthorScrapeFailure(authorId)?.failCount ?? 0) >= AUTHOR_FAIL_LIMIT;
}

export function clearAuthorScrapeFailure(authorId: string): void {
  getDb().prepare('DELETE FROM author_scrape_failures WHERE author_id = ?').run(authorId);
}

export function loadAuthorScrapeFailure(authorId: string): AuthorScrapeFailure | undefined {
  const row = getDb().prepare('SELECT * FROM author_scrape_failures WHERE author_id = ?').get(authorId) as any;
  if (!row) return undefined;
  return {
    authorId: row.author_id,
    failCount: row.fail_count,
    lastError: row.last_error ?? undefined,
    firstSeen: row.first_seen,
    lastSeen: row.last_seen,
  };
}

export function loadScrapeFailures(): AuthorScrapeFailure[] {
  const rows = getDb().prepare('SELECT * FROM author_scrape_failures').all() as any[];
  return rows.map(row => ({
    authorId: row.author_id,
    failCount: row.fail_count,
    lastError: row.last_error ?? undefined,
    firstSeen: row.first_seen,
    lastSeen: row.last_seen,
  }));
}

// ── Genre catalog tracking ──────────────────────────────────────
// Genres are scraped from /genres/list (name = the hyphenated slug, e.g.
// "science-fiction"; member_count = the "# books" Goodreads reports). Re-runs
// refresh last_updated + member_count and keep first_seen fixed, so a genre
// that stops appearing or stops being populated is visible as a stale row.

export interface GenreRow {
  name: string;
  memberCount: number;
  firstSeen: string;
  lastUpdated: string;
}

// Returns the change summary for the run: how many were new vs refreshed.
export function upsertGenres(genres: Array<{ name: string; memberCount: number }>): { inserted: number; updated: number } {
  const db = getDb();
  const now = new Date().toISOString();
  let inserted = 0;
  let updated = 0;
  const stmt = db.prepare(`
    INSERT INTO genres (name, member_count, first_seen, last_updated)
    VALUES (@name, @count, @now, @now)
    ON CONFLICT(name) DO UPDATE SET
      member_count = excluded.member_count,
      last_updated = excluded.last_updated
  `);
  for (const g of genres) {
    const exists = (db.prepare('SELECT 1 AS x FROM genres WHERE name = ?').get(g.name) as any) !== undefined;
    stmt.run({ name: g.name, count: g.memberCount, now });
    if (exists) updated++; else inserted++;
  }
  return { inserted, updated };
}

export function loadGenres(): GenreRow[] {
  const rows = getDb().prepare('SELECT * FROM genres ORDER BY name').all() as any[];
  return rows.map(row => ({
    name: row.name,
    memberCount: row.member_count ?? 0,
    firstSeen: row.first_seen,
    lastUpdated: row.last_updated,
  }));
}

export function countGenres(): number {
  return (getDb().prepare('SELECT COUNT(*) AS c FROM genres').get() as any).c as number;
}

export interface GenreTagXrefRow {
  genreName: string;
  tagName: string;
  kind: string;
}

// Seed/replace the xref mappings for a single canonical genre. `rows` is the
// full desired tag set (tag_name -> kind) for that genre; any existing xref
// rows for the genre not listed here are removed, so re-running is idempotent.
export function replaceGenreTagXref(genre: string, tags: Array<{ tagName: string; kind: string }>): { added: number; removed: number } {
  const db = getDb();
  let added = 0;
  let removed = 0;
  const tx = db.transaction(() => {
    const existingRows = (db.prepare('SELECT tag_name, kind FROM genre_tag_xref WHERE genre_name = ?').all(genre) as any[]);
    const want = new Set(tags.map(t => t.tagName));
    // Curated edits never delete machine-added 'similarity' rows (e.g. a
    // re-run of --seed-xref after tag-pairings --loadXref must not nuke them).
    for (const e of existingRows) {
      if (!want.has(e.tag_name) && e.kind !== 'similarity') {
        db.prepare('DELETE FROM genre_tag_xref WHERE genre_name = ? AND tag_name = ?').run(genre, e.tag_name);
        removed++;
      }
    }
    const upsert = db.prepare(`
      INSERT INTO genre_tag_xref (genre_name, tag_name, kind)
      VALUES (@g, @t, @k)
      ON CONFLICT(genre_name, tag_name) DO UPDATE SET kind = excluded.kind
    `);
    for (const t of tags) {
      const existed = (db.prepare('SELECT 1 AS x FROM genre_tag_xref WHERE genre_name = ? AND tag_name = ?').get(genre, t.tagName) as any) !== undefined;
      upsert.run({ g: genre, t: t.tagName, k: t.kind });
      if (!existed) added++;
    }
  });
  tx();
  return { added, removed };
}

// Add a single tag→genre mapping without disturbing the genre's other rows
// (unlike replaceGenreTagXref). Kind precedence: curated kinds ('exact',
// 'cognate') always win over a machine-inferred 'similarity', so an automated
// load can never downgrade an edited mapping. Returns what happened.
export function upsertGenreTagXref(tagName: string, genreName: string, kind: string): 'added' | 'kept' | 'updated' {
  const db = getDb();
  const existing = db.prepare('SELECT kind FROM genre_tag_xref WHERE genre_name = ? AND tag_name = ?').get(genreName, tagName) as any;
  if (existing) {
    if (existing.kind === kind) return 'kept';
    if (existing.kind !== 'similarity' && kind === 'similarity') return 'kept';
    db.prepare('UPDATE genre_tag_xref SET kind = ? WHERE genre_name = ? AND tag_name = ?').run(kind, genreName, tagName);
    return 'updated';
  }
  db.prepare('INSERT INTO genre_tag_xref (genre_name, tag_name, kind) VALUES (?, ?, ?)').run(genreName, tagName, kind);
  return 'added';
}

export function loadGenreTagXref(): GenreTagXrefRow[] {
  const rows = getDb().prepare('SELECT * FROM genre_tag_xref').all() as any[];
  return rows.map(row => ({ genreName: row.genre_name, tagName: row.tag_name, kind: row.kind }));
}

export function loadXrefTagMap(): Map<string, string> {
  // tag_name -> canonical genre_name
  const map = new Map<string, string>();
  for (const r of loadGenreTagXref()) map.set(r.tagName, r.genreName);
  return map;
}

const SYNC_AUTHOR_UPSERT_SQL = `
  INSERT INTO authors (id, name, slug, last_seen, first_seen, average_rating, num_ratings, num_reviews, num_shelves, source)
  VALUES (@id, @name, @slug, @lastSeen, @lastSeen, NULL, 0, 0, 0, @source)
  ON CONFLICT(id) DO UPDATE SET
    name=COALESCE(authors.name, excluded.name), slug=excluded.slug, last_seen=excluded.last_seen,
    first_seen=COALESCE(authors.first_seen, excluded.first_seen),
    source=CASE
      WHEN authors.source IS NULL OR authors.source = '' OR authors.source = 'unknown'
      THEN COALESCE(excluded.source, authors.source)
      ELSE authors.source
    END
`;
const SYNC_AUTHOR_SLUG_UPSERT_SQL = `
  INSERT INTO author_slugs (author_id, slug, name, first_seen, last_seen)
  VALUES (@id, @slug, @name, @ts, @ts)
  ON CONFLICT(author_id, slug) DO UPDATE SET
    last_seen=excluded.last_seen,
    name=COALESCE(excluded.name, name)
`;

// Mint/refresh authors seen on a scraped page. `source` records WHERE an author
// id was first discovered (e.g. list_walk, tag_shelf, monitor); it is set on
// insert and only fills a blank/unknown existing source — never overwrites real
// provenance.
export function syncAuthorsToCache(books: any[], authorCache: AuthorCache, source?: string): number {
  const db = getDb();
  let added = 0;

  const upsert = cachedPrepare(db, SYNC_AUTHOR_UPSERT_SQL);
  const upsertSlug = cachedPrepare(db, SYNC_AUTHOR_SLUG_UPSERT_SQL);

  for (const book of books) {
    if (book.author && book.author !== 'Unknown Author' && book.authorSlug) {
      // Author identity is the id. Mint on first sight, preserving any
      // already-scraped canonical name; never create a name-variant row.
      const authorId = String(book.authorId || book.authorSlug.split('.')[0]);
      // The cache is a run-scoped memo, never a snapshot of the table: on a miss
      // fall back to ONE indexed primary-key lookup. Callers can therefore pass
      // `{}` instead of loadAuthorCache(), which materializes ~960k rows
      // (~1.3s + 390MB) per invocation.
      let existing: AuthorCacheEntry | undefined = authorCache[authorId];
      if (!existing) {
        existing = getAuthorById(authorId);
        if (existing) authorCache[authorId] = existing;
      }
      if (!existing) {
        const entry: AuthorCacheEntry = {
          id: authorId,
          name: book.author,
          slug: book.authorSlug,
          lastSeen: new Date().toISOString(),
          source,
        };
        authorCache[authorId] = entry;
        upsert.run({ id: entry.id, name: entry.name, slug: entry.slug, lastSeen: entry.lastSeen, source: source ?? 'unknown' });
        upsertSlug.run({ id: entry.id, slug: entry.slug, name: entry.name, ts: entry.lastSeen });
        added++;
      } else {
        const slugChanged = existing.slug !== book.authorSlug;
        // Backfill provenance for authors minted before source tracking, but
        // never overwrite a source already recorded by an earlier discovery.
        const fillsSource = !!source && (!existing.source || existing.source === 'unknown');
        if (!slugChanged && !fillsSource) continue;
        if (slugChanged) existing.slug = book.authorSlug;
        existing.lastSeen = new Date().toISOString();
        if (fillsSource) existing.source = source;
        authorCache[authorId] = existing;
        upsert.run({
          id: existing.id,
          name: existing.name ?? book.author,
          slug: existing.slug,
          lastSeen: existing.lastSeen,
          source: existing.source ?? null,
        });
        upsertSlug.run({ id: existing.id, slug: existing.slug, name: existing.name, ts: existing.lastSeen });
      }
    }
  }
  return added;
}

// ── State ──────────────────────────────────────────────────────────

export function loadState(): State {
  const db = getDb();

  const userRow = db.prepare("SELECT value FROM config WHERE key = 'userId'").get() as any;
  const userId = userRow?.value || '';

  const listRows = db.prepare('SELECT * FROM lists').all() as any[];
  const lists: { [listId: string]: ListState } = {};
  for (const row of listRows) {
    lists[row.list_id] = {
      title: row.title,
      lastCount: row.last_count,
      seenBookIds: row.seen_book_ids ? JSON.parse(row.seen_book_ids) : [],
      ingested: row.ingested === 1,
      discoveryPage: row.discovery_page ?? undefined,
      url: row.url ?? undefined,
    };
  }

  return { userId, lists };
}

export function saveState(state: State): void {
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare(`
      INSERT INTO config (key, value) VALUES ('userId', @value)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value
    `).run({ value: state.userId });

    db.prepare('DELETE FROM lists').run();
    const insert = db.prepare(`
      INSERT INTO lists (list_id, title, last_count, seen_book_ids, ingested, discovery_page, url)
      VALUES (@listId, @title, @lastCount, @seenBookIds, @ingested, @discoveryPage, @url)
    `);
    for (const [listId, list] of Object.entries(state.lists)) {
      insert.run({
        listId,
        title: list.title,
        lastCount: list.lastCount,
        seenBookIds: JSON.stringify(list.seenBookIds),
        ingested: list.ingested ? 1 : 0,
        discoveryPage: list.discoveryPage ?? null,
        url: list.url ?? null,
      });
    }
  });
  tx();
}

// ── Config ─────────────────────────────────────────────────────────

export function loadConfig(): Config {
  const db = getDb();
  const row = cachedPrepare(db, "SELECT value FROM config WHERE key = 'cookie'").get() as any;
  return row ? { cookie: row.value } : {};
}
