import chalk from 'chalk';
import { getLibrary, readAll } from './library.ts';
import { getBook, loadConfig } from './storage.ts';
import type { BookCache } from './storage.ts';
import {
  DIVIDER,
  Section,
  SectionContext,
  renderSections,
  renderStats,
  renderRatings,
  renderDistribution,
  renderFavoriteAuthors,
  renderPublishers,
  renderBookshelves,
  renderTags,
  parseRating,
  readingDays,
  mergeLiveReads
} from './yearInBooks.ts';
import { LibraryEntry, LibraryExport } from './libraryExport.ts';
import { fetchLiveAllReads, maybeSyncLiveReads } from './reviewListSync.ts';

export interface LifeInBooksOptions {
  export?: string;
  library?: string;
  requireReviews?: boolean;
  vote?: boolean;
  voteBooks?: string;
  userId?: string;
  maxPages?: string | number;
  // Catch up reads made since the cached CSV export (current year only).
  live?: boolean;
}

function renderLifeStats(ctx: SectionContext): string[] {
  const lines = renderStats(ctx.entries);
  const dated = ctx.entries
    .filter(e => /^\d{4}\//.test(e.dateRead))
    .sort((a, b) => a.dateRead.localeCompare(b.dateRead));
  if (dated.length === 0) return lines;

  const first = dated[0];
  const last = dated[dated.length - 1];
  const years = new Set(dated.map(e => e.dateRead.slice(0, 4)));
  const minY = Math.min(...Array.from(years, Number));
  const maxY = Math.max(...Array.from(years, Number));

  lines.push(chalk.gray(DIVIDER));
  lines.push(`   Active span: ${chalk.white(minY)} → ${chalk.white(maxY)} (${chalk.white(years.size.toLocaleString())} year${years.size === 1 ? '' : 's'} with reviews)`);
  lines.push(`   First book: ${chalk.white(`${first.title} by ${first.author}`)} (${chalk.white(first.dateRead)})`);
  lines.push(`   Most recent: ${chalk.white(`${last.title} by ${last.author}`)} (${chalk.white(last.dateRead)})`);
  return lines;
}

function renderYearByYear(ctx: SectionContext): string[] {
  const byYear = new Map<string, { books: number; pages: number[]; ratings: number[]; noPages: number }>();

  for (const entry of ctx.entries) {
    const y = entry.dateRead.slice(0, 4);
    if (!/^\d{4}$/.test(y)) continue;
    let group = byYear.get(y);
    if (!group) {
      group = { books: 0, pages: [], ratings: [], noPages: 0 };
      byYear.set(y, group);
    }
    group.books++;
    const p = parseInt(entry.pages, 10);
    if (!isNaN(p) && p > 0) group.pages.push(p);
    else group.noPages++;
    const rating = parseRating(entry);
    if (rating !== undefined) group.ratings.push(rating);
  }

  if (byYear.size === 0) return [chalk.gray('   (no dated reviews)')];

  const lines: string[] = [];
  for (const y of Array.from(byYear.keys()).sort()) {
    const group = byYear.get(y)!;
    const pagesTotal = group.pages.reduce((sum, p) => sum + p, 0);
    const mean = group.ratings.length > 0
      ? (group.ratings.reduce((sum, r) => sum + r, 0) / group.ratings.length).toFixed(2)
      : 'n/a';
    let line =
      `   ${chalk.white(y)}: ${chalk.yellow(group.books.toLocaleString())} book${group.books === 1 ? '' : 's'}, ` +
      `${chalk.yellow(pagesTotal.toLocaleString())} pages, mean rating ${chalk.green.bold(mean)}`;
    if (group.noPages > 0) line += chalk.gray(` (${group.noPages.toLocaleString()} without page counts)`);
    if (group.ratings.length !== group.books) line += chalk.gray(` (${(group.books - group.ratings.length).toLocaleString()} unrated)`);
    const days = readingDays(parseInt(y, 10), ctx.entries);
    const booksPerDay = group.books / days;
    const pagesPerDay = pagesTotal / days;
    line += chalk.gray(` · ${booksPerDay.toFixed(2)}/day, ${pagesPerDay.toFixed(0)} pages/day over ${days}d`);
    lines.push(line);
  }
  return lines;
}

const SECTIONS: Section[] = [
  { key: 'stats', title: '📊 Reading stats', render: renderLifeStats },
  { key: 'ratings', title: '⭐ Ratings and reviews', render: (ctx) => renderRatings(ctx.entries) },
  { key: 'year-by-year', title: '📅 Year by year', render: renderYearByYear },
  { key: 'distribution', title: '📊 Distribution', render: renderDistribution },
  { key: 'favorite-authors', title: '🏆 Favorite authors', render: renderFavoriteAuthors },
  { key: 'tags', title: '🏷️ Tags', render: renderTags },
  { key: 'publishers', title: '🏢 Publishers', render: renderPublishers },
  { key: 'bookshelves', title: '📚 Bookshelves', render: renderBookshelves }
];

export async function runLifeInBooks(options: LifeInBooksOptions = {}): Promise<void> {
  let library: LibraryExport;
  let liveSourceNote = '';

  if (options.userId) {
    const config = loadConfig();
    const maxPages = options.maxPages !== undefined ? parseInt(String(options.maxPages), 10) : undefined;
    const result = await fetchLiveAllReads(options.userId, { cookie: config.cookie, maxPages });
    if (result.stoppedReason === 'error' || result.entries.length === 0) {
      console.error(chalk.red.bold(
        result.error
          ? `Error: Live review-list fetch failed for user ${options.userId}: ${result.error}`
          : `No read books found for user ${options.userId} (or the review list requires the login cookie / is private).`
      ));
      process.exit(1);
    }
    if (result.stoppedReason === 'max-pages') {
      console.log(chalk.yellow(`   ⚠️  Live review-list walk hit the page cap (${result.pagesFetched} pages). Results may be incomplete; pass --maxPages to fetch more.`));
    }
    library = {
      sourcePath: `live review-list (user ${options.userId}, shelf=read)`,
      totalEntries: result.entries.length,
      reviewedEntries: result.entries.filter(e => e.hasReview).length,
      reviewedById: new Set(result.entries.map(e => e.id)),
      reviewedByTitleAuthor: new Set(),
      entries: result.entries
    };
    liveSourceNote = chalk.gray(`   Source: live review-list page for user ${chalk.white(options.userId)} (${result.pagesFetched} page${result.pagesFetched === 1 ? '' : 's'} walked) — no CSV export needed. Publisher data is not on the review-list page, so the Publishers section will be empty.`);
  } else {
    library = await getLibrary(options);

    if (options.live) {
      const currentYear = String(new Date().getFullYear());
      const sync = await maybeSyncLiveReads(library, currentYear);
      if (sync && sync.entries.length > 0) {
        const { added, updated } = mergeLiveReads(library, sync.entries);
        const changes = [
          added > 0 ? `${added} new` : '',
          updated > 0 ? `${updated} updated` : ''
        ].filter(Boolean).join(' + ');
        if (changes) {
          console.log(chalk.green(
            `\n   ✳️  Live review-list sync: ${changes} since your last CSV export (${sync.pagesFetched} page${sync.pagesFetched === 1 ? '' : 's'} walked; ${sync.stoppedReason === 'caught-up' ? 'caught up' : sync.stoppedReason}).`
          ));
        }
      } else if (sync) {
        console.log(chalk.gray(`   (Live review-list sync: no new reads since your last CSV export — ${sync.pagesFetched} page${sync.pagesFetched === 1 ? '' : 's'} walked.)`));
      }
    }
  }

  const requireReviews = options.requireReviews === true;
  const readEntries = readAll(library, false);
  const reviewedEntries = readAll(library, true);
  const entries = requireReviews ? reviewedEntries : readEntries;
  if (entries.length === 0) {
    console.log(chalk.yellow(requireReviews
      ? '   No books read + reviewed in the library export.'
      : '   No books read in the library export.'));
    return;
  }

  // Sparse cache: only the books actually read.
  const bookCache: BookCache = {};
  for (const entry of entries) {
    if (bookCache[entry.id]) continue;
    const book = getBook(entry.id);
    if (book) bookCache[entry.id] = book;
  }
  let reviewYear = 0;
  for (const entry of entries) {
    const y = parseInt(entry.dateRead.slice(0, 4), 10);
    if (!isNaN(y) && y > reviewYear) reviewYear = y;
  }
  const ctx: SectionContext = { entries, bookCache, reviewYear, voteGenres: options.vote === true || options.voteBooks !== undefined, voteBooks: options.voteBooks };

  console.log(chalk.cyan.bold('\n📚 Life in Books'));
  console.log(chalk.gray(requireReviews
    ? `   ${readEntries.length.toLocaleString()} books read (${reviewedEntries.length.toLocaleString()} reviewed) — read shelf + review text required, year from Date Read`
    : `   ${readEntries.length.toLocaleString()} books read (${reviewedEntries.length.toLocaleString()} reviewed) — read shelf, year from Date Read`));
  if (liveSourceNote) console.log(liveSourceNote);
  console.log(chalk.gray(DIVIDER));

  await renderSections(SECTIONS, ctx);
}
