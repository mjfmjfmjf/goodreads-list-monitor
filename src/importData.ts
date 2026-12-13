import { createGunzip } from 'node:zlib';
import { createReadStream, openSync, readSync, closeSync } from 'node:fs';
import { Readable } from 'node:stream';
import chalk from 'chalk';
import { recomputeWorkReps } from './db.ts';
import { ratingsStatsColumns } from './ratingsStats.ts';

// Importer for the sanitized CSV+gzip exports produced by exportData.
// Policy (per existing merge conventions in storage.ts):
//   - For an existing book/author (matched by id / name), fill-blank-only per
//     field: only adopt the imported value when the DB value is currently
//     blank/bad ('' / 'Unknown' / 0 / null). Never overwrite a good value.
//   - Genres: UNION — merge distinct imported genres into the existing set
//     (adopt all imported genres when the DB has none).
//   - list_books: membership ledger — earliest first_seen, latest last_seen,
//     metrics only from a strictly newer sighting, first gone_at kept until a
//     newer reappearance clears it.
//   - list_sitemap_lists: monotonic ledger — earliest first_sitemap_date,
//     latest last_sitemap_date, newest lastmod, compared as timestamps while
//     keeping the raw exported strings. Never re-stamps first_seen-style values.
// No network; reads the gz files and writes to the local DB in a transaction.

const BLANK_SENTINELS = new Set(['unknown', 'null', 'unknown author', 'n/a']);
const isBlank = (s?: string | null) => !s || !s.trim() || BLANK_SENTINELS.has(s.trim().toLowerCase());

function toInt(v: unknown): number | null {
  if (v == null || String(v).trim() === '') return null;
  const n = parseInt(String(v).replace(/,/g, ''), 10);
  return Number.isFinite(n) ? n : null;
}
function toFloat(v: unknown): number | null {
  if (v == null || String(v).trim() === '') return null;
  const n = parseFloat(String(v));
  return Number.isFinite(n) ? n : null;
}

// Parse a possibly-JSON-encoded column (genres array / tags object). Returns the
// parsed value, or undefined when the field is empty/blank.
function parseJsonField(v: unknown): string[] | Record<string, unknown> | undefined {
  if (v == null || isBlank(String(v))) return undefined;
  const s = String(v).trim();
  if (s.startsWith('[') || s.startsWith('{')) {
    try { return JSON.parse(s); } catch { return undefined; }
  }
  return undefined;
}

// ── Pure, testable CSV decoding ─────────────────────────────────────
export interface ImportRow {
  headers: string[];
  values: (string | null)[];
}

// True when the file begins with the gzip magic bytes (1f 8b).
function isGzip(file: string): boolean {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(2);
    readSync(fd, buf, 0, 2, 0);
    return buf[0] === 0x1f && buf[1] === 0x8b;
  } finally {
    closeSync(fd);
  }
}

// Open a CSV source (plain .csv or .csv.gz), automatically decompressing when
// the content is gzipped so callers don't need to care about the wrapping.
export function openCsvStream(file: string): Readable {
  const raw = createReadStream(file);
  return isGzip(file) ? raw.pipe(createGunzip()) : raw;
}

type CsvField = string | null;
type CsvRecord = CsvField[];

// True RFC 4180 record parser, quote-aware across embedded newlines. Export
// writes quoted fields that contain newlines (e.g. book_page.description), so a
// line-oriented reader corrupts those rows; this consumes raw character chunks
// and only emits a record at an *unquoted* newline. Feed chunks with write();
// call end() to flush a trailing record when the source lacks a final newline.
// Empty fields are returned as null (matching splitCsvLine).
export class CsvRecordParser {
  private fields: CsvField[] = [];
  private cur = '';
  private inQuote = false;
  private started = false;
  private skipLf = false;
  private out: CsvRecord[] = [];

  write(chunk: string): CsvRecord[] {
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i];
      if (this.inQuote) {
        if (ch === '"') {
          if (chunk[i + 1] === '"') { this.cur += '"'; i++; }
          else this.inQuote = false;
        } else {
          this.cur += ch;
        }
        continue;
      }
      if (this.skipLf) {
        this.skipLf = false;
        if (ch === '\n') continue;
      }
      if (ch === '"') { this.inQuote = true; this.started = true; }
      else if (ch === ',') { this.fields.push(this.blank(this.cur)); this.cur = ''; this.started = true; }
      else if (ch === '\n') { this.endRecord(); }
      else if (ch === '\r') { this.endRecord(); this.skipLf = true; }
      else { this.cur += ch; this.started = true; }
    }
    const out = this.out;
    this.out = [];
    return out;
  }

  end(): CsvRecord[] {
    // Flush a record that wasn't newline-terminated (also covers an unbalanced
    // quoted field at EOF) so no data is silently dropped.
    if (this.started || this.cur.length || this.fields.length) this.endRecord();
    const out = this.out;
    this.out = [];
    return out;
  }

  private blank(s: string): CsvField { return s.length ? s : null; }

  private endRecord(): void {
    this.fields.push(this.blank(this.cur));
    this.cur = '';
    this.out.push(this.fields);
    this.fields = [];
    this.started = false;
  }
}

// Convenience for tests / small inputs: parse a whole CSV string into records.
export function parseCsvRecords(text: string): CsvRecord[] {
  const p = new CsvRecordParser();
  return [...p.write(text), ...p.end()];
}

// Streaming CSV reader (plain or gzipped) that is RFC 4180-correct: quoted
// fields may contain commas, doubled quotes, and embedded newlines. Invokes
// onRow for each record after the header; returns the data-row count.
export async function readCsvGz(file: string, onRow: (headers: string[], fields: CsvField[]) => void): Promise<number> {
  const stream = openCsvStream(file);
  stream.setEncoding('utf8');
  const parser = new CsvRecordParser();
  let headers: string[] | null = null;
  let rowCount = 0;
  const handle = (records: CsvRecord[]) => {
    for (const fields of records) {
      if (!headers) { headers = fields.map(f => f ?? ''); continue; }
      onRow(headers, fields);
      rowCount++;
    }
  };
  for await (const chunk of stream) handle(parser.write(chunk as string));
  handle(parser.end());
  return rowCount;
}

// RFC4180 field splitter (handles quoted fields, embedded commas, doubled quotes).
export function splitCsvLine(line: string): (string | null)[] {
  const out: (string | null)[] = [];
  let cur = '';
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuote) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; }
        else inQuote = false;
      } else cur += ch;
    } else if (ch === '"') {
      inQuote = true;
    } else if (ch === ',') {
      out.push(cur.length ? cur : '');
      cur = '';
    } else cur += ch;
  }
  out.push(cur.length ? cur : '');
  return out.map(s => (s === '' ? null : s));
}

// Merge two tag maps key-wise. Tags are currently a flat {tagName: number} map
// but are planned to become a multi-field structure going forward, so we merge
// defensively: union the keys, keeping the existing value per key unless the
// incoming provides a strictly better value. Non-object shapes are adopted
// wholesale only when the existing tag map is empty.
export function mergeTags(existing: Record<string, unknown> | undefined, inc: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  const e = existing && typeof existing === 'object' && !Array.isArray(existing) ? existing : undefined;
  const inc2 = inc && typeof inc === 'object' && !Array.isArray(inc) ? inc : undefined;
  if (!inc2) return e;
  if (!e) return inc2;
  const out = { ...e };
  for (const [k, v] of Object.entries(inc2)) {
    if (out[k] === undefined) out[k] = v;
    else if (typeof v === 'number' && typeof out[k] === 'number') out[k] = Math.max(out[k] as number, v);
    else if (v && typeof v === 'object' && out[k] && typeof out[k] === 'object') out[k] = { ...(out[k] as object), ...(v as object) };
  }
  return out;
}

export interface BookImportRow {
  id: string;
  title?: string;
  author?: string;
  authorId?: string;
  ratings?: number | null;
  avgRating?: number | null;
  published?: string;
  pages?: number | null;
  seriesPos?: number | null;
  genres?: string[];
  tags?: Record<string, unknown>;
  workId?: string;
  isBad?: number | null;
  requiresAuth?: number | null;
  failCount?: number | null;
  firstSeen?: string;
  lastUpdated?: string;
}

export function decodeBookRow(headers: string[], fields: (string | null)[]): BookImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const id = get('id');
  if (!id) return null;
  return {
    id,
    title: get('title') ?? undefined,
    author: get('author') ?? undefined,
    authorId: get('author_id') ?? undefined,
    ratings: toInt(get('ratings')),
    avgRating: toFloat(get('avg_rating')),
    published: get('published') ?? undefined,
    pages: toInt(get('pages')),
    seriesPos: toFloat(get('series_pos')),
    genres: parseJsonField(get('genres')) as string[] | undefined,
    tags: parseJsonField(get('tags')) as Record<string, unknown> | undefined,
    workId: get('work_id') ?? undefined,
    isBad: toInt(get('is_bad')),
    requiresAuth: toInt(get('requires_auth')),
    failCount: toInt(get('fail_count')),
    firstSeen: get('first_seen') ?? undefined,
    lastUpdated: get('last_updated') ?? undefined,
  };
}

export interface AuthorImportRow {
  name: string;
  id?: string;
  slug?: string;
  lastSeen?: string;
  firstSeen?: string;
  averageRating?: number | null;
  numRatings?: number | null;
  numReviews?: number | null;
  numShelves?: number | null;
  catalogPages?: number | null;
  ratingsRate?: number | null;
  source?: string;
  // Durable per-author flag (author page permanently gone). Round-trips through
  // export; the strike ledger deliberately does not (it is operational state).
}

export function decodeAuthorRow(headers: string[], fields: (string | null)[]): AuthorImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const name = get('name');
  if (!name) return null;
  return {
    name,
    id: get('id') ?? undefined,
    slug: get('slug') ?? undefined,
    lastSeen: get('last_seen') ?? undefined,
    firstSeen: get('first_seen') ?? undefined,
    averageRating: toFloat(get('average_rating')),
    numRatings: toInt(get('num_ratings')),
    numReviews: toInt(get('num_reviews')),
    numShelves: toInt(get('num_shelves')),
    catalogPages: toInt(get('catalog_pages')),
    ratingsRate: toFloat(get('ratings_rate')),
    source: get('source') ?? undefined,
  };
}

// Fill-blank-only merge + genre/tag union. Never overwrites a good DB value.
export interface ExistingBook {
  title?: string; author?: string; authorId?: string; ratings?: number | null;
  avgRating?: number | null; published?: string; pages?: number | null;
  seriesPos?: number | null; genres?: string[]; tags?: Record<string, unknown>;
  workId?: string; isBad?: number | null; requiresAuth?: number | null;
  failCount?: number | null; firstSeen?: string | null; lastUpdated?: string | null;
}
export interface MergedBook {
  changed: boolean;
  merged: {
    title: string; author: string; authorId?: string; ratings: number | null;
    avgRating: number | null; published: string; pages: number | null;
    seriesPos: number | null; genres?: string[]; tags?: Record<string, unknown>;
    workId?: string; isBad: number | null; requiresAuth?: number | null;
    failCount?: number | null; firstSeen?: string | null; lastUpdated?: string | null;
  };
}

