import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { renderAboutPage } from './aboutPage.ts';
import type { LibraryEntry, LibraryExport } from './libraryExport.ts';
import {
  CREATOR_REPORTS,
  PERSONAL_UNREVIEWED_MOST_LISTS_REPORT,
  YEAR_IN_BOOKS_YEAR,
  filterUnreviewedBooks,
  loadPersonalReviewFilter,
  renderCapturedReport,
  renderPersonalListExclusionIntro,
  renderYearInBooksReport,
  renderLifeInBooksReport,
  shouldSyncLiveForYear,
} from './creatorReports.ts';

describe('creator reports', () => {
  it('defines creator-only personal pages', () => {
    expect(CREATOR_REPORTS.map((report) => report.id)).toEqual([
      'creator/life-in-books',
      'creator/year-in-books-2026',
      'creator/unreviewed-most-lists-1000-plus-ratings',
    ]);
    expect(CREATOR_REPORTS.map((report) => report.href)).toEqual([
      'life-in-books.html',
      'year-in-books-2026.html',
      'unreviewed-most-lists-1000-plus-ratings.html',
    ]);
    expect(CREATOR_REPORTS[1].description).toContain('recent reads synced from Goodreads');
    expect(PERSONAL_UNREVIEWED_MOST_LISTS_REPORT.description).toContain('have reviewed removed');
  });

  it('has visible, checked-in links in the Creator markdown', () => {
    const markdown = fs.readFileSync(path.join(process.cwd(), 'docs', 'CREATOR.md'), 'utf8');
    expect(markdown).toContain('## More from the Creator');
    expect(markdown).toContain('[Life in Books](life-in-books.html)');
    expect(markdown).toContain('[Year in Books — 2026](year-in-books-2026.html)');
    expect(markdown).toContain('recent reads synced from Goodreads');
    expect(markdown).toContain('[My Unreviewed Books on Most Lists (1k+ Ratings)](unreviewed-most-lists-1000-plus-ratings.html)');

    const html = renderAboutPage(markdown);
    expect(html).toContain('<a href="life-in-books.html">Life in Books</a>');
    expect(html).toContain('<a href="year-in-books-2026.html">Year in Books — 2026</a>');
    expect(html).toContain('<a href="unreviewed-most-lists-1000-plus-ratings.html">My Unreviewed Books on Most Lists (1k+ Ratings)</a>');
    expect(html).not.toContain('href="life-in-books.html" target="_blank"');
  });

  it('strips terminal colors and escapes report text', () => {
    const html = renderCapturedReport([
      '\u001b[36m📚 Life in Books\u001b[0m',
      '',
      '   1,234 books & <b>reviews</b>',
      '',
    ]);
    expect(html).toBe(
      '<pre class="text-report">📚 Life in Books\n\n   1,234 books &amp; &lt;b&gt;reviews&lt;/b&gt;</pre>',
    );
  });

  it('detects when a report year needs live catch-up', () => {
    expect(shouldSyncLiveForYear(YEAR_IN_BOOKS_YEAR, new Date('2026-11-27T12:00:00Z'))).toBe(true);
    expect(shouldSyncLiveForYear(YEAR_IN_BOOKS_YEAR, new Date('2027-06-01T12:00:00Z'))).toBe(false);
    expect(shouldSyncLiveForYear('2025', new Date('2026-11-27T12:00:00Z'))).toBe(false);
    expect(shouldSyncLiveForYear('not-a-year', new Date('2026-11-27T12:00:00Z'))).toBe(false);
  });

  it('runs the current-year report with cached export plus live catch-up', async () => {
    const run = vi.fn(async (options: { year?: string; live?: boolean }) => {
      expect(options).toEqual({ year: YEAR_IN_BOOKS_YEAR, live: true });
      console.log(`   ✳️  Live review-list sync: 3 new since your last CSV export.`);
    });

    const html = await renderYearInBooksReport(
      YEAR_IN_BOOKS_YEAR,
      run,
      new Date('2026-11-27T12:00:00Z'),
    );

    expect(run).toHaveBeenCalledTimes(1);
    expect(html).toContain('Live review-list sync: 3 new since your last CSV export.');
  });

  it('runs older-year reports from the cached export only', async () => {
    const run = vi.fn(async (options: { year?: string; live?: boolean }) => {
      expect(options).toEqual({ year: '2025', live: false });
      console.log('cached report');
    });

    await renderYearInBooksReport('2025', run, new Date('2026-11-27T12:00:00Z'));

    expect(run).toHaveBeenCalledTimes(1);
  });

  it('runs Life in Books with live catch-up so the latest read is current', async () => {
    const run = vi.fn(async (options?: { live?: boolean }) => {
      expect(options).toEqual({ live: true });
      console.log('   Most recent: A December Book by Someone (2026/12/01)');
    });

    const html = await renderLifeInBooksReport(run);

    expect(run).toHaveBeenCalledTimes(1);
    expect(html).toContain('Most recent: A December Book by Someone (2026/12/01)');
  });

  const libraryEntry = (over: Partial<LibraryEntry>): LibraryEntry => ({
    id: '', title: '', author: '', shelf: '', dateRead: '', hasReview: false,
    review: '', published: '', myRating: '', pages: '', publisher: '', bookshelves: '',
    ...over,
  });

  it('builds review keys only from entries with written review text', async () => {
    const loader = async (): Promise<LibraryExport | null> => ({
      sourcePath: 'test.csv',
      totalEntries: 3,
      reviewedEntries: 2,
      reviewedById: new Set(['999']),
      reviewedByTitleAuthor: new Set(['wrong|author']),
      entries: [
        libraryEntry({ id: '10', title: 'Alpha', author: 'A', hasReview: true, review: 'Good' }),
        libraryEntry({ id: '11', title: 'Beta', author: 'B', shelf: 'read', dateRead: '2026/01/01' }),
        libraryEntry({ id: '12', title: 'Gamma', author: 'C', myRating: '5' }),
      ],
    });

    expect(await loadPersonalReviewFilter(loader)).toEqual({
      reviewedById: new Set(['10']),
      reviewedByTitleAuthor: new Set(['alpha|a']),
    });
    expect(await loadPersonalReviewFilter(async () => null)).toEqual({
      reviewedById: new Set(),
      reviewedByTitleAuthor: new Set(),
    });
  });

  it('removes reviewed editions by id or normalized title and author, without refilling', () => {
    const rows = [
      { bookId: '10', title: 'Alpha', author: 'A' },
      {
        bookId: '28187',
        title: 'The Lightning Thief (Percy Jackson and the Olympians, #1)',
        author: 'Rick Riordan',
      },
      { bookId: '11', title: 'Beta', author: 'B' },
      { bookId: '12', title: 'Gamma', author: 'C' },
    ];
    const filter = {
      reviewedById: new Set(['10']),
      reviewedByTitleAuthor: new Set(['the lightning thief|rick riordan']),
    };

    expect(filterUnreviewedBooks(rows, filter)).toEqual([
      { bookId: '11', title: 'Beta', author: 'B' },
      { bookId: '12', title: 'Gamma', author: 'C' },
    ]);
  });

  it('explains how many books were removed', () => {
    const intro = renderPersonalListExclusionIntro(1000, 1);
    expect(intro).toContain('<a href="books/most-lists-1000-plus-ratings.html">');
    expect(intro).toContain('1 book I have posted a review for was removed, leaving 999');
    expect(intro).toContain('a star rating or read entry without review text does not');
    expect(intro).toContain('Normalized title and author are used as a fallback');
  });
});
