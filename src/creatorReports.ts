import fs from 'node:fs';
import path from 'node:path';
import chalk from 'chalk';
import { loadLibraryExportCache, type LibraryExport } from './libraryExport.ts';
import { normalizeAuthor, normalizeTitle } from './utils.ts';
import { runLifeInBooks, type LifeInBooksOptions } from './lifeInBooks.ts';
import { runYearInBooks, type YearInBooksOptions } from './yearInBooks.ts';

// Personal reading summaries are published as static pages, but they are not
// part of the dataset navigation: the only link to them lives on creator.html.

export const YEAR_IN_BOOKS_YEAR = '2026';

export type YearInBooksRunner = (options: YearInBooksOptions) => Promise<void>;

export interface CreatorReportLink {
  id: string;
  title: string;
  href: string;
  description: string;
}

export const PERSONAL_UNREVIEWED_MOST_LISTS_REPORT: CreatorReportLink = {
  id: 'creator/unreviewed-most-lists-1000-plus-ratings',
  title: 'My Unreviewed Books on Most Lists (1k+ Ratings)',
  href: 'unreviewed-most-lists-1000-plus-ratings.html',
  description:
    'A personal copy of the 1,000+ ratings Most Lists report with books I have reviewed removed, using review text from my downloaded Goodreads library export.',
};

export const CREATOR_REPORTS: CreatorReportLink[] = [
  {
    id: 'creator/life-in-books',
    title: 'Life in Books',
    href: 'life-in-books.html',
    description:
      'Mitchell Friedman’s lifetime Goodreads reading summary: pages, ratings, year-by-year totals, distributions, favorite authors, tags, publishers, and bookshelves.',
  },
  {
    id: `creator/year-in-books-${YEAR_IN_BOOKS_YEAR}`,
    title: `Year in Books — ${YEAR_IN_BOOKS_YEAR}`,
    href: `year-in-books-${YEAR_IN_BOOKS_YEAR}.html`,
    description:
      `Mitchell Friedman’s ${YEAR_IN_BOOKS_YEAR} Goodreads reading summary: pages, ratings, distributions, favorite authors, tags, publishers, and bookshelves. Combines the downloaded library export with recent reads synced from Goodreads.`,
  },
  PERSONAL_UNREVIEWED_MOST_LISTS_REPORT,
];

export function creatorReportsAvailable(): boolean {
  return fs.existsSync(path.join(process.cwd(), 'libraryExportCache.json'));
}

// Only entries with written review text count. Goodreads uses different edition
// ids for the same book in the export and in Listopia, so match by id first and
// then by normalized title/author. The export's own reviewedById set is broader
// (read shelf / date read without a review), so build fresh keys from entries.
export interface PersonalReviewFilter {
  reviewedById: ReadonlySet<string>;
  reviewedByTitleAuthor: ReadonlySet<string>;
}

const EMPTY_PERSONAL_REVIEW_FILTER: PersonalReviewFilter = {
  reviewedById: new Set<string>(),
  reviewedByTitleAuthor: new Set<string>(),
};

export function personalReviewFilterFromLibrary(library: LibraryExport | null): PersonalReviewFilter {
  if (!library) return EMPTY_PERSONAL_REVIEW_FILTER;
  const reviewedById = new Set<string>();
  const reviewedByTitleAuthor = new Set<string>();
  for (const entry of library.entries) {
    if (!entry.hasReview) continue;
    if (entry.id) reviewedById.add(entry.id);
    if (entry.title && entry.author) {
      reviewedByTitleAuthor.add(`${normalizeTitle(entry.title)}|${normalizeAuthor(entry.author)}`);
    }
  }
  return { reviewedById, reviewedByTitleAuthor };
}

export async function loadPersonalReviewFilter(
  loader: () => Promise<LibraryExport | null> = loadLibraryExportCache,
): Promise<PersonalReviewFilter> {
  return personalReviewFilterFromLibrary(await loader());
}

export function isBookReviewedInPersonalList<T extends { bookId: string; title: string; author: string }>(
  row: T,
  filter: PersonalReviewFilter,
): boolean {
  if (filter.reviewedById.has(row.bookId)) return true;
  if (!row.title || !row.author) return false;
  return filter.reviewedByTitleAuthor.has(`${normalizeTitle(row.title)}|${normalizeAuthor(row.author)}`);
}

export function filterUnreviewedBooks<T extends { bookId: string; title: string; author: string }>(
  rows: readonly T[],
  filter: PersonalReviewFilter,
): T[] {
  return rows.filter((row) => !isBookReviewedInPersonalList(row, filter));
}

export function renderPersonalListExclusionIntro(originalCount: number, removedCount: number): string {
  const format = (value: number): string => value.toLocaleString('en-US');
  const remaining = Math.max(0, originalCount - removedCount);
  const bookWord = removedCount === 1 ? 'book' : 'books';
  return `<p>This is a personal copy of <a href="books/most-lists-1000-plus-ratings.html">Books — Most Lists (1,000+ ratings)</a>: ${format(removedCount)} ${bookWord} I have posted a review for ${removedCount === 1 ? 'was' : 'were'} removed, leaving ${format(remaining)}. Only written reviews in my downloaded Goodreads library export count — a star rating or read entry without review text does not. Normalized title and author are used as a fallback, so a reviewed book is removed even when Goodreads lists it under a different edition id.</p>`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;]*m/g, '');
}

export function renderCapturedReport(lines: readonly string[]): string {
  const normalized = lines
    .flatMap((line) => stripAnsi(String(line)).split('\n'))
    .map((line) => line.replace(/\s+$/, ''));
  while (normalized.length > 0 && normalized[0].trim() === '') normalized.shift();
  while (normalized.length > 0 && normalized[normalized.length - 1].trim() === '') normalized.pop();
  return `<pre class="text-report">${escapeHtml(normalized.join('\n'))}</pre>`;
}

async function captureTextReport(render: () => Promise<void>): Promise<string> {
  const originalLog = console.log;
  const originalLevel = chalk.level;
  const lines: string[] = [];
  chalk.level = 0;
  console.log = (...args: unknown[]): void => {
    lines.push(args.map((arg) => (arg instanceof Error ? arg.stack ?? arg.message : String(arg))).join(' '));
  };
  try {
    await render();
  } finally {
    console.log = originalLog;
    chalk.level = originalLevel;
  }
  return renderCapturedReport(lines);
}

export function renderLifeInBooksReport(
  run: (options?: LifeInBooksOptions) => Promise<void> = runLifeInBooks,
): Promise<string> {
  return captureTextReport(() => run({ live: true }));
}

// Live catch-up is only meaningful for the current year. The static publisher
// passes a runner so tests can verify the options without hitting Goodreads.
export function shouldSyncLiveForYear(year: string, now: Date = new Date()): boolean {
  return /^\d{4}$/.test(year) && Number(year) === now.getFullYear();
}

export function renderYearInBooksReport(
  year: string = YEAR_IN_BOOKS_YEAR,
  run: YearInBooksRunner = runYearInBooks,
  now: Date = new Date(),
): Promise<string> {
  return captureTextReport(() => run({ year, live: shouldSyncLiveForYear(year, now) }));
}