// Adopt `inc` only when the existing string value is blank/bad. Otherwise keep.
function pickStr(existing: string | undefined, inc: string | undefined, fallback: string): string {
  if (!isBlank(existing)) return existing!;
  return !isBlank(inc) ? inc! : fallback;
}
// A numeric value is "good" when it's a positive, finite number.
const goodNum = (n: number | null | undefined) => n != null && Number.isFinite(n) && n > 0;
function pickNum(existing: number | null | undefined, inc: number | null | undefined): number | null {
  if (goodNum(existing)) return existing!;
  return goodNum(inc) ? inc! : null;
}
// last_updated is "most recently refreshed from source": keep whichever of the
// two ISO timestamps is newer (ISO-8601 sorts chronologically), else the other.
function pickNewest(a: string | null | undefined, b: string | null | undefined): string | null {
  const av = a || '', bv = b || '';
  if (!av) return bv || null;
  if (!bv) return av;
  return av >= bv ? av : bv;
}

export function mergeBook(existing: ExistingBook | undefined, inc: BookImportRow, ratingPolicy: 'keep' | 'update' = 'keep'): MergedBook {
  const title = pickStr(existing?.title, inc.title, 'Unknown');
  const author = pickStr(existing?.author, inc.author, 'Unknown');
  const authorId = existing?.authorId || inc.authorId;
  const published = pickStr(existing?.published, inc.published, 'Unknown');
  const workId = existing?.workId || inc.workId;
  const ratings = pickNum(existing?.ratings ?? null, inc.ratings ?? null);
  // avgRating honors the policy: 'update' overwrites an existing good value with
  // a differing imported one; 'keep' (default) is fill-blank-only.
  const avgRating: number | null = ratingPolicy === 'update'
    ? (goodNum(inc.avgRating ?? null) ? (inc.avgRating ?? null) : existing?.avgRating ?? null)
    : pickNum(existing?.avgRating ?? null, inc.avgRating ?? null);
  const pages = pickNum(existing?.pages ?? null, inc.pages ?? null);
  const seriesPos = pickNum(existing?.seriesPos ?? null, inc.seriesPos ?? null);
  const isBad: number | null = goodNum(inc.isBad ?? null) ? (inc.isBad ?? null) : (existing?.isBad ?? null);
  // requires_auth is a 0/1 flag: adopt 1 when the DB state is blank (0); a
  // locally-set 1 always wins. fail_count is a counter: fill-blank-only keeps a
  // nonzero local count and adopts an incoming positive only when local is 0.
  const requiresAuth: number | null = pickNum(existing?.requiresAuth ?? null, inc.requiresAuth ?? null);
  const failCount: number | null = pickNum(existing?.failCount ?? null, inc.failCount ?? null);

  const curGenres = existing?.genres || [];
  const incGenres = inc.genres || [];
  const genres = [...new Set([...curGenres, ...incGenres])];
  const tags = mergeTags(existing?.tags, inc.tags);
  // first_seen is "earliest known": keep the existing value, else adopt the
  // imported one, else null (upsert stamps import time as a last resort).
  const firstSeen = existing?.firstSeen || inc.firstSeen || null;
  // last_updated is "latest refresh": keep whichever side is newer; a brand-new
  // row takes the imported stamp (upsert stamps import time when absent).
  const lastUpdated = pickNewest(existing?.lastUpdated, inc.lastUpdated);

  if (!existing) {
    return {
      changed: true,
      merged: {
        title, author, authorId, ratings, avgRating, published, pages, seriesPos, genres, tags, workId, isBad,
        requiresAuth, failCount, firstSeen, lastUpdated,
      },
    };
  }

  const changed =
    existing.title !== title
    || existing.author !== author
    || (existing.authorId ?? undefined) !== authorId
    || Number(existing.ratings ?? 0) !== Number(ratings ?? 0)
    || (existing.avgRating ?? null) !== avgRating
    || (existing.published ?? 'Unknown') !== published
    || (existing.pages ?? null) !== pages
    || (existing.seriesPos ?? null) !== seriesPos
    || JSON.stringify(existing.genres || []) !== JSON.stringify(genres)
    || JSON.stringify(existing.tags || {}) !== JSON.stringify(tags || {})
    || (existing.workId ?? undefined) !== workId
    || (existing.requiresAuth ?? null) !== requiresAuth
    || (existing.failCount ?? null) !== failCount
    || (existing.lastUpdated ?? null) !== lastUpdated;

  return { changed, merged: { title, author, authorId, ratings, avgRating, published, pages, seriesPos, genres, tags, workId, isBad, requiresAuth, failCount, firstSeen, lastUpdated } };
}

// ── DB persistence (fill-blank + union) ─────────────────────────────
export interface ImportCounts {
  booksInserted: number; booksUpdated: number; booksSkipped: number;
  authorsInserted: number; authorsUpdated: number; authorsSkipped: number;
  tagBooksInserted: number; tagBooksUpdated: number;
  genresInserted: number; genresUpdated: number;
  xrefInserted: number; xrefUpdated: number;
  bookPagesInserted: number; bookPagesUpdated: number; bookPagesSkipped: number;
  tagStatsInserted: number; tagStatsUpdated: number;
  shelfTagDirectoryInserted?: number; shelfTagDirectoryUpdated?: number;
  listsInserted: number; listsUpdated: number; listsSeenIdsDropped?: number;
  listTagsInserted?: number; listTagsUpdated?: number;
  authorSlugsInserted?: number; authorSlugsUpdated?: number;
  listTagWalkHistoryInserted?: number; listTagWalkHistoryUpdated?: number;
  listMetaInserted?: number; listMetaUpdated?: number;
  listBooksInserted?: number; listBooksUpdated?: number;
  listSitemapListsInserted?: number; listSitemapListsUpdated?: number;
  popularByDateInserted: number; popularByDateUpdated: number; popularByDateSkipped: number;
  tagTailsInserted: number; tagTailsUpdated: number;
  tagTailStateInserted: number; tagTailStateUpdated: number;
}

export async function importBooksFile(
  db: import('better-sqlite3').Database,
  booksFile: string,
  counts: ImportCounts,
  ratingPolicy: 'keep' | 'update' = 'keep'
): Promise<{ total: number }> {
  const upsertStmt = db.prepare(`
    INSERT INTO books
      (id, title, author, author_id, ratings, avg_rating, published, pages, series_pos, genres, last_updated, tags, requires_auth, is_bad, fail_count, work_id, first_seen)
    VALUES
      (@id, @title, @author, @authorId, @ratings, @avgRating, @published, @pages, @seriesPos, @genres, @lastUpdated, @tags, COALESCE(@requiresAuth, 0), @isBad, COALESCE(@failCount, 0), @workId, COALESCE(@firstSeen, @lastUpdated))
    ON CONFLICT(id) DO UPDATE SET
      title=excluded.title, author=excluded.author, author_id=excluded.author_id,
      ratings=excluded.ratings, avg_rating=excluded.avg_rating, published=excluded.published,
      pages=excluded.pages, series_pos=excluded.series_pos, genres=excluded.genres,
      last_updated=excluded.last_updated, tags=excluded.tags, is_bad=excluded.is_bad,
      requires_auth=excluded.requires_auth, fail_count=excluded.fail_count,
      work_id=COALESCE(excluded.work_id, work_id),
      first_seen=COALESCE(books.first_seen, excluded.first_seen)
  `);

  const now = new Date().toISOString();
  const find = db.prepare('SELECT * FROM books WHERE id = ?');

  // Stream the file, decoding + merging against the current DB row, writing in
  // bounded batches inside explicit BEGIN/COMMIT so memory stays flat and each
  // batch is atomic even though the reader loop is async.
  const BATCH = 10_000;
  let batch: any[] = [];
  let total = 0;

  const commit = db.transaction((rows: any[]) => {
    for (const p of rows) {
      upsertStmt.run(p);
      if (p.isNew) counts.booksInserted++;
      else counts.booksUpdated++;
    }
  });

  await readCsvGz(booksFile, (headers, fields) => {
    const row = decodeBookRow(headers, fields);
    if (!row) return;
    total++;
    const existing = find.get(row.id) as any;
    const e = existing ? {
      title: existing.title, author: existing.author,
      authorId: existing.author_id, ratings: existing.ratings, avgRating: existing.avg_rating,
      published: existing.published, pages: existing.pages, seriesPos: existing.series_pos,
      genres: existing.genres ? safeJson(existing.genres) : undefined,
      tags: existing.tags ? safeJson(existing.tags) : undefined,
      workId: existing.work_id, isBad: existing.is_bad,
      requiresAuth: existing.requires_auth, failCount: existing.fail_count,
      firstSeen: existing.first_seen, lastUpdated: existing.last_updated,
    } : undefined;
    const { merged } = mergeBook(e as ExistingBook, row, ratingPolicy);
    batch.push({
      id: row.id,
      title: merged.title,
      author: merged.author,
      authorId: merged.authorId || null,
      ratings: merged.ratings,
      avgRating: merged.avgRating ?? (merged.ratings === 0 ? 0 : null),
      published: merged.published,
      pages: merged.pages,
      seriesPos: merged.seriesPos,
      genres: merged.genres && merged.genres.length ? JSON.stringify(merged.genres) : null,
      lastUpdated: merged.lastUpdated ?? now,
      tags: merged.tags ? JSON.stringify(merged.tags) : null,
      isBad: merged.isBad ? 1 : 0,
      requiresAuth: merged.requiresAuth ? 1 : 0,
      failCount: merged.failCount ?? 0,
      workId: merged.workId || null,
      firstSeen: merged.firstSeen ?? null,
      isNew: !existing,
    });
    if (batch.length >= BATCH) {
      commit(batch);
      batch = [];
    }
  });
  if (batch.length) commit(batch);
  // The bulk merge can introduce new works / raise existing reps' ratings, so
  // recompute the representative flags from scratch (offline, single UPDATE).
  recomputeWorkReps(db);
  return { total };
}

const safeJson = (s: string) => { try { return JSON.parse(s); } catch { return undefined; } };

export async function importAuthorsFile(
  db: import('better-sqlite3').Database,
  authorsFile: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const upsertStmt = db.prepare(`
    INSERT INTO authors
      (id, name, slug, last_seen, first_seen, average_rating, num_ratings, num_reviews, num_shelves, catalog_pages, ratings_rate, source)
    VALUES
      (@id, @name, @slug, @lastSeen, @firstSeen, @averageRating, @numRatings, @numReviews, @numShelves, @catalogPages, @ratingsRate, @source)
    ON CONFLICT(id) DO UPDATE SET
      name=excluded.name, slug=excluded.slug, last_seen=excluded.last_seen,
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
      source=CASE WHEN excluded.source IS NULL OR excluded.source = '' THEN authors.source ELSE COALESCE(authors.source, excluded.source) END
  `);

  const find = db.prepare('SELECT * FROM authors WHERE id = ?');
  const toWrite: any[] = [];
  let total = 0;
  await readCsvGz(authorsFile, (headers, fields) => {
    const row = decodeAuthorRow(headers, fields);
    if (!row) return;
    // Identity is the Goodreads id; fall back to the slug prefix for legacy
    // exports that predate the id column.
    const id = row.id ?? (row.slug ? row.slug.split('.')[0] : undefined);
    if (!id) return;
    total++;
    const existing = find.get(id) as any;
    const mergedAuthor = mergeAuthor(existing as any, row as AuthorImportRow);
    toWrite.push({
      id,
      name: (existing?.name as string) || row.name,
      slug: mergedAuthor.slug,
      lastSeen: mergedAuthor.lastSeen,
      firstSeen: mergedAuthor.firstSeen ?? null,
      averageRating: mergedAuthor.averageRating,
      numRatings: mergedAuthor.numRatings,
      numReviews: mergedAuthor.numReviews,
      numShelves: mergedAuthor.numShelves,
      catalogPages: mergedAuthor.catalogPages,
      ratingsRate: mergedAuthor.ratingsRate ?? null,
      source: mergedAuthor.source || (existing ? null : 'import'),
      isNew: !existing,
    });
  });

  const tx = db.transaction(() => {
    for (const p of toWrite) {
      upsertStmt.run(p);
      if (p.isNew) counts.authorsInserted++;
      else counts.authorsUpdated++;
    }
  });
  tx();
  return { total };
}

