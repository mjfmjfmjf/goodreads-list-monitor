import { createGzip } from 'node:zlib';
import { createWriteStream } from 'node:fs';
import { statSync } from 'node:fs';
import path from 'path';
import chalk from 'chalk';

// Sanitized CSV+gzip export of the shareable library-data tables (books,
// authors, author_slugs, tag_books, genres, genre_tag_xref, list_tags,
// list_tag_walk_history, list_books, list_meta, book_page, tag_stats, shelf_tag_directory,
// lists, list_sitemap_lists, popular_by_date_book, tag_tail_scrapes,
// tag_tail_monitor_state).
// Deliberately EXCLUDES config (live session cookies / userId), browser_scrape
// and author_scrape_failures (operational scrape checkpoints), list_scrapes and
// list_walk (crawl bookkeeping), the list-snapshot/check ledgers
// (list_sitemap_snapshots, list_checks, list_check_events), and the legacy
// list_tag_walks (superseded by
// list_tags.from_directory, destined for removal). Not network-bound; reads
// directly from the local DB and streams to disk so the ~4M-row books table
// doesn't inflate memory.

// Ordered list of tables to export; the order is the display/reporting order.
// list_tag_walks is deliberately NOT here: it is the legacy per-(tag,list)
// walk-membership table, kept only for crawlers started before the list_tags
// unification, and it is being dropped — exporting it would produce a file with
// no importer. list_tags carries the unified xref; list_tag_walk_history carries
// the walk history (both exported and imported).
export const EXPORT_TABLES = ['books', 'authors', 'author_slugs', 'tag_books', 'genres', 'genre_tag_xref', 'list_tags', 'list_tag_walk_history', 'list_books', 'list_meta', 'book_page', 'tag_stats', 'shelf_tag_directory', 'lists', 'list_sitemap_lists', 'popular_by_date_book', 'tag_tail_scrapes', 'tag_tail_monitor_state'] as const;

// While exporting a large table (books is 11M+ rows), emit a live row-count
// tick every N rows so a multi-minute export doesn't look hung.
const EXPORT_PROGRESS_EVERY = 500_000;

// App tables intentionally kept out of the sanitized export: config holds live
// session cookies/userId; the rest are operational scrape checkpoints and crawl
// bookkeeping. Declared so a test can assert every table in the schema is either
// exported or explicitly excluded — a new table then can't silently go missing.
export const EXCLUDED_TABLES = [
  'config',
  'author_scrape_failures',
  'browser_scrape',
  'list_scrapes',
  'list_walk',
  // /work/shelves/<workId> freshness checkpoint + work-level shelf xref (operational, not shared data).
  'work_shelf_scrapes',
  'work_tag_books',
  // Legacy per-(tag,list) walk membership, superseded by list_tags.from_directory
  // and due to be dropped once pre-unification crawlers exit. Only written by
  // those old crawlers; never exported (a receiver can't import it).
  'list_tag_walks',
  'author_sitemap_files',
  'author_sitemap_candidates',
  'list_sitemap_files',
  // Per-snapshot progress and per-list check outcomes/events are operational
  // crawl state; only the report-facing list_sitemap_lists ledger is shared.
  'list_sitemap_snapshots',
  'list_checks',
  'list_check_events',
  'authors_old_20261003',
  'emrys_09_04_books',
  'emrys_09_04_tags',
  'emrys_books',
  'emrys_tags',
] as const;

function pickle(value: unknown): string {
  if (value == null) return '';
  // Handle JSON-ish columns (genres, tags) that are stored as strings here.
  return String(value);
}