// ── author_slugs import (slug-history ledger) ──────────────────────
// PK (author_id, slug). The ledger records every (id, slug) form an author's
// page carried, first_seen being the earliest and last_seen the latest; a
// re-import must never move those timestamps backwards or forwards wrongly, so
// first_seen keeps the older and last_seen the newer of the two sides. name is
// fill-blank-only (the slug row's canonical name, kept from whichever side saw
// it first).
export interface AuthorSlugImportRow {
  authorId: string;
  slug: string;
  name?: string;
  firstSeen?: string;
  lastSeen?: string;
}

export function decodeAuthorSlugRow(headers: string[], fields: (string | null)[]): AuthorSlugImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const authorId = get('author_id');
  const slug = get('slug');
  if (!authorId || !slug) return null;
  return {
    authorId,
    slug,
    name: get('name') ?? undefined,
    firstSeen: get('first_seen') ?? undefined,
    lastSeen: get('last_seen') ?? undefined,
  };
}

export async function importAuthorSlugsFile(
  db: import('better-sqlite3').Database,
  file: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const upsert = db.prepare(`
    INSERT INTO author_slugs (author_id, slug, name, first_seen, last_seen)
    VALUES (@authorId, @slug, @name, @firstSeen, @lastSeen)
    ON CONFLICT(author_id, slug) DO UPDATE SET
      name=CASE WHEN author_slugs.name IS NULL OR author_slugs.name = '' THEN excluded.name ELSE author_slugs.name END,
      first_seen=CASE
        WHEN excluded.first_seen IS NULL OR excluded.first_seen = '' THEN author_slugs.first_seen
        WHEN author_slugs.first_seen IS NULL OR author_slugs.first_seen > excluded.first_seen THEN excluded.first_seen
        ELSE author_slugs.first_seen END,
      last_seen=CASE
        WHEN excluded.last_seen IS NULL OR excluded.last_seen = '' THEN author_slugs.last_seen
        WHEN author_slugs.last_seen IS NULL OR author_slugs.last_seen < excluded.last_seen THEN excluded.last_seen
        ELSE author_slugs.last_seen END
  `);
  const find = db.prepare('SELECT * FROM author_slugs WHERE author_id = ? AND slug = ?');
  let batch: { authorId: string; slug: string; name: string | null; firstSeen: string; lastSeen: string; isNew: boolean }[] = [];
  let total = 0;
  await readCsvGz(file, (headers, fields) => {
    const row = decodeAuthorSlugRow(headers, fields);
    if (!row) return;
    total++;
    const existing = find.get(row.authorId, row.slug) as any;
    batch.push({
      authorId: row.authorId,
      slug: row.slug,
      name: row.name || null,
      firstSeen: row.firstSeen || new Date().toISOString(),
      lastSeen: row.lastSeen || new Date().toISOString(),
      isNew: !existing,
    });
    if (batch.length >= 20_000) { flush(); batch = []; }
  });
  flush();

  function flush(): void {
    const tx = db.transaction((rows: typeof batch) => {
      for (const p of rows) {
        upsert.run(p);
        if (p.isNew) (counts as any).authorSlugsInserted = ((counts as any).authorSlugsInserted || 0) + 1;
        else (counts as any).authorSlugsUpdated = ((counts as any).authorSlugsUpdated || 0) + 1;
      }
    });
    tx(batch);
  }
  return { total };
}

// ── tag_books import (scraped shelf data) ─────────────────────────
// PK (tag_name, book_id). Merge policy — "don't replace good with bad":
//   position / shelved: fill-blank-only (keep a good DB value, adopt imported
//   only when the DB value is blank). harvested_at: keep the newer timestamp.
export interface TagBookImportRow {
  tagName: string;
  bookId: string;
  position?: number | null;
  shelved?: number | null;
  harvestedAt?: string;
}

export function decodeTagBookRow(headers: string[], fields: (string | null)[]): TagBookImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const tagName = get('tag_name');
  const bookId = get('book_id');
  if (!tagName || !bookId) return null;
  return {
    tagName,
    bookId,
    position: toInt(get('position')),
    shelved: toInt(get('shelved')),
    harvestedAt: get('harvested_at') ?? undefined,
  };
}

export async function importTagBooksFile(
  db: import('better-sqlite3').Database,
  file: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const upsert = db.prepare(`
    INSERT INTO tag_books (tag_name, book_id, position, shelved, harvested_at)
    VALUES (@tagName, @bookId, @position, @shelved, @harvestedAt)
    ON CONFLICT(tag_name, book_id) DO UPDATE SET
      position=CASE WHEN tag_books.position IS NULL THEN excluded.position ELSE tag_books.position END,
      shelved=CASE WHEN tag_books.shelved IS NULL THEN excluded.shelved ELSE tag_books.shelved END,
      harvested_at=CASE
        WHEN excluded.harvested_at IS NULL OR excluded.harvested_at = '' THEN tag_books.harvested_at
        WHEN tag_books.harvested_at IS NULL OR tag_books.harvested_at < excluded.harvested_at THEN excluded.harvested_at
        ELSE tag_books.harvested_at END
  `);
  const find = db.prepare('SELECT * FROM tag_books WHERE tag_name = ? AND book_id = ?');
  const BATCH = 20_000;
  let batch: { tagName: string; bookId: string; position: number | null; shelved: number | null; harvestedAt: string | null; isNew: boolean }[] = [];
  let total = 0;
  await readCsvGz(file, (headers, fields) => {
    const row = decodeTagBookRow(headers, fields);
    if (!row) return;
    total++;
    const existing = find.get(row.tagName, row.bookId) as any;
    batch.push({
      tagName: row.tagName,
      bookId: row.bookId,
      position: row.position ?? null,
      shelved: row.shelved ?? null,
      harvestedAt: row.harvestedAt || null,
      isNew: !existing,
    });
    if (batch.length >= BATCH) { flush(); batch = []; }
  });
  flush();

  function flush(): void {
    const tx = db.transaction((rows: typeof batch) => {
      for (const p of rows) {
        upsert.run(p);
        if (p.isNew) counts.tagBooksInserted++;
        else counts.tagBooksUpdated++;
      }
    });
    tx(batch);
  }
  return { total };
}

// ── shelf_tag_directory import (/shelf directory snapshot) ────────
// PK tag_name. This is a point-in-time snapshot, so the row with the newest
// scraped_at wins; an older export never rolls # books or rank backwards.
export interface ShelfTagDirectoryImportRow {
  tagName: string;
  bookCount: number | null;
  rank: number | null;
  scrapedAt: string;
}

export function decodeShelfTagDirectoryRow(headers: string[], fields: (string | null)[]): ShelfTagDirectoryImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const tagName = get('tag_name');
  if (!tagName) return null;
  return {
    tagName: tagName.trim().toLowerCase(),
    bookCount: toInt(get('book_count')),
    rank: toInt(get('rank')),
    scrapedAt: get('scraped_at') ?? '',
  };
}

export async function importShelfTagDirectoryFile(
  db: import('better-sqlite3').Database,
  file: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const upsert = db.prepare(`
    INSERT INTO shelf_tag_directory (tag_name, book_count, rank, scraped_at)
    VALUES (@tagName, @bookCount, @rank, @scrapedAt)
    ON CONFLICT(tag_name) DO UPDATE SET
      book_count = CASE WHEN excluded.scraped_at > shelf_tag_directory.scraped_at THEN excluded.book_count ELSE shelf_tag_directory.book_count END,
      rank = CASE WHEN excluded.scraped_at > shelf_tag_directory.scraped_at THEN excluded.rank ELSE shelf_tag_directory.rank END,
      scraped_at = CASE WHEN excluded.scraped_at > shelf_tag_directory.scraped_at THEN excluded.scraped_at ELSE shelf_tag_directory.scraped_at END
  `);
  const find = db.prepare('SELECT 1 FROM shelf_tag_directory WHERE tag_name = ?');
  let batch: { tagName: string; bookCount: number; rank: number; scrapedAt: string; isNew: boolean }[] = [];
  let total = 0;
  await readCsvGz(file, (headers, fields) => {
    const row = decodeShelfTagDirectoryRow(headers, fields);
    if (!row) return;
    total++;
    batch.push({
      tagName: row.tagName,
      bookCount: row.bookCount ?? 0,
      rank: row.rank ?? 0,
      scrapedAt: row.scrapedAt,
      isNew: !find.get(row.tagName),
    });
    if (batch.length >= 20_000) { flush(); batch = []; }
  });
  flush();

  function flush(): void {
    const tx = db.transaction((rows: typeof batch) => {
      for (const p of rows) {
        upsert.run(p);
        if (p.isNew) counts.shelfTagDirectoryInserted = (counts.shelfTagDirectoryInserted ?? 0) + 1;
        else counts.shelfTagDirectoryUpdated = (counts.shelfTagDirectoryUpdated ?? 0) + 1;
      }
    });
    tx(batch);
  }
  return { total };
}

// ── genres import (genre directory) ───────────────────────────────
// PK name. member_count: fill-blank-only. first_seen: keep the oldest.
// last_updated: keep the newer.
export interface GenreImportRow {
  name: string;
  memberCount?: number | null;
  firstSeen?: string;
  lastUpdated?: string;
}

export function decodeGenreRow(headers: string[], fields: (string | null)[]): GenreImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const name = get('name');
  if (!name) return null;
  return {
    name,
    memberCount: toInt(get('member_count')),
    firstSeen: get('first_seen') ?? undefined,
    lastUpdated: get('last_updated') ?? undefined,
  };
}

export async function importGenresFile(
  db: import('better-sqlite3').Database,
  file: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const upsert = db.prepare(`
    INSERT INTO genres (name, member_count, first_seen, last_updated)
    VALUES (@name, @memberCount, @firstSeen, @lastUpdated)
    ON CONFLICT(name) DO UPDATE SET
      member_count=CASE WHEN genres.member_count IS NULL THEN excluded.member_count ELSE genres.member_count END,
      first_seen=CASE
        WHEN excluded.first_seen IS NULL OR excluded.first_seen = '' THEN genres.first_seen
        WHEN genres.first_seen IS NULL OR genres.first_seen > excluded.first_seen THEN excluded.first_seen
        ELSE genres.first_seen END,
      last_updated=CASE
        WHEN excluded.last_updated IS NULL OR excluded.last_updated = '' THEN genres.last_updated
        WHEN genres.last_updated IS NULL OR genres.last_updated < excluded.last_updated THEN excluded.last_updated
        ELSE genres.last_updated END
  `);
  const find = db.prepare('SELECT * FROM genres WHERE name = ?');
  let batch: { name: string; memberCount: number | null; firstSeen: string; lastUpdated: string; isNew: boolean }[] = [];
  let total = 0;
  await readCsvGz(file, (headers, fields) => {
    const row = decodeGenreRow(headers, fields);
    if (!row) return;
    total++;
    const existing = find.get(row.name) as any;
    batch.push({
      name: row.name,
      memberCount: row.memberCount ?? null,
      firstSeen: row.firstSeen || '',
      lastUpdated: row.lastUpdated || '',
      isNew: !existing,
    });
    if (batch.length >= 20_000) { flush(); batch = []; }
  });
  flush();

  function flush(): void {
    const tx = db.transaction((rows: typeof batch) => {
      for (const p of rows) {
        upsert.run(p);
        if (p.isNew) counts.genresInserted++;
        else counts.genresUpdated++;
      }
    });
    tx(batch);
  }
  return { total };
}

// ── book_page import (browser-scraped page details) ────────────────
// PK book_id. A newer scraped_at wins, but only for snapshot metrics. Stable
// page facts (publisher/ISBN/format/language/description/series) are
// fill-blank-only so a partial newer scrape cannot erase a good local value.
// Older incoming rows are skipped entirely.
export interface BookPageImportRow {
  bookId: string;
  publisher?: string;
  isbn13?: string;
  isbn10?: string;
  asin?: string;
  format?: string;
  language?: string;
  description?: string;
  series?: string;
  reviewsCount?: string;
  ratingsDist?: string;
  currentlyReading?: number | null;
  toRead?: number | null;
  editionsCount?: number | null;
  scrapedAt?: string;
  firstSeen?: string;
}

export function decodeBookPageRow(headers: string[], fields: (string | null)[]): BookPageImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const bookId = get('book_id');
  if (!bookId) return null;
  return {
    bookId,
    publisher: get('publisher') ?? undefined,
    isbn13: get('isbn13') ?? undefined,
    isbn10: get('isbn10') ?? undefined,
    asin: get('asin') ?? undefined,
    format: get('format') ?? undefined,
    language: get('language') ?? undefined,
    description: get('description') ?? undefined,
    series: get('series') ?? undefined,
    reviewsCount: get('reviews_count') ?? undefined,
    ratingsDist: get('ratings_dist') ?? undefined,
    currentlyReading: toInt(get('currently_reading')),
    toRead: toInt(get('to_read')),
    editionsCount: toInt(get('editions_count')),
    scrapedAt: get('scraped_at') ?? undefined,
    firstSeen: get('first_seen') ?? undefined,
  };
}

export async function importBookPagesFile(
  db: import('better-sqlite3').Database,
  file: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const known = db.prepare('SELECT scraped_at FROM book_page WHERE book_id = ?');
  const upsert = db.prepare(`
    INSERT INTO book_page (book_id, publisher, isbn13, isbn10, asin, format, language, description, series, reviews_count, ratings_dist, ratings_mean, ratings_median, ratings_mode, ratings_variance, ratings_stddev, ratings_skewness, ratings_kurtosis, ratings_total, currently_reading, to_read, editions_count, scraped_at, first_seen)
      VALUES (@bookId, @publisher, @isbn13, @isbn10, @asin, @format, @language, @description, @series, @reviews_count, @ratings_dist, @ratings_mean, @ratings_median, @ratings_mode, @ratings_variance, @ratings_stddev, @ratings_skewness, @ratings_kurtosis, @ratings_total, @currently_reading, @to_read, @editions_count, @scraped_at, @first_seen)
      ON CONFLICT(book_id) DO UPDATE SET
        publisher=CASE WHEN publisher IS NULL OR TRIM(publisher) = '' THEN excluded.publisher ELSE publisher END,
        isbn13=CASE WHEN isbn13 IS NULL OR TRIM(isbn13) = '' THEN excluded.isbn13 ELSE isbn13 END,
        isbn10=CASE WHEN isbn10 IS NULL OR TRIM(isbn10) = '' THEN excluded.isbn10 ELSE isbn10 END,
        asin=CASE WHEN asin IS NULL OR TRIM(asin) = '' THEN excluded.asin ELSE asin END,
        format=CASE WHEN format IS NULL OR TRIM(format) = '' THEN excluded.format ELSE format END,
        language=CASE WHEN language IS NULL OR TRIM(language) = '' THEN excluded.language ELSE language END,
        description=CASE WHEN description IS NULL OR TRIM(description) = '' THEN excluded.description ELSE description END,
        series=CASE WHEN series IS NULL OR TRIM(series) = '' THEN excluded.series ELSE series END,
        reviews_count=excluded.reviews_count, ratings_dist=excluded.ratings_dist,
        ratings_mean=excluded.ratings_mean, ratings_median=excluded.ratings_median,
        ratings_mode=excluded.ratings_mode, ratings_variance=excluded.ratings_variance,
        ratings_stddev=excluded.ratings_stddev, ratings_skewness=excluded.ratings_skewness,
        ratings_kurtosis=excluded.ratings_kurtosis, ratings_total=excluded.ratings_total,
        currently_reading=excluded.currently_reading, to_read=excluded.to_read,
        editions_count=excluded.editions_count, scraped_at=excluded.scraped_at,
        first_seen=CASE
          WHEN book_page.first_seen IS NULL THEN excluded.first_seen
          WHEN excluded.first_seen IS NULL THEN book_page.first_seen
          WHEN excluded.first_seen < book_page.first_seen THEN excluded.first_seen
          ELSE book_page.first_seen
        END
  `);
  let total = 0;
  await readCsvGz(file, (headers, fields) => {
    const row = decodeBookPageRow(headers, fields);
    if (!row) return;
    total++;
    const existing = known.get(row.bookId) as { scraped_at: string } | undefined;
    if (existing && (!row.scrapedAt || existing.scraped_at >= row.scrapedAt)) {
      counts.bookPagesSkipped++;
      return;
    }
    upsert.run({
      bookId: row.bookId,
      publisher: row.publisher ?? null,
      isbn13: row.isbn13 ?? null,
      isbn10: row.isbn10 ?? null,
      asin: row.asin ?? null,
      format: row.format ?? null,
      language: row.language ?? null,
      description: row.description ?? null,
      series: row.series ?? null,
      reviews_count: row.reviewsCount ?? null,
      ratings_dist: row.ratingsDist ?? null,
      ...ratingsStatsColumns(row.ratingsDist),
      currently_reading: row.currentlyReading ?? null,
      to_read: row.toRead ?? null,
      editions_count: row.editionsCount ?? null,
      scraped_at: row.scrapedAt || new Date().toISOString(),
      first_seen: row.firstSeen ?? row.scrapedAt ?? new Date().toISOString(),
    });
    if (existing) counts.bookPagesUpdated++;
    else counts.bookPagesInserted++;
  });
  return { total };
}

// ── tag_stats import (shelf crawl state) ───────────────────────────
// PK tag_name. Fill-blank-only for the numeric/string tracker fields; updated
// keeps the newer timestamp; a never-scraped tag adopts the imported row.
export interface TagStatsImportRow {
  tagName: string;
  lastPageSeen?: number | null;
  estimatePage?: number | null;
  estimateSource?: string;
  updated?: string;
}

export function decodeTagStatsRow(headers: string[], fields: (string | null)[]): TagStatsImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const tagName = get('tag_name');
  if (!tagName) return null;
  return {
    tagName,
    lastPageSeen: toInt(get('last_page_seen')),
    estimatePage: toInt(get('estimate_page')),
    estimateSource: get('estimate_source') ?? undefined,
    updated: get('updated') ?? undefined,
  };
}

export async function importTagStatsFile(
  db: import('better-sqlite3').Database,
  file: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const upsert = db.prepare(`
    INSERT INTO tag_stats (tag_name, last_page_seen, estimate_page, estimate_source, updated)
    VALUES (@tagName, @lastPageSeen, @estimatePage, @estimateSource, @updated)
    ON CONFLICT(tag_name) DO UPDATE SET
      last_page_seen=CASE WHEN tag_stats.last_page_seen IS NULL THEN excluded.last_page_seen ELSE tag_stats.last_page_seen END,
      estimate_page=CASE WHEN tag_stats.estimate_page IS NULL THEN excluded.estimate_page ELSE tag_stats.estimate_page END,
      estimate_source=CASE WHEN tag_stats.estimate_source IS NULL OR tag_stats.estimate_source = '' THEN excluded.estimate_source ELSE tag_stats.estimate_source END,
      updated=CASE
        WHEN excluded.updated IS NULL OR excluded.updated = '' THEN tag_stats.updated
        WHEN tag_stats.updated IS NULL OR tag_stats.updated < excluded.updated THEN excluded.updated
        ELSE tag_stats.updated END
  `);
  const find = db.prepare('SELECT * FROM tag_stats WHERE tag_name = ?');
  let batch: { tagName: string; lastPageSeen: number | null; estimatePage: number | null; estimateSource: string | null; updated: string; isNew: boolean }[] = [];
  let total = 0;
  await readCsvGz(file, (headers, fields) => {
    const row = decodeTagStatsRow(headers, fields);
    if (!row) return;
    total++;
    const existing = find.get(row.tagName) as any;
    batch.push({
      tagName: row.tagName,
      lastPageSeen: row.lastPageSeen ?? null,
      estimatePage: row.estimatePage ?? null,
      estimateSource: row.estimateSource ?? null,
      updated: row.updated || '',
      isNew: !existing,
    });
    if (batch.length >= 20_000) { flush(); batch = []; }
  });
  flush();

  function flush(): void {
    const tx = db.transaction((rows: typeof batch) => {
      for (const p of rows) {
        upsert.run(p);
        if (p.isNew) counts.tagStatsInserted++;
        else counts.tagStatsUpdated++;
      }
    });
    tx(batch);
  }
  return { total };
}

// ── lists import (list discovery / tracking state) ─────────────────
// PK list_id. Fill-blank-only per field; seen_book_ids is a JSON id array that
// is UNION-merged with the existing set (an in-progress crawl never loses ids
// it has already seen).
export interface ListImportRow {
  listId: string;
  title?: string;
  lastCount?: number | null;
  seenBookIds?: string;
  ingested?: number | null;
  discoveryPage?: number | null;
  url?: string;
}

export function decodeListRow(headers: string[], fields: (string | null)[]): ListImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const listId = get('list_id');
  if (!listId) return null;
  return {
    listId,
    title: get('title') ?? undefined,
    lastCount: toInt(get('last_count')),
    seenBookIds: get('seen_book_ids') ?? undefined,
    ingested: toInt(get('ingested')),
    discoveryPage: toInt(get('discovery_page')),
    url: get('url') ?? undefined,
  };
}

function parseIdArray(json: string | undefined): string[] {
  if (!json || isBlank(json)) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.map(String).filter(s => s !== '') : [];
  } catch {
    return [];
  }
}

// Union two JSON arrays of book ids; the result is the deduped concatenation.
// The cap is a safety valve, not a policy: normal lists never approach it, and
// callers are told how many ids were dropped so truncation is never silent.
export function mergeSeenIds(
  existing: string | undefined,
  inc: string | undefined,
  limit = 200_000,
  onTruncate?: (dropped: number) => void,
): string {
  const merged = [...new Set([...parseIdArray(existing), ...parseIdArray(inc)])];
  if (merged.length > limit) {
    onTruncate?.(merged.length - limit);
    return JSON.stringify(merged.slice(0, limit));
  }
  return JSON.stringify(merged);
}