// Escape a single CSV field per RFC 4180: quote when it contains a comma,
// double-quote, or newline; double any embedded double-quotes.
function csvField(value: unknown): string {
  const s = pickle(value);
  if (/[",\n\r]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function toCsvLine(values: unknown[]): string {
  return values.map(csvField).join(',') + '\n';
}

function timestamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export interface ExportFile {
  table: string;
  path: string;
  count: number;
  elapsedMs: number;
}

export interface ExportBatchResult {
  files: ExportFile[];
  booksFile: string;
  authorsFile: string;
  bookCount: number;
  authorCount: number;
}

// Write one table to `<basename>_<table>_<ts>.csv.gz` and resolve with its path,
// row count, and elapsed time once the gzip+file write has fully flushed to disk.
// When verbose, logs the table being exported and a row-count tick every
// EXPORT_PROGRESS_EVERY rows so a long export is visibly progressing.
function exportTable(
  db: import('better-sqlite3').Database,
  table: string,
  outDir: string,
  basename: string,
  ts: string,
  verbose: boolean
): Promise<{ path: string; count: number; elapsedMs: number }> {
  const started = Date.now();
  const cols = (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map(c => c.name);
  const fileName = `${basename}_${table}_${ts}.csv.gz`;
  const dest = path.join(outDir, fileName);

  const gzip = createGzip();
  const out = createWriteStream(dest);
  gzip.pipe(out);

  if (verbose) console.log(chalk.cyan(`  ⏳ ${table}…`));
  let count = 0;
  gzip.write(toCsvLine(cols)); // header first
  for (const row of db.prepare(`SELECT * FROM ${table}`).iterate() as IterableIterator<Record<string, unknown>>) {
    gzip.write(toCsvLine(cols.map(c => row[c])));
    count++;
    if (verbose && count % EXPORT_PROGRESS_EVERY === 0) {
      console.log(chalk.gray(`     … ${count.toLocaleString('en-US')} rows`));
    }
  }

  return new Promise((resolve, reject) => {
    out.on('error', reject);
    gzip.on('error', reject);
    gzip.end();
    out.on('finish', () => resolve({ path: dest, count, elapsedMs: Date.now() - started }));
  });
}

export async function exportBooksAndAuthors(
  db: import('better-sqlite3').Database,
  options: { basename: string; outDir?: string; verbose?: boolean }
): Promise<ExportBatchResult> {
  const { basename, outDir = process.cwd(), verbose = false } = options;
  if (!basename || !/^[A-Za-z0-9._-]+$/.test(basename)) {
    throw new Error('basename (identifier) must be non-empty and use only letters, digits, ".", "_", or "-".');
  }
  const ts = timestamp();
  if (verbose) console.log(chalk.cyan.bold(`\n📦 Sanitized export → ${outDir}`));
  const files: ExportFile[] = [];
  for (const table of EXPORT_TABLES) {
    files.push({ table, ...(await exportTable(db, table, outDir, basename, ts, verbose)) });
  }
  const books = files.find(f => f.table === 'books')!;
  const authors = files.find(f => f.table === 'authors')!;
  return {
    files,
    booksFile: books.path,
    authorsFile: authors.path,
    bookCount: books.count,
    authorCount: authors.count,
  };
}

export function fmtBytes(b: number): string {
  if (b >= 1024 * 1024 * 1024) return (b / 1073741824).toFixed(2) + ' GB';
  if (b >= 1024 * 1024) return (b / 1048576).toFixed(1) + ' MB';
  if (b >= 1024) return (b / 1024).toFixed(1) + ' KB';
  return b + ' B';
}

export function printExportResult(r: ExportBatchResult, outDir: string): void {
  console.log(chalk.cyan.bold('\n📦 Sanitized export written to:'));
  console.log(chalk.gray(outDir));
  for (const f of r.files) {
    const bytes = statSync(f.path).size;
    const secs = (f.elapsedMs / 1000).toFixed(1);
    console.log(chalk.white(`  ${path.basename(f.path)}   ${f.count.toLocaleString('en-US')} rows   ${fmtBytes(bytes)}   ${secs}s`));
  }
  console.log(chalk.gray('   (config with session cookies, and the operational checkpoints author_scrape_failures / browser_scrape / list_scrapes / list_walk / list_sitemap_snapshots / list_checks / list_check_events, intentionally excluded)'));
}