export async function importListsFile(
  db: import('better-sqlite3').Database,
  file: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const upsert = db.prepare(`
    INSERT INTO lists (list_id, title, last_count, seen_book_ids, ingested, discovery_page, url)
    VALUES (@listId, @title, @lastCount, @seenBookIds, @ingested, @discoveryPage, @url)
    ON CONFLICT(list_id) DO UPDATE SET
      title=CASE WHEN lists.title IS NULL OR lists.title = '' THEN excluded.title ELSE lists.title END,
      last_count=CASE WHEN lists.last_count IS NULL OR lists.last_count = 0 THEN excluded.last_count ELSE lists.last_count END,
      seen_book_ids=excluded.seen_book_ids,
      ingested=CASE WHEN lists.ingested IS NULL OR lists.ingested = 0 THEN excluded.ingested ELSE lists.ingested END,
      discovery_page=CASE WHEN lists.discovery_page IS NULL OR lists.discovery_page = 0 THEN excluded.discovery_page ELSE lists.discovery_page END,
      url=CASE WHEN lists.url IS NULL OR lists.url = '' THEN excluded.url ELSE lists.url END
  `);
  const find = db.prepare('SELECT seen_book_ids FROM lists WHERE list_id = ?');
  let batch: { listId: string; title: string | null; lastCount: number | null; seenBookIds: string; ingested: number | null; discoveryPage: number | null; url: string | null; isNew: boolean }[] = [];
  let total = 0;
  let droppedSeenIds = 0;
  await readCsvGz(file, (headers, fields) => {
    const row = decodeListRow(headers, fields);
    if (!row) return;
    total++;
    const existing = find.get(row.listId) as { seen_book_ids: string } | undefined;
    batch.push({
      listId: row.listId,
      title: row.title ?? null,
      lastCount: row.lastCount ?? null,
      seenBookIds: mergeSeenIds(existing?.seen_book_ids, row.seenBookIds, undefined, (n) => { droppedSeenIds += n; }),
      ingested: row.ingested ?? null,
      discoveryPage: row.discoveryPage ?? null,
      url: row.url ?? null,
      isNew: !existing,
    });
    if (batch.length >= 20_000) { flush(); batch = []; }
  });
  flush();
  if (droppedSeenIds) {
    counts.listsSeenIdsDropped = (counts.listsSeenIdsDropped ?? 0) + droppedSeenIds;
  }

  function flush(): void {
    const tx = db.transaction((rows: typeof batch) => {
      for (const p of rows) {
        upsert.run(p);
        if (p.isNew) counts.listsInserted++;
        else counts.listsUpdated++;
      }
    });
    tx(batch);
  }
  return { total };
}

// ── list_meta import ───────────────────────────────────────────────
// PK list_id. Immutable fields (created_at, creator_*) only fill in; mutable
// counts fill in only when the local value is blank (fill-blank-only, matching
// the import philosophy). first_seen keeps the earliest, last_seen the latest.
// last_changed keeps the latest observed content change and num_changed the
// highest count seen; they are monotonic and never summed across databases
// (two exports can describe the same change).
export interface ListMetaImportRow {
  listId: string;
  numBooks: number | null;
  numVoters: number | null;
  createdAt: string | null;
  createdAtRaw: string | null;
  creatorId: string | null;
  creatorName: string | null;
  numLikes: number | null;
  metaMissing: number | null;
  isStatic: number | null;
  numChanged: number | null;
  lastChanged: string | null;
  firstSeen: string | null;
  lastSeen: string | null;
}

export function decodeListMetaRow(headers: string[], fields: (string | null)[]): ListMetaImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const listId = get('list_id');
  if (!listId) return null;
  const num = (v: string | null): number | null => {
    if (v == null || v === '') return null;
    const n = parseInt(v, 10);
    return Number.isNaN(n) ? null : n;
  };
  const boolInt = (v: string | null): number | null => {
    if (v == null || v === '') return null;
    return v === '1' || v.toLowerCase() === 'true' ? 1 : 0;
  };
  return {
    listId,
    numBooks: num(get('num_books')),
    numVoters: num(get('num_voters')),
    createdAt: get('created_at') || null,
    createdAtRaw: get('created_at_raw') || null,
    creatorId: get('creator_id') || null,
    creatorName: get('creator_name') || null,
    numLikes: num(get('num_likes')),
    metaMissing: boolInt(get('meta_missing')),
    isStatic: boolInt(get('is_static')),
    numChanged: num(get('num_changed')),
    lastChanged: get('last_changed') || null,
    firstSeen: get('first_seen') || null,
    lastSeen: get('last_seen') || null,
  };
}

export async function importListMetaFile(
  db: import('better-sqlite3').Database,
  file: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const upsert = db.prepare(`
    INSERT INTO list_meta (list_id, num_books, num_voters, created_at, created_at_raw, creator_id, creator_name, num_likes, meta_missing, is_static, num_changed, last_changed, first_seen, last_seen)
    VALUES (@listId, @numBooks, @numVoters, @createdAt, @createdAtRaw, @creatorId, @creatorName, @numLikes, @metaMissing, @isStatic, @numChanged, @lastChanged, @firstSeen, @lastSeen)
    ON CONFLICT(list_id) DO UPDATE SET
      num_books = COALESCE(list_meta.num_books, excluded.num_books),
      num_voters = COALESCE(list_meta.num_voters, excluded.num_voters),
      created_at = COALESCE(list_meta.created_at, excluded.created_at),
      created_at_raw = COALESCE(list_meta.created_at_raw, excluded.created_at_raw),
      creator_id = COALESCE(list_meta.creator_id, excluded.creator_id),
      creator_name = COALESCE(list_meta.creator_name, excluded.creator_name),
      num_likes = COALESCE(list_meta.num_likes, excluded.num_likes),
      meta_missing = CASE WHEN excluded.meta_missing = 1 OR list_meta.meta_missing = 1 THEN 1 ELSE 0 END,
      is_static = CASE WHEN excluded.is_static = 1 OR list_meta.is_static = 1 THEN 1 ELSE 0 END,
      num_changed = MAX(COALESCE(list_meta.num_changed, 0), COALESCE(excluded.num_changed, 0)),
      last_changed = CASE
        WHEN excluded.last_changed IS NULL THEN list_meta.last_changed
        WHEN list_meta.last_changed IS NULL THEN excluded.last_changed
        WHEN excluded.last_changed > list_meta.last_changed THEN excluded.last_changed
        ELSE list_meta.last_changed END,
      first_seen = MIN(list_meta.first_seen, excluded.first_seen),
      last_seen = MAX(list_meta.last_seen, excluded.last_seen)
  `);
  const find = db.prepare('SELECT 1 FROM list_meta WHERE list_id = ?');
  let batch: (ListMetaImportRow & { isNew: boolean })[] = [];
  let total = 0;
  await readCsvGz(file, (headers, fields) => {
    const row = decodeListMetaRow(headers, fields);
    if (!row) return;
    total++;
    const now = new Date().toISOString();
    batch.push({
      ...row,
      metaMissing: row.metaMissing ?? 0,
      isStatic: row.isStatic ?? 0,
      numChanged: row.numChanged ?? 0,
      lastChanged: row.lastChanged ?? null,
      firstSeen: row.firstSeen ?? now,
      lastSeen: row.lastSeen ?? now,
      isNew: !find.get(row.listId),
    });
    if (batch.length >= 20_000) { flush(); batch = []; }
  });
  flush();

  function flush(): void {
    const tx = db.transaction((rows: typeof batch) => {
      for (const p of rows) {
        upsert.run(p);
        if (p.isNew) (counts.listMetaInserted = (counts.listMetaInserted || 0) + 1);
        else (counts.listMetaUpdated = (counts.listMetaUpdated || 0) + 1);
      }
    });
    tx(batch);
  }
  return { total };
}

// ── list_sitemap_lists import (report-facing sitemap-membership ledger) ──
// PK list_id. Shipped in the sanitized export so the sitemap-gap report can be
// rebuilt on a restored DB. This ledger is monotonic: first_sitemap_date keeps
// the EARLIEST timestamp, last_sitemap_date the LATEST, and last_sitemap_lastmod
// the NEWEST. Comparisons use SQLite julianday() (so offset-bearing stamps sort
// chronologically) while the stored value is always the raw imported string.
// Blanks/invalid stamps never displace a good value, and first is never
// re-stamped to import time. Batched upserts stay idempotent on replay.
export interface ListSitemapListImportRow {
  listId: string;
  firstSitemapDate: string;
  lastSitemapDate: string;
  lastSitemapLastmod?: string;
}

export function decodeListSitemapListRow(headers: string[], fields: (string | null)[]): ListSitemapListImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const listId = get('list_id');
  const firstSitemapDate = get('first_sitemap_date');
  const lastSitemapDate = get('last_sitemap_date');
  if (!listId || !firstSitemapDate || !lastSitemapDate) return null;
  // Both columns are NOT NULL and every merge compares timestamps, so a row
  // with an unparseable required stamp cannot be merged safely.
  if (Number.isNaN(Date.parse(firstSitemapDate)) || Number.isNaN(Date.parse(lastSitemapDate))) return null;
  return {
    listId,
    firstSitemapDate,
    lastSitemapDate,
    lastSitemapLastmod: get('last_sitemap_lastmod') ?? undefined,
  };
}

export async function importListSitemapListsFile(
  db: import('better-sqlite3').Database,
  file: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const upsert = db.prepare(`
    INSERT INTO list_sitemap_lists (list_id, first_sitemap_date, last_sitemap_date, last_sitemap_lastmod)
    VALUES (@listId, @firstSitemapDate, @lastSitemapDate, @lastSitemapLastmod)
    ON CONFLICT(list_id) DO UPDATE SET
      first_sitemap_date = CASE
        WHEN julianday(excluded.first_sitemap_date) IS NULL THEN list_sitemap_lists.first_sitemap_date
        WHEN julianday(list_sitemap_lists.first_sitemap_date) IS NULL
          OR julianday(excluded.first_sitemap_date) < julianday(list_sitemap_lists.first_sitemap_date)
        THEN excluded.first_sitemap_date
        ELSE list_sitemap_lists.first_sitemap_date END,
      last_sitemap_date = CASE
        WHEN julianday(excluded.last_sitemap_date) IS NULL THEN list_sitemap_lists.last_sitemap_date
        WHEN julianday(list_sitemap_lists.last_sitemap_date) IS NULL
          OR julianday(excluded.last_sitemap_date) > julianday(list_sitemap_lists.last_sitemap_date)
        THEN excluded.last_sitemap_date
        ELSE list_sitemap_lists.last_sitemap_date END,
      last_sitemap_lastmod = CASE
        WHEN excluded.last_sitemap_lastmod IS NULL OR TRIM(excluded.last_sitemap_lastmod) = ''
          OR julianday(excluded.last_sitemap_lastmod) IS NULL
          THEN list_sitemap_lists.last_sitemap_lastmod
        WHEN julianday(list_sitemap_lists.last_sitemap_lastmod) IS NULL
          OR julianday(excluded.last_sitemap_lastmod) > julianday(list_sitemap_lists.last_sitemap_lastmod)
          THEN excluded.last_sitemap_lastmod
        ELSE list_sitemap_lists.last_sitemap_lastmod END
  `);
  const find = db.prepare('SELECT 1 FROM list_sitemap_lists WHERE list_id = ?');
  let batch: { listId: string; firstSitemapDate: string; lastSitemapDate: string; lastSitemapLastmod: string | null; isNew: boolean }[] = [];
  let total = 0;
  await readCsvGz(file, (headers, fields) => {
    const row = decodeListSitemapListRow(headers, fields);
    if (!row) return;
    total++;
    batch.push({
      listId: row.listId,
      firstSitemapDate: row.firstSitemapDate,
      lastSitemapDate: row.lastSitemapDate,
      lastSitemapLastmod: row.lastSitemapLastmod || null,
      isNew: !find.get(row.listId),
    });
    if (batch.length >= 20_000) { flush(); batch = []; }
  });
  flush();

  function flush(): void {
    const tx = db.transaction((rows: typeof batch) => {
      for (const p of rows) {
        upsert.run(p);
        if (p.isNew) counts.listSitemapListsInserted = (counts.listSitemapListsInserted || 0) + 1;
        else counts.listSitemapListsUpdated = (counts.listSitemapListsUpdated || 0) + 1;
      }
    });
    tx(batch);
  }
  return { total };
}

// ── list_books import (newer-sighting-wins membership ledger) ──────
// PK (list_id, book_id). first_seen keeps the EARLIEST observation and
// last_seen the LATEST. votes/score/position/reported_rank come only from a
// strictly newer last_seen; NULL imported metrics preserve the stored value.
// gone_at keeps the earliest confirmed absence; a strictly newer active row
// clears it (reappearance), while an older replay never resurrects or re-gones.
export interface ListBookImportRow {
  listId: string;
  bookId: string;
  firstSeen: string;
  lastSeen: string;
  goneAt?: string | null;
  votes?: number | null;
  score?: number | null;
  position?: number | null;
  reportedRank?: number | null;
}

export function decodeListBookRow(headers: string[], fields: (string | null)[]): ListBookImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const listId = get('list_id');
  const bookId = get('book_id');
  const firstSeen = get('first_seen');
  const lastSeen = get('last_seen');
  if (!listId || !bookId || !firstSeen || !lastSeen) return null;
  // Every comparison below is chronological; unusable stamps cannot merge.
  if (Number.isNaN(Date.parse(firstSeen)) || Number.isNaN(Date.parse(lastSeen))) return null;
  const goneAt = get('gone_at') || null;
  if (goneAt && Number.isNaN(Date.parse(goneAt))) return null;
  const num = (v: string | null): number | null => {
    if (v == null || v === '') return null;
    const n = parseInt(v, 10);
    return Number.isNaN(n) ? null : n;
  };
  return {
    listId,
    bookId,
    firstSeen,
    lastSeen,
    goneAt,
    votes: num(get('votes')),
    score: num(get('score')),
    position: num(get('position')),
    reportedRank: num(get('reported_rank')),
  };
}

export async function importListBooksFile(
  db: import('better-sqlite3').Database,
  file: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const upsert = db.prepare(`
    INSERT INTO list_books (list_id, book_id, first_seen, last_seen, gone_at, votes, score, position, reported_rank)
    VALUES (@listId, @bookId, @firstSeen, @lastSeen, @goneAt, @votes, @score, @position, @reportedRank)
    ON CONFLICT(list_id, book_id) DO UPDATE SET
      first_seen = CASE
        WHEN julianday(excluded.first_seen) IS NULL THEN list_books.first_seen
        WHEN julianday(list_books.first_seen) IS NULL
          OR julianday(excluded.first_seen) < julianday(list_books.first_seen)
        THEN excluded.first_seen
        ELSE list_books.first_seen END,
      last_seen = CASE
        WHEN julianday(excluded.last_seen) > julianday(list_books.last_seen)
        THEN excluded.last_seen
        ELSE list_books.last_seen END,
      gone_at = CASE
        WHEN julianday(excluded.last_seen) > julianday(list_books.last_seen) THEN
          CASE
            WHEN excluded.gone_at IS NULL THEN NULL
            WHEN list_books.gone_at IS NULL THEN excluded.gone_at
            WHEN julianday(excluded.gone_at) < julianday(list_books.gone_at) THEN excluded.gone_at
            ELSE list_books.gone_at
          END
        ELSE list_books.gone_at END,
      votes = CASE
        WHEN julianday(excluded.last_seen) > julianday(list_books.last_seen)
        THEN COALESCE(excluded.votes, list_books.votes)
        ELSE list_books.votes END,
      score = CASE
        WHEN julianday(excluded.last_seen) > julianday(list_books.last_seen)
        THEN COALESCE(excluded.score, list_books.score)
        ELSE list_books.score END,
      position = CASE
        WHEN julianday(excluded.last_seen) > julianday(list_books.last_seen)
        THEN COALESCE(excluded.position, list_books.position)
        ELSE list_books.position END,
      reported_rank = CASE
        WHEN julianday(excluded.last_seen) > julianday(list_books.last_seen)
        THEN COALESCE(excluded.reported_rank, list_books.reported_rank)
        ELSE list_books.reported_rank END
  `);
  const find = db.prepare('SELECT 1 FROM list_books WHERE list_id = ? AND book_id = ?');
  let batch: (ListBookImportRow & { isNew: boolean })[] = [];
  let total = 0;
  await readCsvGz(file, (headers, fields) => {
    const row = decodeListBookRow(headers, fields);
    if (!row) return;
    total++;
    batch.push({
      ...row,
      goneAt: row.goneAt ?? null,
      isNew: !find.get(row.listId, row.bookId),
    });
    if (batch.length >= 20_000) { flush(); batch = []; }
  });
  flush();

  function flush(): void {
    const tx = db.transaction((rows: typeof batch) => {
      for (const p of rows) {
        upsert.run(p);
        if (p.isNew) counts.listBooksInserted = (counts.listBooksInserted || 0) + 1;
        else counts.listBooksUpdated = (counts.listBooksUpdated || 0) + 1;
      }
    });
    tx(batch);
  }
  return { total };
}

// ── genre_tag_xref import ──────────────────────────────────────────
// PK (genre_name, tag_name). Insert when absent; when present, prefer the
// stronger kind so an 'exact' mapping is never downgraded to a weaker one.
export interface XrefImportRow {
  genreName: string;
  tagName: string;
  kind?: string;
}

export function decodeXrefRow(headers: string[], fields: (string | null)[]): XrefImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const genreName = get('genre_name');
  const tagName = get('tag_name');
  if (!genreName || !tagName) return null;
  return { genreName, tagName, kind: get('kind') ?? undefined };
}

export async function importXrefFile(
  db: import('better-sqlite3').Database,
  file: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const upsert = db.prepare(`
    INSERT INTO genre_tag_xref (genre_name, tag_name, kind)
    VALUES (@genreName, @tagName, @kind)
    ON CONFLICT(genre_name, tag_name) DO UPDATE SET
      kind=CASE
        WHEN genre_tag_xref.kind = 'exact' THEN genre_tag_xref.kind
        WHEN excluded.kind = 'exact' THEN 'exact'
        ELSE genre_tag_xref.kind END
  `);
  const find = db.prepare('SELECT * FROM genre_tag_xref WHERE genre_name = ? AND tag_name = ?');
  let batch: { genreName: string; tagName: string; kind: string | null; isNew: boolean }[] = [];
  let total = 0;
  await readCsvGz(file, (headers, fields) => {
    const row = decodeXrefRow(headers, fields);
    if (!row) return;
    total++;
    const existing = find.get(row.genreName, row.tagName) as any;
    batch.push({
      genreName: row.genreName,
      tagName: row.tagName,
      kind: row.kind || 'exact',
      isNew: !existing,
    });
    if (batch.length >= 20_000) { flush(); batch = []; }
  });
  flush();

  function flush(): void {
    const tx = db.transaction((rows: typeof batch) => {
      for (const p of rows) {
        upsert.run(p);
        if (p.isNew) counts.xrefInserted++;
        else counts.xrefUpdated++;
      }
    });
    tx(batch);
  }
  return { total };
}

// ── popular_by_date_book import (popular-by-date ranking snapshots) ──
// PK (page_key, book_id). Each row carries its own scraped_at, so rank/stats and
// the timestamp are newest-wins. Title and work_id are descriptive, so they are
// fill-blank-only (including the legacy 'Unknown Title' placeholder); an older
// incoming row never overwrites a fresher snapshot.
export interface PopularByDateImportRow {
  pageKey: string;
  bookId: string;
  rank?: number | null;
  title?: string;
  workId?: string;
  statsRatings?: number | null;
  statsReviews?: number | null;
  statsAvg?: number | null;
  scrapedAt?: string;
}

export function decodePopularByDateRow(headers: string[], fields: (string | null)[]): PopularByDateImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const pageKey = get('page_key');
  const bookId = get('book_id');
  if (!pageKey || !bookId) return null;
  return {
    pageKey,
    bookId,
    rank: toInt(get('rank')),
    title: get('title') ?? undefined,
    workId: get('work_id') ?? undefined,
    statsRatings: toInt(get('stats_ratings')),
    statsReviews: toInt(get('stats_reviews')),
    statsAvg: toFloat(get('stats_avg')),
    scrapedAt: get('scraped_at') ?? undefined,
  };
}

export async function importPopularByDateFile(
  db: import('better-sqlite3').Database,
  file: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const known = db.prepare('SELECT scraped_at FROM popular_by_date_book WHERE page_key = ? AND book_id = ?');
  const upsert = db.prepare(`
    INSERT INTO popular_by_date_book (page_key, book_id, rank, title, work_id, stats_ratings, stats_reviews, stats_avg, scraped_at)
    VALUES (@pageKey, @bookId, @rank, @title, @workId, @statsRatings, @statsReviews, @statsAvg, @scrapedAt)
    ON CONFLICT(page_key, book_id) DO UPDATE SET
      rank=excluded.rank,
      title=CASE WHEN title IS NULL OR LOWER(TRIM(title)) IN ('', 'unknown title') THEN excluded.title ELSE title END,
      work_id=CASE WHEN work_id IS NULL OR TRIM(work_id) = '' THEN excluded.work_id ELSE work_id END,
      stats_ratings=excluded.stats_ratings, stats_reviews=excluded.stats_reviews,
      stats_avg=excluded.stats_avg, scraped_at=excluded.scraped_at
  `);
  let total = 0;
  await readCsvGz(file, (headers, fields) => {
    const row = decodePopularByDateRow(headers, fields);
    if (!row) return;
    total++;
    const existing = known.get(row.pageKey, row.bookId) as { scraped_at: string } | undefined;
    if (existing && (!row.scrapedAt || existing.scraped_at >= row.scrapedAt)) {
      counts.popularByDateSkipped++;
      return;
    }
    upsert.run({
      pageKey: row.pageKey,
      bookId: row.bookId,
      rank: row.rank ?? null,
      title: row.title ?? null,
      workId: row.workId ?? null,
      statsRatings: row.statsRatings ?? null,
      statsReviews: row.statsReviews ?? null,
      statsAvg: row.statsAvg ?? null,
      scrapedAt: row.scrapedAt || new Date().toISOString(),
    });
    if (existing) counts.popularByDateUpdated++;
    else counts.popularByDateInserted++;
  });
  return { total };
}

// ── tag_tail_scrapes import (tag-recent-monitor progress) ──────────
// PK tag_name. The row is a snapshot of the latest scan of a tag's tail, so a
// newer last_scraped replaces the row wholesale; older rows are ignored.
// last_scraped is NOT NULL, so a row without it is skipped.
export interface TagTailImportRow {
  tagName: string;
  lastScraped?: string;
  lastPageSeen?: number | null;
  booksAdded?: number | null;
  authorsAdded?: number | null;
}

export function decodeTagTailRow(headers: string[], fields: (string | null)[]): TagTailImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const tagName = get('tag_name');
  const lastScraped = get('last_scraped');
  if (!tagName || !lastScraped) return null;
  return {
    tagName,
    lastScraped,
    lastPageSeen: toInt(get('last_page_seen')),
    booksAdded: toInt(get('books_added')),
    authorsAdded: toInt(get('authors_added')),
  };
}

export async function importTagTailsFile(
  db: import('better-sqlite3').Database,
  file: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const upsert = db.prepare(`
    INSERT INTO tag_tail_scrapes (tag_name, last_scraped, last_page_seen, books_added, authors_added)
    VALUES (@tagName, @lastScraped, @lastPageSeen, @booksAdded, @authorsAdded)
    ON CONFLICT(tag_name) DO UPDATE SET
      last_page_seen=CASE WHEN excluded.last_scraped > tag_tail_scrapes.last_scraped THEN excluded.last_page_seen ELSE tag_tail_scrapes.last_page_seen END,
      books_added=CASE WHEN excluded.last_scraped > tag_tail_scrapes.last_scraped THEN excluded.books_added ELSE tag_tail_scrapes.books_added END,
      authors_added=CASE WHEN excluded.last_scraped > tag_tail_scrapes.last_scraped THEN excluded.authors_added ELSE tag_tail_scrapes.authors_added END,
      last_scraped=CASE WHEN excluded.last_scraped > tag_tail_scrapes.last_scraped THEN excluded.last_scraped ELSE tag_tail_scrapes.last_scraped END
  `);
  const find = db.prepare('SELECT 1 FROM tag_tail_scrapes WHERE tag_name = ?');
  let batch: { tagName: string; lastScraped: string; lastPageSeen: number | null; booksAdded: number | null; authorsAdded: number | null; isNew: boolean }[] = [];
  let total = 0;
  await readCsvGz(file, (headers, fields) => {
    const row = decodeTagTailRow(headers, fields);
    if (!row) return;
    total++;
    batch.push({
      tagName: row.tagName,
      lastScraped: row.lastScraped!,
      lastPageSeen: row.lastPageSeen ?? null,
      booksAdded: row.booksAdded ?? null,
      authorsAdded: row.authorsAdded ?? null,
      isNew: !find.get(row.tagName),
    });
    if (batch.length >= 20_000) { flush(); batch = []; }
  });
  flush();

  function flush(): void {
    const tx = db.transaction((rows: typeof batch) => {
      for (const p of rows) {
        upsert.run(p);
        if (p.isNew) counts.tagTailsInserted++;
        else counts.tagTailsUpdated++;
      }
    });
    tx(batch);
  }
  return { total };
}

// ── tag_tail_monitor_state import (single in-flight run row) ───────
// PK id. Keep the row with the newer run_started_at (with its run_completed).
export interface TagTailStateImportRow {
  id: string;
  runStartedAt?: string;
  runCompleted?: number | null;
}

export function decodeTagTailStateRow(headers: string[], fields: (string | null)[]): TagTailStateImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const id = get('id');
  const runStartedAt = get('run_started_at');
  if (!id || !runStartedAt) return null;
  return { id, runStartedAt, runCompleted: toInt(get('run_completed')) };
}

export async function importTagTailStateFile(
  db: import('better-sqlite3').Database,
  file: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const upsert = db.prepare(`
    INSERT INTO tag_tail_monitor_state (id, run_started_at, run_completed)
    VALUES (@id, @runStartedAt, COALESCE(@runCompleted, 0))
    ON CONFLICT(id) DO UPDATE SET
      run_completed=CASE WHEN excluded.run_started_at > tag_tail_monitor_state.run_started_at THEN excluded.run_completed ELSE tag_tail_monitor_state.run_completed END,
      run_started_at=CASE WHEN excluded.run_started_at > tag_tail_monitor_state.run_started_at THEN excluded.run_started_at ELSE tag_tail_monitor_state.run_started_at END
  `);
  const find = db.prepare('SELECT 1 FROM tag_tail_monitor_state WHERE id = ?');
  let total = 0;
  await readCsvGz(file, (headers, fields) => {
    const row = decodeTagTailStateRow(headers, fields);
    if (!row) return;
    total++;
    const existing = find.get(row.id);
    upsert.run({ id: row.id, runStartedAt: row.runStartedAt!, runCompleted: row.runCompleted ?? 0 });
    if (existing) counts.tagTailStateUpdated++;
    else counts.tagTailStateInserted++;
  });
  return { total };
}

// Fill-blank-only for authors (status fields like last_seen are always updated).
export interface ExistingAuthor {
  id?: string; slug?: string; lastSeen?: string; firstSeen?: string; averageRating?: number | null; numRatings?: number | null;
  numReviews?: number | null; numShelves?: number | null; catalogPages?: number | null; ratingsRate?: number | null; source?: string;
}
export function mergeAuthor(existing: ExistingAuthor | undefined, inc: AuthorImportRow): ExistingAuthor {
  const pickStr = (e: string | undefined, i: string | undefined, fb: string) => !isBlank(e) ? e! : (!isBlank(i) ? i! : fb);
  const pickNum2 = (e: number | null | undefined, i: number | null | undefined) => goodNum(e) ? e! : (goodNum(i) ? i! : null);
  return {
    id: pickStr(existing?.id, inc.id, ''),
    slug: pickStr(existing?.slug, inc.slug, ''),
    lastSeen: !isBlank(inc.lastSeen) ? inc.lastSeen! : (existing?.lastSeen ?? ''),
    firstSeen: !isBlank(inc.firstSeen) ? inc.firstSeen! : (existing?.firstSeen ?? undefined),
    averageRating: pickNum2(existing?.averageRating ?? null, inc.averageRating ?? null),
    numRatings: pickNum2(existing?.numRatings ?? null, inc.numRatings ?? null),
    numReviews: pickNum2(existing?.numReviews ?? null, inc.numReviews ?? null),
    numShelves: pickNum2(existing?.numShelves ?? null, inc.numShelves ?? null),
    catalogPages: pickNum2(existing?.catalogPages ?? null, inc.catalogPages ?? null),
    ratingsRate: pickNum2(existing?.ratingsRate ?? null, inc.ratingsRate ?? null),
    source: pickStr(existing?.source, inc.source, ''),
  };
}

export interface ImportOptions {
  booksFile?: string;
  authorsFile?: string;
  tagBooksFile?: string;
  genresFile?: string;
  xrefFile?: string;
  bookPageFile?: string;
  tagStatsFile?: string;
  shelfTagDirectoryFile?: string;
  listsFile?: string;
  listTagsFile?: string;
  authorSlugsFile?: string;
  listTagWalkHistoryFile?: string;
  listMetaFile?: string;
  listBooksFile?: string;
  listSitemapListsFile?: string;
  popularByDateFile?: string;
  tagTailsFile?: string;
  tagTailStateFile?: string;
  ratingPolicy?: 'keep' | 'update';
}
export async function importData(
  db: import('better-sqlite3').Database,
  options: ImportOptions
): Promise<ImportCounts> {
  if (!options.booksFile && !options.authorsFile && !options.tagBooksFile && !options.genresFile && !options.xrefFile && !options.bookPageFile && !options.tagStatsFile && !options.shelfTagDirectoryFile && !options.listsFile && !options.listTagsFile && !options.authorSlugsFile && !options.listTagWalkHistoryFile && !options.listMetaFile && !options.listBooksFile && !options.listSitemapListsFile && !options.popularByDateFile && !options.tagTailsFile && !options.tagTailStateFile) {
    throw new Error('Provide at least one of --books, --authors, --tagBooks, --genres, --xref, --bookPage, --tagStats, --shelfTagDirectory, --lists, --listTags, --authorSlugs, --listTagWalkHistory, --listMeta, --listBooks, --listSitemapLists, --popularByDate, --tagTails, or --tagTailState file paths.');
  }
  const counts: ImportCounts = {
    booksInserted: 0, booksUpdated: 0, booksSkipped: 0,
    authorsInserted: 0, authorsUpdated: 0, authorsSkipped: 0,
    tagBooksInserted: 0, tagBooksUpdated: 0,
    genresInserted: 0, genresUpdated: 0,
    xrefInserted: 0, xrefUpdated: 0,
    bookPagesInserted: 0, bookPagesUpdated: 0, bookPagesSkipped: 0,
    tagStatsInserted: 0, tagStatsUpdated: 0,
    shelfTagDirectoryInserted: 0, shelfTagDirectoryUpdated: 0,
    listsInserted: 0, listsUpdated: 0, listsSeenIdsDropped: 0,
    listTagsInserted: 0, listTagsUpdated: 0,
    authorSlugsInserted: 0, authorSlugsUpdated: 0,
    listTagWalkHistoryInserted: 0, listTagWalkHistoryUpdated: 0,
    listMetaInserted: 0, listMetaUpdated: 0,
    listBooksInserted: 0, listBooksUpdated: 0,
    listSitemapListsInserted: 0, listSitemapListsUpdated: 0,
    popularByDateInserted: 0, popularByDateUpdated: 0, popularByDateSkipped: 0,
    tagTailsInserted: 0, tagTailsUpdated: 0,
    tagTailStateInserted: 0, tagTailStateUpdated: 0,
  };
  const policy = options.ratingPolicy === 'update' ? 'update' : 'keep';
  if (options.booksFile) await importBooksFile(db, options.booksFile, counts, policy);
  if (options.authorsFile) await importAuthorsFile(db, options.authorsFile, counts);
  if (options.tagBooksFile) await importTagBooksFile(db, options.tagBooksFile, counts);
  if (options.genresFile) await importGenresFile(db, options.genresFile, counts);
  if (options.xrefFile) await importXrefFile(db, options.xrefFile, counts);
  if (options.bookPageFile) await importBookPagesFile(db, options.bookPageFile, counts);
  if (options.tagStatsFile) await importTagStatsFile(db, options.tagStatsFile, counts);
  if (options.shelfTagDirectoryFile) await importShelfTagDirectoryFile(db, options.shelfTagDirectoryFile, counts);
  if (options.listsFile) await importListsFile(db, options.listsFile, counts);
  if (options.listTagsFile) await importListTagsFile(db, options.listTagsFile, counts);
  if (options.authorSlugsFile) await importAuthorSlugsFile(db, options.authorSlugsFile, counts);
  if (options.listTagWalkHistoryFile) await importListTagWalkHistoryFile(db, options.listTagWalkHistoryFile, counts);
  if (options.listMetaFile) await importListMetaFile(db, options.listMetaFile, counts);
  if (options.listBooksFile) await importListBooksFile(db, options.listBooksFile, counts);
  if (options.listSitemapListsFile) await importListSitemapListsFile(db, options.listSitemapListsFile, counts);
  if (options.popularByDateFile) await importPopularByDateFile(db, options.popularByDateFile, counts);
  if (options.tagTailsFile) await importTagTailsFile(db, options.tagTailsFile, counts);
  if (options.tagTailStateFile) await importTagTailStateFile(db, options.tagTailStateFile, counts);
  return counts;
}

export function printImportResult(counts: ImportCounts, ratingPolicy: 'keep' | 'update' = 'keep'): void {
  console.log(chalk.cyan.bold('\n📥 Import complete:'));
  console.log(chalk.white(`  books:       ${counts.booksInserted} inserted, ${counts.booksUpdated} updated`));
  console.log(chalk.white(`  authors:     ${counts.authorsInserted} inserted, ${counts.authorsUpdated} updated`));
  console.log(chalk.white(`  tag_books:   ${counts.tagBooksInserted} inserted, ${counts.tagBooksUpdated} updated`));
  console.log(chalk.white(`  genres:      ${counts.genresInserted} inserted, ${counts.genresUpdated} updated`));
  console.log(chalk.white(`  xref:        ${counts.xrefInserted} inserted, ${counts.xrefUpdated} updated`));
  console.log(chalk.white(`  book_page:   ${counts.bookPagesInserted} inserted, ${counts.bookPagesUpdated} updated, ${counts.bookPagesSkipped} skipped (older scrape; nonblank facts preserved)`));
  console.log(chalk.white(`  tag_stats:   ${counts.tagStatsInserted} inserted, ${counts.tagStatsUpdated} updated`));
  console.log(chalk.white(`  shelf_dir:   ${counts.shelfTagDirectoryInserted ?? 0} inserted, ${counts.shelfTagDirectoryUpdated ?? 0} updated`));
  const droppedSeenIds = counts.listsSeenIdsDropped ?? 0;
  console.log(chalk.white(`  lists:       ${counts.listsInserted} inserted, ${counts.listsUpdated} updated` +
    (droppedSeenIds ? chalk.yellow(` (${droppedSeenIds.toLocaleString()} seen ids dropped at the 200,000-id cap)`) : '')));
  console.log(chalk.white(`  list_tags:   ${(counts as any).listTagsInserted || 0} inserted, ${(counts as any).listTagsUpdated || 0} updated`));
  console.log(chalk.white(`  auth_slugs:  ${(counts as any).authorSlugsInserted || 0} inserted, ${(counts as any).authorSlugsUpdated || 0} updated`));
  console.log(chalk.white(`  walk_hist:   ${(counts as any).listTagWalkHistoryInserted || 0} inserted, ${(counts as any).listTagWalkHistoryUpdated || 0} updated`));
  console.log(chalk.white(`  list_meta:   ${(counts as any).listMetaInserted || 0} inserted, ${(counts as any).listMetaUpdated || 0} updated`));
  console.log(chalk.white(`  list_books:  ${counts.listBooksInserted ?? 0} inserted, ${counts.listBooksUpdated ?? 0} updated (newer sighting wins; first gone_at kept)`));
  console.log(chalk.white(`  sitemaps:    ${counts.listSitemapListsInserted ?? 0} inserted, ${counts.listSitemapListsUpdated ?? 0} updated (earliest first / latest last / newest lastmod)`));
  console.log(chalk.white(`  pop_by_date: ${counts.popularByDateInserted} inserted, ${counts.popularByDateUpdated} updated, ${counts.popularByDateSkipped} skipped (older scrape)`));
  console.log(chalk.white(`  tag_tails:   ${counts.tagTailsInserted} inserted, ${counts.tagTailsUpdated} updated`));
  console.log(chalk.white(`  tag_state:   ${counts.tagTailStateInserted} inserted, ${counts.tagTailStateUpdated} updated`));
  console.log(chalk.gray(`  avgRating policy: ${ratingPolicy === 'update' ? 'update (overwrite)' : 'keep (fill-blank-only)'}`));
}

// ── list_tags import (the ONE unified list↔tag xref) ──────────────
// PK (list_id, tag_name). first_seen is never re-stamped; last_seen is refreshed
// when a newer export contains the pair. from_sidebar/from_directory provenance
// is PRESERVED: a row learned from a list's own sidebar keeps from_sidebar=1, a
// row learned from a Listopia directory walk (list-tag-walk / walk-list-tag)
// keeps from_directory=1, and a row carrying both stays both — so a rebuilt DB
// still knows which route taught each association (listTagStats /
// listTagBackfill / walkNextTag rely on it).
export interface ListTagImportRow {
  listId: string;
  tagName: string;
  firstSeen?: string;
  lastSeen?: string;
  fromSidebar?: number | null;
  fromDirectory?: number | null;
}

export function decodeListTagRow(headers: string[], fields: (string | null)[]): ListTagImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const listId = get('list_id');
  const tagName = get('tag_name');
  if (!listId || !tagName) return null;
  return {
    listId,
    tagName,
    firstSeen: get('first_seen') ?? undefined,
    lastSeen: get('last_seen') ?? undefined,
    fromSidebar: toInt(get('from_sidebar')),
    fromDirectory: toInt(get('from_directory')),
  };
}

export async function importListTagsFile(
  db: import('better-sqlite3').Database,
  file: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const upsert = db.prepare(`
    INSERT INTO list_tags (list_id, tag_name, first_seen, last_seen, from_sidebar, from_directory)
    VALUES (@listId, @tagName, @firstSeen, @lastSeen, @fromSidebar, @fromDirectory)
    ON CONFLICT(list_id, tag_name) DO UPDATE SET
      first_seen = CASE WHEN list_tags.first_seen IS NULL OR list_tags.first_seen = '' THEN excluded.first_seen ELSE list_tags.first_seen END,
      last_seen = CASE WHEN excluded.last_seen IS NULL OR excluded.last_seen = '' THEN list_tags.last_seen ELSE excluded.last_seen END,
      -- Provenance ORs in: a row that was learned from either route (or both)
      -- keeps every flag it ever had; reconcile never "unsets" a learned source.
      from_sidebar = CASE WHEN excluded.from_sidebar = 1 THEN 1 ELSE list_tags.from_sidebar END,
      from_directory = CASE WHEN excluded.from_directory = 1 THEN 1 ELSE list_tags.from_directory END
  `);
  const find = db.prepare('SELECT * FROM list_tags WHERE list_id = ? AND tag_name = ?');
  let batch: { listId: string; tagName: string; firstSeen: string; lastSeen: string; fromSidebar: number; fromDirectory: number; isNew: boolean }[] = [];
  let total = 0;
  await readCsvGz(file, (headers, fields) => {
    const row = decodeListTagRow(headers, fields);
    if (!row) return;
    total++;
    const existing = find.get(row.listId, row.tagName.toLowerCase()) as any;
    const now = new Date().toISOString();
    batch.push({
      listId: row.listId,
      tagName: row.tagName.toLowerCase(),
      firstSeen: row.firstSeen || existing?.first_seen || now,
      lastSeen: row.lastSeen || now,
      fromSidebar: row.fromSidebar === 1 ? 1 : 0,
      fromDirectory: row.fromDirectory === 1 ? 1 : 0,
      isNew: !existing,
    });
    if (batch.length >= 20_000) { flush(); batch = []; }
  });
  flush();

  function flush(): void {
    const tx = db.transaction((rows: typeof batch) => {
      for (const p of rows) {
        upsert.run(p);
        if (p.isNew) (counts as any).listTagsInserted = ((counts as any).listTagsInserted || 0) + 1;
        else (counts as any).listTagsUpdated = ((counts as any).listTagsUpdated || 0) + 1;
      }
    });
    tx(batch);
  }
  return { total };
}

// ── list_tag_walk_history import (the "did I walk this tag?" table) ──
// PK tag_name, lowercased at the write boundary (Goodreads treats
// /show_tag/Dutch and /show_tag/dutch as the same tag). Merge policy matches
// reconcileListTagsXref's legacy seeding: first_walked keeps the EARLIER,
// last_walked the LATER of the two sides (a re-import never moves history
// backwards), num_walks keeps the LARGER count, and num_lists takes the larger
// known enumeration, preserving NULL (membership unknown) unless one side has a
// real count. Without this importer a restore lost which tags were walked, so
// ./walkNextTag would re-walk every tag on a rebuilt DB.
export interface ListTagWalkHistoryImportRow {
  tagName: string;
  firstWalked?: string;
  lastWalked?: string;
  numWalks?: number | null;
  numLists?: number | null;
}

export function decodeListTagWalkHistoryRow(headers: string[], fields: (string | null)[]): ListTagWalkHistoryImportRow | null {
  const get = (name: string) => {
    const ix = headers.indexOf(name);
    return ix >= 0 ? fields[ix] : null;
  };
  const tagName = get('tag_name');
  if (!tagName) return null;
  return {
    tagName,
    firstWalked: get('first_walked') ?? undefined,
    lastWalked: get('last_walked') ?? undefined,
    numWalks: toInt(get('num_walks')),
    numLists: toInt(get('num_lists')),
  };
}

export async function importListTagWalkHistoryFile(
  db: import('better-sqlite3').Database,
  file: string,
  counts: ImportCounts
): Promise<{ total: number }> {
  const upsert = db.prepare(`
    INSERT INTO list_tag_walk_history (tag_name, first_walked, last_walked, num_walks, num_lists)
    VALUES (@tagName, @firstWalked, @lastWalked, @numWalks, @numLists)
    ON CONFLICT(tag_name) DO UPDATE SET
      first_walked=CASE
        WHEN excluded.first_walked IS NULL OR excluded.first_walked = '' THEN list_tag_walk_history.first_walked
        WHEN list_tag_walk_history.first_walked IS NULL OR list_tag_walk_history.first_walked > excluded.first_walked THEN excluded.first_walked
        ELSE list_tag_walk_history.first_walked END,
      last_walked=CASE
        WHEN excluded.last_walked IS NULL OR excluded.last_walked = '' THEN list_tag_walk_history.last_walked
        WHEN list_tag_walk_history.last_walked IS NULL OR list_tag_walk_history.last_walked < excluded.last_walked THEN excluded.last_walked
        ELSE list_tag_walk_history.last_walked END,
      num_walks=MAX(COALESCE(list_tag_walk_history.num_walks, 0), COALESCE(excluded.num_walks, 0)),
      num_lists=CASE
        WHEN excluded.num_lists IS NULL THEN list_tag_walk_history.num_lists
        WHEN list_tag_walk_history.num_lists IS NULL THEN excluded.num_lists
        ELSE MAX(list_tag_walk_history.num_lists, excluded.num_lists)
      END
  `);
  const find = db.prepare('SELECT 1 FROM list_tag_walk_history WHERE tag_name = ?');
  let batch: { tagName: string; firstWalked: string; lastWalked: string; numWalks: number | null; numLists: number | null; isNew: boolean }[] = [];
  let total = 0;
  await readCsvGz(file, (headers, fields) => {
    const row = decodeListTagWalkHistoryRow(headers, fields);
    if (!row) return;
    total++;
    const existing = find.get(row.tagName.toLowerCase());
    batch.push({
      tagName: row.tagName.toLowerCase(),
      firstWalked: row.firstWalked || new Date().toISOString(),
      lastWalked: row.lastWalked || new Date().toISOString(),
      numWalks: row.numWalks ?? null,
      numLists: row.numLists ?? null,
      isNew: !existing,
    });
    if (batch.length >= 20_000) { flush(); batch = []; }
  });
  flush();

  function flush(): void {
    const tx = db.transaction((rows: typeof batch) => {
      for (const p of rows) {
        upsert.run(p);
        if (p.isNew) (counts as any).listTagWalkHistoryInserted = ((counts as any).listTagWalkHistoryInserted || 0) + 1;
        else (counts as any).listTagWalkHistoryUpdated = ((counts as any).listTagWalkHistoryUpdated || 0) + 1;
      }
    });
    tx(batch);
  }
  return { total };
}
