import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

// Redirect storage to an isolated temp database BEFORE db.ts is imported.
vi.hoisted(() => {
  const tmp = process.env.TMPDIR || process.env.TMP || '/tmp';
  process.env.GOODREADS_DB_PATH = `${tmp}/goodreads-publish-test-${process.pid}-${Date.now()}.db`;
});

import { closeDb, getDb } from './db.ts';
import { loadBooksAddedBuckets } from './booksAddedHistogram.ts';
import { loadBookPagesAddedBuckets } from './bookPagesAddedHistogram.ts';
import { loadAuthorArrivalBuckets } from './authorArrivalHistogram.ts';
import {
  ABOUT_REPORT,
  AUTHOR_REPORTS,
  AUTHOR_SORT_ATTRIBUTES,
  AUTHOR_TOP_BOOK_HISTOGRAM_REPORT,
  AUTHOR_SORT_SCRIPT,
  CREATOR_REPORT,
  AVG_RATING_HISTOGRAM_REPORTS,
  AVG_RATING_HISTOGRAM_STEPS,
  BOOKS_ADDED_DAYS,
  BOOK_METRICS,
  BOOK_METRIC_SORT_ATTRIBUTES,
  BOOK_METRIC_SORT_SCRIPT,
  BOOK_SCOPES,
  ALL_BOOK_LIST_REPORTS,
  BOOK_LIST_REPORTS,
  BOOK_LIST_SORT_ATTRIBUTES,
  BOOK_LIST_SORT_SCRIPT,
  DERIVED_REPORTS,
  DERIVED_SORT_ATTRIBUTES,
  DERIVED_SORT_SCRIPT,
  GENRE_SORT_ATTRIBUTES,
  GENRE_SORT_SCRIPT,
  GENRE_BY_YEAR_MIN_WORKS,
  GENRE_BY_YEAR_REPORT,
  GENRE_BY_YEAR_TOP_GENRES,
  DEFAULT_MAX_RECENT_ERRORS,
  DEFAULT_RECENT_ERROR_WINDOW_DAYS,
  DEFAULT_REPORT_LIMIT,
  DEFAULT_SITE_BASE_URL,
  GENRE_SIMILARITY_TAGS_REPORT,
  GENRE_STATS_REPORT,
  LEGACY_BOOK_LIST_REPORTS,
  LIST_BOOK_HISTOGRAM_BOUNDS,
  LIST_BOOK_HIGH_RATING_SPLIT,
  LIST_BOOK_RATING_SPLIT,
  LIST_BOOK_MIN_VOTERS,
  LIST_BOOK_MIN_VOTES,
  LIST_BOOK_POPULAR_MIN_BOOKS,
  LIST_BOOK_POPULAR_MIN_LISTS,
  LIST_BOOK_POPULAR_MIN_VOTERS,
  LIST_BOOK_REPORT_LIMIT,
  LIST_BOOK_TOP_RANK_PCT,
  LIST_CREATOR_BOOKS_REPORT,
  LIST_CREATOR_HISTOGRAM_BOUNDS,
  LIST_CREATOR_LIKES_REPORT,
  LIST_CREATOR_RANKING_LABELS,
  LIST_CREATOR_REPORT,
  LIST_CREATOR_REPORTS,
  LIST_CREATOR_VOTERS_REPORT,
  LIST_HISTOGRAMS_REPORT,
  LIST_LIKE_HISTOGRAM_BOUNDS,
  LIST_REPORT_LIMIT,
  LIST_REPORTS,
  LIST_VOTER_HISTOGRAM_BOUNDS,
  LIST_SITEMAP_GAP_REPORT,
  LIST_SITEMAP_GAP_REPORT_LIMIT,
  LIST_SITEMAP_GAP_SORT_SCRIPT,
  LIST_UPDATED_REPORT,
  LIST_UPDATED_REPORT_LIMIT,
  LIST_MOST_CHANGES_REPORT,
  LIST_UPDATED_SORT_ATTRIBUTES,
  LIST_UPDATED_SORT_SCRIPT,
  LIST_SORT_ATTRIBUTES,
  LIST_SORT_SCRIPT,
  LIST_TAG_REPORT,
  PUBLISHER_REPORTS,
  RECENTLY_DISCOVERED_AUTHORS_LIMIT,
  RECENTLY_DISCOVERED_AUTHORS_MIN_RATINGS,
  RECENTLY_DISCOVERED_AUTHORS_REPORTS,
  STATIC_LISTS_REPORT,
  PUBLISHER_REPORT_LIMIT,
  TAG_COVERAGE_REPORT,
  TAG_COVERAGE_REPORT_LIMIT,
  TAG_DIRECTORY_REPORT,
  TAG_DIRECTORY_REPORT_LIMIT,
  TAG_BOOK_REPORTS,
  TAG_BOOK_REPORT_LIMIT,
  TAG_BOOK_TAGS,
  TAG_BOOK_SORT_ATTRIBUTES,
  TAG_BOOK_SORT_SCRIPT,
  tagBookReportsByRanking,
  truncateDescription,
  TOP_TAG_SORT_ATTRIBUTES,
  TOP_TAG_SORT_SCRIPT,
  TITLE_MIN_BOOKS,
  TITLE_REPORTS,
  TOP_RATED_YEAR_REPORTS,
  YEAR_BOOK_SORT_ATTRIBUTES,
  YEAR_BOOK_SORT_SCRIPT,
  YEAR_REPORTS,
  aggregateListCreators,
  buildListHistogram,
  buildListHistogramBuckets,
  buildListHistograms,
  buildListYearHistogram,
  buildNav,
  buildPublicationYearSummary,
  collectLongestWorks,
  collectNavStats,
  LONGEST_WORKS_REPORT_LIMIT,
  canonicalUrlForFile,
  compactRatings,
  computePageCountStats,
  computeTitleStats,
  createAccumulators,
  datasetDescription,
  datasetVariablesFor,
  dedupeEnglishWorks,
  deriveDescription,
  describeHighestRatedYear,
  describeScopeReport,
  describeTopRatedYear,
  describeWithLeaders,
  scanBooks,
  escapeHtml,
  firstGenre,
  formatCompactCount,
  formatCount,
  formatGeneratedAt,
  parsePublishedYear,
  renderAuthorTable,
  renderAvgRatingHistogramPage,
  renderBookListReportIntro,
  renderBookListReportTable,
  renderDerivedTable,
  renderFieldCoveragePage,
  renderFirstWordTable,
  renderGenreSimilarityTagsIntro,
  renderGenreSimilarityTagsTable,
  renderGenreStatsTable,
  renderGenreYearTable,
  renderFrequencyPage,
  renderHistogram,
  renderListHistogramsPage,
  renderListCreatorTable,
  renderListSitemapGapTable,
  renderListTable,
  renderListUpdatedTable,
  renderListTagTable,
  renderLongestWorksPage,
  renderLongestWorksTable,
  renderNav,
  renderNavStatsScript,
  renderOverview,
  renderOverallRatingsHistogram,
  renderPage,
  renderPageCountPage,
  renderBooksAddedPage,
  renderBookDetailsAddedPage,
  renderAuthorsAddedPage,
  renderDatasetJsonLd,
  renderPublicationYearsPage,
  renderPublisherTable,
  renderRecentlyDiscoveredAuthorsPage,
  renderRecentlyDiscoveredAuthorsTable,
  renderScopeToggle,
  renderSitemap,
  renderTopBooks,
  renderTopRatedYearTable,
  renderYearTable,
  resolvePositiveLimit,
  resolveSiteBaseUrl,
  runPublishSite,
  scanBookPages,
  scanEnglishWorks,
  selectGenreYears,
  selectTopGenresAcrossYears,
  loadBookListReportRows,
  loadFieldCoverageRows,
  loadGenreSimilarityTags,
  loadListBookReportSummary,
  loadListSitemapGapRows,
  loadListUpdatedRows,
  loadRecentlyDiscoveredAuthors,
  loadTagBookReports,
  loadTagBookReportsByTagCount,
  loadTagCoverageReportRows,
  loadTopTagRows,
  renderTagBookIntro,
  renderTagBookTable,
  renderTagCoverageIntro,
  renderTagCoverageTable,
  renderTopTagIntro,
  renderTopTagTable,
  sortListCreators,
  sortListRows,
  unchangedPageLastmod,
  writeFileAtomic,
} from './publishSite.ts';
import type {
  BookScopeId,
  DerivedBook,
  DerivedReportId,
  ListRow,
  ListSitemapGapRow,
  ListUpdatedRow,
  LongestWorksCollector,
  YearBook,
} from './publishSite.ts';
import { REPORTED_TABLES } from './fieldCoverage.ts';
import { creatorReportsAvailable } from './creatorReports.ts';
import { aggregateGenreStatsByYear, type GenreWork } from './genreStats.ts';
import type { SelectedAuthor } from './authorTopStats.ts';
import type { AuthorCacheEntry } from './storage.ts';

const DB_FILE = process.env.GOODREADS_DB_PATH!;

afterAll(() => {
  closeDb();
  delete process.env.GOODREADS_DB_PATH;
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(DB_FILE + suffix, { force: true });
});

function author(id: string, over: Partial<AuthorCacheEntry> = {}): SelectedAuthor {
  const entry: AuthorCacheEntry = {
    id,
    name: `Author ${id}`,
    slug: id,
    lastSeen: '2026-11-11T00:00:00.000Z',
    numRatings: '0',
    numReviews: '0',
    numShelves: '0',
    averageRating: '0',
    catalogPages: 0,
    ...over,
  };
  return { id, name: entry.name || id, entry, value: 0 };
}

function listRow(over: Partial<ListRow> = {}): ListRow {
  return {
    listId: '1',
    title: 'List 1',
    numBooks: 0,
    numVoters: 0,
    numLikes: 0,
    createdAt: '2020-01-01',
    creatorId: '9',
    creatorName: 'Creator',
    isStatic: false,
    ...over,
  };
}

function listUpdatedRow(over: Partial<ListUpdatedRow> = {}): ListUpdatedRow {
  return {
    listId: '1',
    title: 'Updated List',
    numBooks: 100,
    numVoters: 10,
    numLikes: 5,
    createdAt: '2010-01-01',
    creatorId: '1',
    creatorName: 'Alice',
    numChanged: 2,
    lastChanged: '2026-11-21T00:00:00Z',
    ...over,
  };
}

function listSitemapGapRow(over: Partial<ListSitemapGapRow> = {}): ListSitemapGapRow {
  return {
    listId: '1',
    title: 'Sitemap Gap List',
    numBooks: 100,
    numVoters: 10,
    numLikes: 5,
    createdAt: '2010-01-01',
    creatorId: '1',
    creatorName: 'Alice',
    numChanged: 2,
    lastSitemapDate: '2026-11-01',
    lastVerifiedAt: '2026-11-29T00:00:00Z',
    ...over,
  };
}

function pageRow(over: Record<string, unknown> = {}) {
  return {
    id: '1',
    title: 'Title',
    author: 'Author',
    author_id: 'A',
    work_id: 'W1',
    is_work_rep: 0,
    reviews_count: '0',
    currently_reading: 0,
    to_read: 0,
    editions_count: 0,
    ratings: 0,
    avg_rating: null,
    ratings_skewness: null,
    ratings_variance: null,
    ratings_kurtosis: null,
    ...over,
  } as Parameters<typeof dedupeEnglishWorks>[0][number];
}

describe('static publish', () => {
  it('builds the expected author reports', () => {
    expect(AUTHOR_REPORTS.map((report) => report.id)).toEqual([
      'author/top-authors-by-ratings',
      'author/top-authors-by-reviews',
      'author/top-authors-by-shelves',
      'author/top-authors-by-catalog-pages',
      'author/top-authors-by-avg-rating-min-100k',
      'author/top-authors-by-avg-rating-min-10k',
      'author/top-authors-by-avg-rating-min-1k',
      'author/bottom-authors-by-avg-rating-min-10k',
      'author/bottom-authors-by-avg-rating-min-1k',
    ]);
    expect(
      AUTHOR_REPORTS.find((report) => report.id === 'author/top-authors-by-avg-rating-min-100k')?.minRatings,
    ).toBe(100000);
    expect(
      AUTHOR_REPORTS.find((report) => report.id === 'author/top-authors-by-avg-rating-min-1k')?.minRatings,
    ).toBe(1000);
    const bottom = AUTHOR_REPORTS.find((report) => report.id === 'author/bottom-authors-by-avg-rating-min-10k');
    expect(bottom?.minRatings).toBe(10000);
    expect(bottom?.direction).toBe('asc');
    const bottom1k = AUTHOR_REPORTS.find((report) => report.id === 'author/bottom-authors-by-avg-rating-min-1k');
    expect(bottom1k?.minRatings).toBe(1000);
    expect(bottom1k?.direction).toBe('asc');
  });

  it('puts About this project and About the Creator at the top of the Overall nav', () => {
    expect(ABOUT_REPORT).toMatchObject({
      id: 'overall/about',
      title: 'About this project',
      navLabel: 'About this project',
      href: 'about.html',
    });
    expect(CREATOR_REPORT).toMatchObject({
      id: 'overall/creator',
      title: 'About the Creator',
      navLabel: 'About the Creator',
      href: 'creator.html',
    });
    const nav = renderNav(buildNav(), ABOUT_REPORT.id, '../');
    const overview = nav.indexOf('href="../index.html"');
    const about = nav.indexOf('href="../about.html"');
    const creator = nav.indexOf('href="../creator.html"');
    const perField = nav.indexOf('href="../per-field.html"');
    expect(overview).toBeGreaterThanOrEqual(0);
    expect(about).toBeGreaterThan(overview);
    expect(creator).toBeGreaterThan(about);
    expect(perField).toBeGreaterThan(creator);
    expect(nav).toContain('>About this project</a>');
    expect(nav).toContain('>About the Creator</a>');
    expect(nav).toContain('class="active"');
  });

  it('links the about page and accurate row caps from the overview', () => {
    const html = renderOverview(buildNav(), 1_000, 2_000);
    expect(html).toContain('<a href="about.html">About this project</a>');
    expect(html).toContain('Up to 1,000 rows per report, or 2,000 for list reports.');
    expect(renderOverview(buildNav(), 50)).toContain('Up to 50 rows per report.');
  });

  it('builds the expected publisher reports', () => {
    expect(PUBLISHER_REPORTS.map((report) => report.id)).toEqual([
      'book-detail/publishers-most-books',
      'book-detail/publishers-most-ratings',
    ]);
    expect(PUBLISHER_REPORTS.map((report) => report.sortBy)).toEqual(['books', 'totalRatings']);
    expect(PUBLISHER_REPORT_LIMIT).toBe(1000);
  });

  it('builds the expected book scopes and metrics', () => {
    expect(BOOK_SCOPES.map((scope) => scope.id)).toEqual(['book-id', 'work-id', 'works', 'works-en']);
    expect(BOOK_METRICS.map((metric) => metric.id)).toEqual([
      'ratings',
      'reviews',
      'currently-reading',
      'to-read',
      'edition-count',
    ]);
  });

  it('builds the expected derived book reports', () => {
    expect(DERIVED_REPORTS.map((report) => report.id)).toEqual([
      'highest-skewness-min-100k',
      'highest-skewness-min-10k',
      'lowest-skewness-min-100k',
      'lowest-skewness-min-10k',
      'highest-variance-min-100k',
      'highest-variance-min-10k',
      'lowest-variance-min-100k',
      'lowest-variance-min-10k',
      'highest-kurtosis-min-100k',
      'highest-kurtosis-min-10k',
      'lowest-kurtosis-min-100k',
      'lowest-kurtosis-min-10k',
      'highest-review-ratio-min-10k',
      'highest-review-ratio-min-1k',
      'highest-review-ratio-min-100',
      'highest-avg-rating-min-100k',
      'highest-avg-rating-min-10k',
      'highest-avg-rating-min-1k',
      'highest-avg-rating-min-100',
      'lowest-avg-rating-min-10k',
      'lowest-avg-rating-min-1k',
      'lowest-avg-rating-min-100',
    ]);
    expect(DERIVED_REPORTS.map((report) => report.minRatings)).toEqual([
      100000, 10000, 100000, 10000, 100000, 10000, 100000, 10000, 100000, 10000, 100000, 10000,
      10000, 1000, 100, 100000, 10000, 1000, 100, 10000, 1000, 100,
    ]);
    expect(DERIVED_REPORTS.find((report) => report.id === 'lowest-skewness-min-100k')?.direction).toBe('asc');
    expect(DERIVED_REPORTS.find((report) => report.id === 'lowest-variance-min-10k')?.direction).toBe('asc');
    expect(DERIVED_REPORTS.find((report) => report.id === 'highest-kurtosis-min-100k')?.direction).toBe('desc');
    expect(DERIVED_REPORTS.find((report) => report.id === 'lowest-kurtosis-min-100k')?.direction).toBe('asc');
    expect(DERIVED_REPORTS.find((report) => report.id === 'lowest-kurtosis-min-10k')?.direction).toBe('asc');
    expect(DERIVED_REPORTS.find((report) => report.id === 'highest-review-ratio-min-10k')?.kind).toBe('review-ratio');
    expect(DERIVED_REPORTS.find((report) => report.id === 'highest-review-ratio-min-1k')?.kind).toBe('review-ratio');
    expect(DERIVED_REPORTS.find((report) => report.id === 'highest-review-ratio-min-100')?.kind).toBe('review-ratio');
    expect(DERIVED_REPORTS.find((report) => report.id === 'lowest-avg-rating-min-10k')?.direction).toBe('asc');
    expect(DERIVED_REPORTS.find((report) => report.id === 'lowest-avg-rating-min-1k')?.direction).toBe('asc');
    expect(DERIVED_REPORTS.find((report) => report.id === 'lowest-avg-rating-min-100')?.direction).toBe('asc');
    expect(DERIVED_REPORTS.find((report) => report.id === 'highest-avg-rating-min-100k')?.kind).toBe('avg-rating');
    expect(DERIVED_REPORTS.find((report) => report.id === 'highest-avg-rating-min-100')?.kind).toBe('avg-rating');
    expect(DERIVED_REPORTS).toHaveLength(22);
  });

  it('builds avg-rating histogram reports at four thresholds and bucket widths', () => {
    expect(AVG_RATING_HISTOGRAM_REPORTS.map((report) => report.id)).toEqual([
      'avg-ratings-histogram-min-100k',
      'avg-ratings-histogram-min-10k',
      'avg-ratings-histogram-min-1k',
      'avg-ratings-histogram-min-100',
    ]);
    expect(AVG_RATING_HISTOGRAM_REPORTS.map((report) => report.minRatings)).toEqual([100000, 10000, 1000, 100]);
    expect(AVG_RATING_HISTOGRAM_STEPS).toEqual([0.5, 0.2, 0.1]);
    const nav = renderNav(buildNav(), 'book-id/avg-ratings-histogram-min-100k', '../');
    for (const report of AVG_RATING_HISTOGRAM_REPORTS) {
      expect(nav).toContain(`href="../book-id/${report.id}.html"`);
      expect(nav).toContain(`href="../work-id/${report.id}.html"`);
      expect(nav).toContain(`href="../works/${report.id}.html"`);
      expect(nav).toContain(`href="../works-en/${report.id}.html"`);
    }
  });

  it('defines top-tags and twenty-four tag book reports in alphabetical tag order', () => {
    expect(TAG_DIRECTORY_REPORT_LIMIT).toBe(1000);
    expect(TAG_DIRECTORY_REPORT.id).toBe('tags/top-tags');
    expect(TAG_BOOK_REPORT_LIMIT).toBe(1000);
    expect(TAG_BOOK_TAGS).toEqual([
      '2026',
      'classics',
      'fantasy',
      'graphic-novels',
      'history',
      'horror',
      'manga',
      'mystery',
      'non-fiction',
      'romance',
      'science-fiction',
      'young-adult',
    ]);
    expect(TAG_BOOK_REPORTS).toHaveLength(24);

    const ratings = tagBookReportsByRanking('ratings');
    const byTagCount = tagBookReportsByRanking('tagCount');
    expect(ratings.map((report) => report.tag)).toEqual([...TAG_BOOK_TAGS]);
    expect(byTagCount.map((report) => report.tag)).toEqual([...TAG_BOOK_TAGS]);
    expect(ratings.map((report) => report.id)).toEqual([
      'tags/2026',
      'tags/classics',
      'tags/fantasy',
      'tags/graphic-novels',
      'tags/history',
      'tags/horror',
      'tags/manga',
      'tags/mystery',
      'tags/non-fiction',
      'tags/romance',
      'tags/science-fiction',
      'tags/young-adult',
    ]);
    expect(byTagCount.map((report) => report.id)).toEqual([
      'tags/2026-by-tag-count',
      'tags/classics-by-tag-count',
      'tags/fantasy-by-tag-count',
      'tags/graphic-novels-by-tag-count',
      'tags/history-by-tag-count',
      'tags/horror-by-tag-count',
      'tags/manga-by-tag-count',
      'tags/mystery-by-tag-count',
      'tags/non-fiction-by-tag-count',
      'tags/romance-by-tag-count',
      'tags/science-fiction-by-tag-count',
      'tags/young-adult-by-tag-count',
    ]);
    expect(ratings[0].title).toBe('Top Books Tagged 2026');
    expect(byTagCount[0].title).toBe('Top Books Tagged 2026 by Shelf Count');

    const nav = renderNav(buildNav(), 'tags/romance-by-tag-count', '../');
    expect(nav).toContain('<summary class="nav-heading">Tag Books — by Ratings</summary>');
    expect(nav).toContain('<summary class="nav-heading">Tag Books — by Shelf Count</summary>');
    expect(nav.match(/<div class="nav-inline">/g)).toHaveLength(4);
    expect(nav).not.toContain('<li><a href="../tags/romance.html">Romance</a></li>');
    for (const reports of [ratings, byTagCount]) {
      const positions = reports.map((report) => nav.indexOf(`href="../${report.id}.html"`));
      expect(positions.every((position) => position >= 0)).toBe(true);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
      for (const report of reports) expect(nav).toContain(`>${report.navLabel}</a>`);
    }

    const directoryPosition = nav.indexOf(`href="../${TAG_DIRECTORY_REPORT.id}.html"`);
    expect(directoryPosition).toBeGreaterThanOrEqual(0);
    expect(directoryPosition).toBeLessThan(nav.indexOf(`href="../${ratings[0].id}.html"`));
    expect(nav).toContain('>Top Tags</a>');
  });

  it('defaults list reports to 2000 while other reports stay at 1000', () => {
    expect(DEFAULT_REPORT_LIMIT).toBe(1000);
    expect(LIST_REPORT_LIMIT).toBe(2000);
    expect(resolvePositiveLimit(undefined, DEFAULT_REPORT_LIMIT)).toBe(1000);
    expect(resolvePositiveLimit(undefined, LIST_REPORT_LIMIT)).toBe(2000);
    expect(resolvePositiveLimit('10', LIST_REPORT_LIMIT)).toBe(10);
    expect(resolvePositiveLimit('0', LIST_REPORT_LIMIT)).toBe(2000);
    expect(resolvePositiveLimit('nope', LIST_REPORT_LIMIT)).toBe(2000);
  });

  it('builds the expected list reports', () => {
    expect(LIST_REPORTS.map((report) => report.id)).toEqual([
      'lists/most-books',
      'lists/most-voters',
      'lists/most-likes',
      'lists/likes-per-voter',
      'lists/earliest-created',
      'lists/latest-created',
    ]);
    expect(LIST_CREATOR_REPORT.id).toBe('lists/creators-most-lists');
    expect(LIST_CREATOR_REPORTS.map((report) => [report.id, report.sortBy])).toEqual([
      [LIST_CREATOR_BOOKS_REPORT.id, 'books'],
      [LIST_CREATOR_LIKES_REPORT.id, 'likes'],
      [LIST_CREATOR_REPORT.id, 'lists'],
      [LIST_CREATOR_VOTERS_REPORT.id, 'voters'],
    ]);
    expect(LIST_UPDATED_REPORT).toMatchObject({
      id: 'lists/most-recently-updated',
      title: 'Lists — Most Recently Updated',
      navLabel: 'Most Recently Updated',
    });
    expect(LIST_UPDATED_REPORT_LIMIT).toBe(2000);

    const nav = renderNav(buildNav(), LIST_UPDATED_REPORT.id, '../');
    const latest = nav.indexOf('href="../lists/latest-created.html"');
    const updated = nav.indexOf(`href="../${LIST_UPDATED_REPORT.id}.html"`);
    const staticLists = nav.indexOf('href="../lists/static-lists.html"');
    expect(latest).toBeGreaterThanOrEqual(0);
    expect(updated).toBeGreaterThan(latest);
    expect(staticLists).toBeGreaterThan(updated);
  });

  it('builds fixed list-book reports with their own nav section', () => {
    expect(LIST_BOOK_REPORT_LIMIT).toBe(1000);
    expect(LIST_BOOK_RATING_SPLIT).toBe(1000);
    expect(LIST_BOOK_HIGH_RATING_SPLIT).toBe(100000);
    expect(LIST_BOOK_MIN_VOTERS).toBe(50);
    expect(LIST_BOOK_MIN_VOTES).toBe(1);
    expect(LIST_BOOK_POPULAR_MIN_BOOKS).toBe(1000);
    expect(LIST_BOOK_POPULAR_MIN_VOTERS).toBe(1000);
    expect(LIST_BOOK_TOP_RANK_PCT).toBe(0.01);
    expect(LIST_BOOK_POPULAR_MIN_LISTS).toBe(2);
    expect(BOOK_LIST_REPORTS.map((report) => report.id)).toEqual([
      'books/most-lists-under-1000-ratings',
      'books/most-lists-1000-99999-ratings',
      'books/most-lists-100000-plus-ratings',
      'books/most-list-votes-under-1000-ratings',
      'books/most-list-votes-1000-99999-ratings',
      'books/most-list-votes-100000-plus-ratings',
      'books/highest-list-rating-ratio-under-1000-ratings',
      'books/highest-list-rating-ratio-1000-99999-ratings',
      'books/highest-list-rating-ratio-100000-plus-ratings',
      'books/highest-list-score',
      'books/highest-vote-share',
      'books/votes-vs-ratings',
      'books/high-rank-on-popular-lists',
    ]);
    expect(BOOK_LIST_REPORTS.map((report) => report.kind)).toEqual([
      'most-lists-under-1000-ratings',
      'most-lists-1000-99999-ratings',
      'most-lists-100000-plus-ratings',
      'most-list-votes-under-1000-ratings',
      'most-list-votes-1000-99999-ratings',
      'most-list-votes-100000-plus-ratings',
      'highest-list-rating-ratio-under-1000-ratings',
      'highest-list-rating-ratio-1000-99999-ratings',
      'highest-list-rating-ratio-100000-plus-ratings',
      'highest-list-score',
      'highest-vote-share',
      'votes-vs-ratings',
      'high-rank-on-popular-lists',
    ]);
    expect(BOOK_LIST_REPORTS.map((report) => report.navLabel)).toEqual([
      '<1k',
      '1k-100k',
      '100k+',
      '<1k',
      '1k-100k',
      '100k+',
      '<1k',
      '1k-100k',
      '100k+',
      'Highest List Score',
      'Highest Vote Share',
      'Votes vs Ratings',
      'Popular-List Top Ranks',
    ]);
    expect(LEGACY_BOOK_LIST_REPORTS.map((report) => report.id)).toEqual([
      'books/most-lists',
      'books/most-list-votes',
      'books/most-lists-1000-plus-ratings',
      'books/most-list-votes-1000-plus-ratings',
      'books/highest-list-rating-ratio-1000-plus-ratings',
    ]);
    expect(ALL_BOOK_LIST_REPORTS.map((report) => report.id)).toEqual([
      ...BOOK_LIST_REPORTS.map((report) => report.id),
      ...LEGACY_BOOK_LIST_REPORTS.map((report) => report.id),
    ]);
    const nav = renderNav(buildNav(), 'books/highest-vote-share', '../');
    const positions = BOOK_LIST_REPORTS.map((report) => nav.indexOf(`href="../${report.id}.html"`));
    expect(positions.every((position) => position >= 0)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    for (const report of BOOK_LIST_REPORTS) {
      expect(nav).toContain(`href="../${report.id}.html"`);
      expect(nav).toContain(`title="${report.title}"`);
    }
    for (const label of ['Most Lists:', 'Most List Votes:', 'Highest List/Rating:', 'other:']) {
      expect(nav).toContain(`<span class="nav-group-label">${label}</span>`);
    }
    for (const label of ['&lt;1k', '1k-100k', '100k+']) expect(nav).toContain(`>${label}</a>`);
    expect(nav).toContain('<details class="nav-section" open>\n<summary class="nav-heading">Books — by List</summary>');
    expect(nav).toContain('class="active"');
    for (const report of LEGACY_BOOK_LIST_REPORTS) {
      expect(nav).not.toContain(`href="../${report.id}.html"`);
    }
  });

  it('puts the list histograms report in the Lists nav before the special reports', () => {
    expect(LIST_HISTOGRAMS_REPORT).toMatchObject({
      id: 'lists/histograms',
      title: 'Lists — Histograms',
      navLabel: 'Histograms',
    });
    const nav = renderNav(buildNav(), LIST_HISTOGRAMS_REPORT.id, '../');
    const latest = nav.indexOf('href="../lists/latest-created.html"');
    const histograms = nav.indexOf(`href="../${LIST_HISTOGRAMS_REPORT.id}.html"`);
    const updated = nav.indexOf(`href="../${LIST_UPDATED_REPORT.id}.html"`);
    expect(histograms).toBeGreaterThan(latest);
    expect(updated).toBeGreaterThan(histograms);
    expect(nav).toContain(
      `<a class="active" title="${LIST_HISTOGRAMS_REPORT.navLabel}" href="../${LIST_HISTOGRAMS_REPORT.id}.html">histograms</a>`,
    );
    expect(nav).not.toContain(`>${LIST_HISTOGRAMS_REPORT.navLabel}</a>`);
  });

  it('loads list-book reports with active-row, freshness, and tie guards', () => {
    const db = getDb();
    const stamp = '2026-11-11T00:00:00.000Z';
    const stale = '2026-11-01T00:00:00.000Z';
    const bookIds = ['9001', '9002', '9010', '9011', '9012', '9013', '9020'];
    const listIds = ['8001', '8002', '8003', '8004', '8005'];
    const insertBook = db.prepare('INSERT INTO books (id, title, author, author_id, ratings, last_updated) VALUES (?, ?, ?, ?, ?, ?)');
    const insertMeta = db.prepare('INSERT INTO list_meta (list_id, num_books, num_voters, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)');
    const insertScrape = db.prepare('INSERT INTO list_scrapes (list_id, list_name, first_scraped, last_scraped, num_scraped, num_books_scraped, reachable_capped) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const insertMembership = db.prepare('INSERT INTO list_books (list_id, book_id, first_seen, last_seen, gone_at, votes, score, position, reported_rank) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const add = (
      listId: string,
      bookId: string,
      votes: number | null,
      score: number | null,
      position: number,
      reportedRank: number,
      goneAt: string | null = null,
      seenAt = stamp,
    ) => insertMembership.run(listId, bookId, stamp, seenAt, goneAt, votes, score, position, reportedRank);

    try {
      for (const [id, title, ratings] of [
        ['9001', 'List Book One', 100],
        ['9002', 'List Book Two', 10],
        ['9010', 'List Book Ten', 50],
        ['9011', 'List Book Gone', 10],
        ['9012', 'List Book Null', 5],
        ['9013', 'List Book Zero', 5],
        ['9020', 'Score Tie Book', 100],
      ]) insertBook.run(id, title, 'Fixture Author', '77', ratings, stamp);
      insertMeta.run('8001', 500, 100, stamp, stamp);
      insertMeta.run('8002', 500, 100, stamp, stamp);
      insertMeta.run('8003', 50, 10, stamp, stamp);
      insertMeta.run('8004', 500, 100, stamp, stale);
      insertMeta.run('8005', 500, 100, stamp, stamp);
      insertScrape.run('8001', 'Alpha List', stamp, stamp, 1, 500, 0);
      insertScrape.run('8002', 'Beta List', stamp, stamp, 1, 500, 0);
      insertScrape.run('8005', 'Capped List', stamp, stamp, 1, 500, 1);

      add('8001', '9001', 32, 3070, 1, 1);
      add('8002', '9001', 8, 100, 4, 4);
      add('8001', '9002', 32, 3070, 2, 2);
      add('8002', '9002', 28, 100, 5, 5);
      add('8005', '9010', 10, 200, 1, 3);
      add('8003', '9010', 5, 50, 2, 4); // num_voters < 50: share excluded
      add('8004', '9001', 20, 500, 6, 6); // stale denominator: share excluded
      add('8001', '9010', 101, 10, 7, 7); // votes > num_voters: share excluded
      add('8005', '9011', 50, 9999, 1, 1, stale); // gone: excluded everywhere
      add('8005', '9012', null, null, 8, 8); // null metrics
      add('8002', '9012', 1, 100, 9, 9);
      add('8001', '9013', 0, 300, 10, 10); // votes < 1: share excluded
      add('8002', '9020', 40, 3070, 3, 3);

      const ids = (kind: Parameters<typeof loadBookListReportRows>[0]) =>
        loadBookListReportRows(kind).map((row) => row.bookId);
      expect(ids('most-lists')).toEqual(['9001', '9010', '9002', '9012', '9013', '9020']);
      expect(ids('most-list-votes')).toEqual(['9010', '9001', '9002', '9020', '9012', '9013']);
      expect(ids('highest-list-score')).toEqual(['9020', '9001', '9002', '9013', '9010', '9012']);

      const mostListsRows = loadBookListReportRows('most-lists');
      const mostVotesRows = loadBookListReportRows('most-list-votes');
      expect(mostListsRows[0]).toMatchObject({ bookId: '9001', listCount: 3, ratings: 100 });
      expect(mostVotesRows[0]).toMatchObject({ bookId: '9010', totalVotes: 116, ratings: 50 });

      const scoreRows = loadBookListReportRows('highest-list-score');
      expect(scoreRows[0]).toMatchObject({
        bookId: '9020', score: 3070, votes: 40, voteShare: 0.4,
        listId: '8002', listName: 'Beta List', reportedRank: 3, position: 3,
      });
      expect(scoreRows.find((row) => row.bookId === '9013')).toMatchObject({ votes: 0, voteShare: null, score: 300 });
      expect(scoreRows.every((row) => row.score !== null)).toBe(true);

      const shareRows = loadBookListReportRows('highest-vote-share');
      expect(shareRows.map((row) => `${row.bookId}/${row.listId}`)).toEqual([
        '9020/8002', '9001/8001', '9002/8001', '9002/8002', '9010/8005', '9001/8002', '9012/8002',
      ]);
      expect(shareRows[0]).toMatchObject({ votes: 40, numVoters: 100, voteShare: 0.4 });
      expect(shareRows.every((row) => row.votes !== null && row.votes >= 1
        && row.numVoters !== null && row.numVoters >= 50 && row.votes <= row.numVoters)).toBe(true);
      expect(shareRows.some((row) => row.bookId === '9010' && row.listId === '8003')).toBe(false);
      expect(shareRows.some((row) => row.bookId === '9010' && row.listId === '8001')).toBe(false);
      expect(shareRows.some((row) => row.bookId === '9001' && row.listId === '8004')).toBe(false);
      expect(shareRows.some((row) => row.bookId === '9013')).toBe(false);

      const ratioRows = loadBookListReportRows('votes-vs-ratings');
      expect(ratioRows.map((row) => row.bookId)).toEqual(['9002', '9010']);
      expect(ratioRows[0]).toMatchObject({ listCount: 2, totalVotes: 60, ratings: 10 });
      expect(ratioRows[1]).toMatchObject({ listCount: 1, totalVotes: 101, ratings: 50 });
      expect(ratioRows.every((row) => row.ratings !== null && row.ratings > 0)).toBe(true);
      expect(ratioRows.every((row) => row.listId === null && row.reportedRank === null && row.position === null)).toBe(true);
      expect(ratioRows.some((row) => row.bookId === '9011')).toBe(false); // gone
      expect(ratioRows.some((row) => row.bookId === '9013')).toBe(false); // zero votes
      expect(ratioRows.some((row) => row.bookId === '9001')).toBe(false); // votes <= ratings

      const summary = loadListBookReportSummary();
      expect(summary).toMatchObject({ activeMemberships: 12, cappedLists: 1 });
      const intro = renderBookListReportIntro('highest-vote-share', summary);
      expect(intro).toContain('12 active list-book memberships');
      expect(intro).toContain("Goodreads' reachable 100-page cap");
      expect(intro).toContain('shares do not sum to 100%');
      expect(renderBookListReportIntro('most-lists', summary)).toContain('Click a column heading to sort.');
      expect(renderBookListReportIntro('most-list-votes', summary)).toContain('Click a column heading to sort.');
      expect(renderBookListReportIntro('votes-vs-ratings', summary)).toContain('Click a column heading to sort.');
      const table = renderBookListReportTable(shareRows, 'highest-vote-share');
      expect(table).toContain('<table id="book-list-highest-vote-share-table">');
      expect(table).toContain('<th class="num">Vote share</th>');
      expect(table).toContain('40.0%');
      expect(table).toContain('Capped List');

      const mostListsTable = renderBookListReportTable(mostListsRows, 'most-lists');
      expect(mostListsTable).toContain('<table id="book-list-most-lists-table" data-default-sort="lists">');
      expect(mostListsTable).toContain('data-sort="lists"');
      expect(mostListsTable).toContain('data-sort="ratings"');
      expect(mostListsTable).toContain('data-ratings="100"');
      expect(mostListsTable).toContain('<th class="num"><button type="button" class="sort-btn" data-sort="ratings">Ratings');
      expect(mostListsTable).not.toContain('data-sort="listRatingRatio"');
      const mostVotesTable = renderBookListReportTable(mostVotesRows, 'most-list-votes');
      expect(mostVotesTable).toContain('<table id="book-list-most-list-votes-table" data-default-sort="votes">');
      expect(mostVotesTable).toContain('data-votes="116"');
      expect(mostVotesTable).toContain('data-ratings="50"');
      expect(mostVotesTable).not.toContain('data-sort="listRatingRatio"');

      const ratioIntro = renderBookListReportIntro('votes-vs-ratings', summary);
      expect(ratioIntro).toContain('One row per book');
      expect(ratioIntro).toContain('Votes are summed across those lists');
      expect(ratioIntro).toContain('candidate flag');
      const ratioTable = renderBookListReportTable(ratioRows, 'votes-vs-ratings');
      expect(ratioTable).toContain('<table id="book-list-votes-vs-ratings-table" data-default-sort="lists">');
      expect(ratioTable).toContain('data-sort="ratings"');
      expect(ratioTable).toContain('data-sort="lists"');
      expect(ratioTable).toContain('data-sort="votes"');
      expect(ratioTable).toContain('data-lists="2"');
      expect(ratioTable).toContain('data-votes="101"');
      expect(ratioTable).not.toContain('data-list-id=');
      expect(ratioTable).not.toContain('Reported rank');
    } finally {
      db.prepare(`DELETE FROM list_books WHERE list_id IN (${listIds.map(() => '?').join(', ')})`).run(...listIds);
      db.prepare(`DELETE FROM list_scrapes WHERE list_id IN (${listIds.map(() => '?').join(', ')})`).run(...listIds);
      db.prepare(`DELETE FROM list_meta WHERE list_id IN (${listIds.map(() => '?').join(', ')})`).run(...listIds);
      db.prepare(`DELETE FROM books WHERE id IN (${bookIds.map(() => '?').join(', ')})`).run(...bookIds);
    }
  });

  it('splits most-lists, most-list-votes, and ratio reports at 1k and 100k ratings', () => {
    const db = getDb();
    const stamp = '2026-11-11T00:00:00.000Z';
    const bookIds = ['9301', '9302', '9303', '9304', '9305'];
    const listIds = ['8301'];
    const insertBook = db.prepare('INSERT INTO books (id, title, author, author_id, ratings, last_updated) VALUES (?, ?, ?, ?, ?, ?)');
    const insertMembership = db.prepare('INSERT INTO list_books (list_id, book_id, first_seen, last_seen, gone_at, votes, score, position, reported_rank) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');

    try {
      insertBook.run('9301', 'Low Ratings', 'Author', '1', 500, stamp);
      insertBook.run('9302', 'Mid Ratings', 'Author', '1', 1000, stamp);
      insertBook.run('9303', 'Unknown Ratings', 'Author', '1', null, stamp);
      insertBook.run('9304', 'Zero Ratings', 'Author', '1', 0, stamp);
      insertBook.run('9305', 'High Ratings', 'Author', '1', 100000, stamp);
      insertMembership.run('8301', '9301', stamp, stamp, null, 5, 50, 1, 1);
      insertMembership.run('8301', '9302', stamp, stamp, null, 10, 90, 2, 2);
      insertMembership.run('8301', '9303', stamp, stamp, null, 3, 30, 3, 3);
      insertMembership.run('8301', '9304', stamp, stamp, null, 1, 10, 4, 4);
      insertMembership.run('8301', '9305', stamp, stamp, null, 20, 80, 5, 5);

      const ids = (kind: Parameters<typeof loadBookListReportRows>[0]) =>
        loadBookListReportRows(kind).map((row) => row.bookId);

      expect(ids('most-lists-under-1000-ratings')).toEqual(['9301', '9303', '9304']);
      expect(ids('most-lists-1000-99999-ratings')).toEqual(['9302']);
      expect(ids('most-lists-100000-plus-ratings')).toEqual(['9305']);
      expect(ids('most-list-votes-under-1000-ratings')).toEqual(['9301', '9303', '9304']);
      expect(ids('most-list-votes-1000-99999-ratings')).toEqual(['9302']);
      expect(ids('most-list-votes-100000-plus-ratings')).toEqual(['9305']);

      // Old 1k+ URLs keep their original >=1000 scope for bookmarks.
      expect(ids('most-lists-1000-plus-ratings')).toEqual(['9302', '9305']);
      expect(ids('most-list-votes-1000-plus-ratings')).toEqual(['9305', '9302']);
      // The original combined reports still cover every bucket.
      expect(ids('most-lists')).toEqual(['9301', '9302', '9303', '9304', '9305']);
      expect(ids('most-list-votes')).toEqual(['9305', '9302', '9301', '9303', '9304']);
      // highest-list-score is deliberately unchanged by the split.
      expect(ids('highest-list-score')).toEqual(['9302', '9305', '9301', '9303', '9304']);

      const summary = loadListBookReportSummary();
      const underIntro = renderBookListReportIntro('most-lists-under-1000-ratings', summary);
      expect(underIntro).toContain('fewer than 1,000 cached Goodreads ratings');
      expect(underIntro).toContain('treated as 0');
      const midIntro = renderBookListReportIntro('most-list-votes-1000-99999-ratings', summary);
      expect(midIntro).toContain('1,000–99,999 cached Goodreads ratings');
      const highIntro = renderBookListReportIntro('most-lists-100000-plus-ratings', summary);
      expect(highIntro).toContain('100,000 or more cached Goodreads ratings');
      const legacyIntro = renderBookListReportIntro('most-list-votes-1000-plus-ratings', summary);
      expect(legacyIntro).toContain('1,000 or more cached Goodreads ratings');
      expect(renderBookListReportIntro('highest-list-score', summary)).not.toContain('cached Goodreads ratings are included');

      const underTable = renderBookListReportTable(
        loadBookListReportRows('most-lists-under-1000-ratings'),
        'most-lists-under-1000-ratings',
      );
      expect(underTable).toContain('<table id="book-list-most-lists-under-1000-ratings-table" data-default-sort="lists">');
      expect(underTable).toContain('data-ratings="500"');
      expect(underTable).toContain('data-sort="listRatingRatio"');
      expect(underTable).toContain('data-list-rating-ratio="0.2"');
      expect(underTable).toContain('>0.20</td>');
      const midTable = renderBookListReportTable(
        loadBookListReportRows('most-list-votes-1000-99999-ratings'),
        'most-list-votes-1000-99999-ratings',
      );
      expect(midTable).toContain('<table id="book-list-most-list-votes-1000-99999-ratings-table" data-default-sort="votes">');
      expect(midTable).toContain('data-votes="10"');
      expect(midTable).toContain('data-list-rating-ratio="0.1"');
      expect(midTable).toContain('>0.10</td>');
      const highTable = renderBookListReportTable(
        loadBookListReportRows('most-lists-100000-plus-ratings'),
        'most-lists-100000-plus-ratings',
      );
      expect(highTable).toContain('<table id="book-list-most-lists-100000-plus-ratings-table" data-default-sort="lists">');
      expect(highTable).toContain('data-ratings="100000"');
      expect(highTable).toContain('data-list-rating-ratio="0.001"');
      const legacyTable = renderBookListReportTable(
        loadBookListReportRows('most-list-votes-1000-plus-ratings'),
        'most-list-votes-1000-plus-ratings',
      );
      expect(legacyTable).toContain('<table id="book-list-most-list-votes-1000-plus-ratings-table" data-default-sort="votes">');
      expect(legacyTable).toContain('data-votes="10"');
    } finally {
      db.prepare(`DELETE FROM list_books WHERE list_id IN (${listIds.map(() => '?').join(', ')})`).run(...listIds);
      db.prepare(`DELETE FROM books WHERE id IN (${bookIds.map(() => '?').join(', ')})`).run(...bookIds);
    }
  });

  it('ranks the highest list/rating ratio in all three rating buckets', () => {
    const db = getDb();
    const stamp = '2026-11-11T00:00:00.000Z';
    const stale = '2026-10-01T00:00:00.000Z';
    const bookIds = ['9401', '9402', '9403', '9404', '9405', '9406', '9407'];
    const listIds = ['8401', '8402', '8403'];
    const insertBook = db.prepare('INSERT INTO books (id, title, author, author_id, ratings, last_updated) VALUES (?, ?, ?, ?, ?, ?)');
    const insertMembership = db.prepare('INSERT INTO list_books (list_id, book_id, first_seen, last_seen, gone_at, votes, score, position, reported_rank) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');

    try {
      insertBook.run('9401', 'Ratio Low A', 'Author', '1', 100, stamp);
      insertBook.run('9402', 'Ratio Low B', 'Author', '1', 500, stamp);
      insertBook.run('9403', 'Ratio Mid A', 'Author', '1', 1000, stamp);
      insertBook.run('9404', 'Ratio Mid B', 'Author', '1', 2000, stamp);
      insertBook.run('9405', 'Ratio Unknown', 'Author', '1', null, stamp);
      insertBook.run('9406', 'Ratio Zero', 'Author', '1', 0, stamp);
      insertBook.run('9407', 'Ratio High', 'Author', '1', 100000, stamp);

      const add = (listId: string, bookId: string, goneAt: string | null = null) =>
        insertMembership.run(listId, bookId, stamp, stamp, goneAt, null, null, 1, 1);
      add('8401', '9401');
      add('8402', '9401');
      add('8403', '9401', stale); // gone membership must not raise the ratio
      add('8401', '9402');
      add('8401', '9403');
      add('8402', '9403');
      add('8403', '9403');
      add('8401', '9404');
      add('8401', '9405'); // no rating count: no ratio
      add('8401', '9406'); // zero rating count: no ratio
      add('8401', '9407');

      const underKind = 'highest-list-rating-ratio-under-1000-ratings';
      const midKind = 'highest-list-rating-ratio-1000-99999-ratings';
      const highKind = 'highest-list-rating-ratio-100000-plus-ratings';
      const legacyKind = 'highest-list-rating-ratio-1000-plus-ratings';
      const underRows = loadBookListReportRows(underKind);
      const midRows = loadBookListReportRows(midKind);
      const highRows = loadBookListReportRows(highKind);
      const legacyRows = loadBookListReportRows(legacyKind);
      expect(underRows.map((row) => row.bookId)).toEqual(['9401', '9402']);
      expect(midRows.map((row) => row.bookId)).toEqual(['9403', '9404']);
      expect(highRows.map((row) => row.bookId)).toEqual(['9407']);
      expect(legacyRows.map((row) => row.bookId)).toEqual(['9403', '9404', '9407']);
      expect(underRows[0]).toMatchObject({ listCount: 2, ratings: 100 });
      expect(midRows[0]).toMatchObject({ listCount: 3, ratings: 1000 });
      expect(highRows[0]).toMatchObject({ listCount: 1, ratings: 100000 });
      expect(underRows.every((row) => row.ratings !== null && row.ratings < 1000)).toBe(true);
      expect(midRows.every((row) => row.ratings !== null && row.ratings >= 1000 && row.ratings < 100000)).toBe(true);
      expect(highRows.every((row) => row.ratings !== null && row.ratings >= 100000)).toBe(true);

      const summary = loadListBookReportSummary();
      const underIntro = renderBookListReportIntro(underKind, summary);
      expect(underIntro).toContain('1–999 cached Goodreads ratings');
      expect(underIntro).toContain('cannot have a ratio and are excluded');
      expect(underIntro).toContain('lists per 100 ratings');
      expect(underIntro).toContain('Click a column heading to sort.');
      const midIntro = renderBookListReportIntro(midKind, summary);
      expect(midIntro).toContain('1,000–99,999 cached Goodreads ratings');
      expect(midIntro).toContain('lists per 100 ratings');
      const highIntro = renderBookListReportIntro(highKind, summary);
      expect(highIntro).toContain('100,000 or more cached Goodreads ratings');
      expect(highIntro).toContain('lists per 100 ratings');
      expect(renderBookListReportIntro(legacyKind, summary)).toContain('1,000 or more cached Goodreads ratings');

      const underTable = renderBookListReportTable(underRows, underKind);
      expect(underTable).toContain(`<table id="book-list-${underKind}-table" data-default-sort="listRatingRatio">`);
      expect(underTable).toContain('<th class="num"><button type="button" class="sort-btn" data-sort="listRatingRatio">List rating ratio');
      expect(underTable).toContain('data-sort="lists"');
      expect(underTable).toContain('data-sort="ratings"');
      expect(underTable).toContain('data-list-rating-ratio="2"');
      expect(underTable).toContain('>2.00</td>');
      expect(underTable).toContain('data-lists="2"');
      expect(underTable).toContain('data-ratings="100"');
      expect(underTable).not.toContain('9405');
      expect(underTable).not.toContain('9406');

      const midTable = renderBookListReportTable(midRows, midKind);
      expect(midTable).toContain(`<table id="book-list-${midKind}-table" data-default-sort="listRatingRatio">`);
      expect(midTable).toContain('data-list-rating-ratio="0.3"');
      expect(midTable).toContain('>0.30</td>');
      expect(midTable).toContain('data-list-rating-ratio="0.05"');
      expect(midTable).toContain('>0.05</td>');
      const highTable = renderBookListReportTable(highRows, highKind);
      expect(highTable).toContain(`<table id="book-list-${highKind}-table" data-default-sort="listRatingRatio">`);
      expect(highTable).toContain('data-list-rating-ratio="0.001"');
      const legacyTable = renderBookListReportTable(legacyRows, legacyKind);
      expect(legacyTable).toContain(`<table id="book-list-${legacyKind}-table" data-default-sort="listRatingRatio">`);
      expect(legacyTable).toContain('data-list-rating-ratio="0.3"');
    } finally {
      db.prepare(`DELETE FROM list_books WHERE list_id IN (${listIds.map(() => '?').join(', ')})`).run(...listIds);
      db.prepare(`DELETE FROM books WHERE id IN (${bookIds.map(() => '?').join(', ')})`).run(...bookIds);
    }
  });

  it('loads high-rank-on-popular-lists with list-size, voter, and list-count guards', () => {
    const db = getDb();
    const stamp = '2026-11-11T00:00:00.000Z';
    const stale = '2026-11-01T00:00:00.000Z';
    const bookIds = ['9101', '9102', '9103', '9104'];
    const listIds = ['8101', '8102', '8103', '8104', '8105', '8106'];
    const insertBook = db.prepare('INSERT INTO books (id, title, author, author_id, ratings, last_updated) VALUES (?, ?, ?, ?, ?, ?)');
    const insertMeta = db.prepare('INSERT INTO list_meta (list_id, num_books, num_voters, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)');
    const insertScrape = db.prepare('INSERT INTO list_scrapes (list_id, list_name, first_scraped, last_scraped, num_scraped, num_books_scraped, reachable_capped) VALUES (?, ?, ?, ?, ?, ?, ?)');
    const insertMembership = db.prepare('INSERT INTO list_books (list_id, book_id, first_seen, last_seen, gone_at, votes, score, position, reported_rank) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const add = (
      listId: string,
      bookId: string,
      votes: number,
      score: number,
      position: number,
      reportedRank: number,
      goneAt: string | null = null,
    ) => insertMembership.run(listId, bookId, stamp, stamp, goneAt, votes, score, position, reportedRank);

    try {
      insertBook.run('9101', 'Popular Top', 'Fixture Author', '77', 5000, stamp);
      insertBook.run('9102', 'One List Top', 'Fixture Author', '77', 100, stamp);
      insertBook.run('9103', 'Gone Top', 'Fixture Author', '77', 100, stamp);
      insertBook.run('9104', 'Two List Top', 'Fixture Author', '77', 200, stamp);
      insertMeta.run('8101', 10000, 20000, stamp, stamp);
      insertMeta.run('8102', 5000, 8000, stamp, stamp);
      insertMeta.run('8103', 200, 5000, stamp, stamp); // too few books
      insertMeta.run('8104', 10000, 100, stamp, stamp); // too few voters
      insertMeta.run('8105', 10000, 15000, stamp, stamp);
      insertMeta.run('8106', 10000, 15000, stamp, stale); // stale denominator: excluded
      insertScrape.run('8101', 'Huge List One', stamp, stamp, 1, 10000, 0);
      insertScrape.run('8102', 'Huge List Two', stamp, stamp, 1, 5000, 0);
      insertScrape.run('8105', 'Capped Huge List', stamp, stamp, 1, 10000, 1);

      add('8101', '9101', 100, 10000, 1, 5);
      add('8102', '9101', 60, 6000, 1, 2);
      add('8105', '9101', 40, 4000, 1, 3);
      add('8103', '9101', 10, 1000, 1, 1); // too few books on the list
      add('8104', '9101', 10, 1000, 1, 1); // too few voters on the list
      add('8106', '9101', 10, 1000, 1, 1); // stale list metadata: excluded
      add('8101', '9102', 5, 500, 1, 1); // only one qualifying list
      add('8102', '9102', 1, 100, 400, 400); // rank not in top 1%
      add('8101', '9103', 10, 1000, 1, 1, stale); // gone
      add('8102', '9103', 10, 1000, 1, 1, stale); // gone
      add('8101', '9104', 20, 2000, 1, 50); // 0.5% of 10,000 books
      add('8102', '9104', 10, 1000, 1, 10); // 0.2% of 5,000 books

      const rows = loadBookListReportRows('high-rank-on-popular-lists');
      expect(rows.map((row) => row.bookId)).toEqual(['9101', '9104']);
      expect(rows[0]).toMatchObject({
        listCount: 3, totalVotes: 200, bestRankPct: 0.0003, reportedRank: 3,
        ratings: 5000, listId: '8105', listName: 'Capped Huge List', numVoters: 15000,
      });
      expect(rows[1]).toMatchObject({
        listCount: 2, totalVotes: 30, bestRankPct: 0.002, reportedRank: 10, listId: '8102',
      });
      expect(rows.every((row) => row.listCount !== null && row.listCount >= LIST_BOOK_POPULAR_MIN_LISTS)).toBe(true);

      const summary = loadListBookReportSummary();
      expect(summary).toMatchObject({ popularLists: 4, trackedPopularLists: 3 });
      const intro = renderBookListReportIntro('high-rank-on-popular-lists', summary);
      expect(intro).toContain('4 list(s) have metadata loaded with at least 1,000 books and 1,000 voters');
      expect(intro).toContain('3 of those have fresh metadata and a tracked membership in the top 1%');
      expect(intro).toContain('older scrapes cannot be reconstructed');
      expect(intro).toContain('Click a column heading to sort.');
      const table = renderBookListReportTable(rows, 'high-rank-on-popular-lists');
      expect(table).toContain('<table id="book-list-high-rank-on-popular-lists-table" data-default-sort="ratio">');
      expect(table).toContain('<th class="num"><button type="button" class="sort-btn" data-sort="ratio">Votes / ratings');
      const highRankSortFields = ['lists', 'votes', 'ratings', 'rank', 'rankPct', 'ratio', 'voters', 'lastSeen'];
      for (const field of highRankSortFields) {
        expect(table).toContain(`data-sort="${field}"`);
      }
      expect(table).not.toContain('data-sort="listRatingRatio"');
      expect(table).toContain('data-lists="3"');
      expect(table).toContain('data-rank="3"');
      expect(table).toContain('data-rank-pct="0.0003"');
      expect(table).toContain('data-votes="200"');
      expect(table).toContain('data-ratings="5000"');
      expect(table).toContain('data-ratio="0.04"');
      expect(table).toContain('data-voters="15000"');
      expect(table).toContain('data-last-seen="2026-11-11T00:00:00.000Z"');
      expect(table).toContain('0.03%');
      expect(table).toContain('0.04×');
      expect(table).toContain('Capped Huge List');
    } finally {
      db.prepare(`DELETE FROM list_books WHERE list_id IN (${listIds.map(() => '?').join(', ')})`).run(...listIds);
      db.prepare(`DELETE FROM list_scrapes WHERE list_id IN (${listIds.map(() => '?').join(', ')})`).run(...listIds);
      db.prepare(`DELETE FROM list_meta WHERE list_id IN (${listIds.map(() => '?').join(', ')})`).run(...listIds);
      db.prepare(`DELETE FROM books WHERE id IN (${bookIds.map(() => '?').join(', ')})`).run(...bookIds);
    }
  });

  it('sorts the per-book rollup tables by ratings with the client script', () => {
    type FakeEl = {
      attrs: Record<string, string>;
      rows: FakeEl[];
      textContent: string;
      getAttribute: (name: string) => string | null;
      addEventListener: (type: string, fn: () => void) => void;
      click: () => void;
      querySelector: (selector: string) => FakeEl | null;
      querySelectorAll: (selector: string) => FakeEl[];
      appendChild: (child: FakeEl) => void;
    };
    const leaf = (): FakeEl => ({
      attrs: {}, rows: [], textContent: '', getAttribute: () => null,
      addEventListener: () => {}, click: () => {}, querySelector: () => null,
      querySelectorAll: () => [], appendChild: () => {},
    });
    const el = (attrs: Record<string, string> = {}, options: { buttons?: FakeEl[]; tbody?: FakeEl } = {}): FakeEl => {
      const handlers: Array<() => void> = [];
      const arrow = leaf();
      const node: FakeEl = {
        attrs,
        rows: [],
        textContent: '',
        getAttribute: (name) => (name in attrs ? attrs[name] : null),
        addEventListener: (_type, fn) => handlers.push(fn),
        click: () => handlers.forEach((fn) => fn()),
        querySelector: (selector) => (selector === 'tbody' ? (options.tbody ?? null) : selector === '.sort-arrow' ? arrow : null),
        querySelectorAll: (selector) => (selector === '[data-sort]' ? (options.buttons ?? []) : []),
        appendChild: (child) => {
          const index = node.rows.indexOf(child);
          if (index !== -1) node.rows.splice(index, 1);
          node.rows.push(child);
        },
      };
      return node;
    };
    expect(BOOK_LIST_SORT_SCRIPT).toContain(JSON.stringify(BOOK_LIST_SORT_ATTRIBUTES));

    const rows = [
      { bookId: 'b', listCount: 5, totalVotes: 25, ratings: 50 },
      { bookId: 'c', listCount: 3, totalVotes: 40, ratings: 500 },
      { bookId: 'a', listCount: 2, totalVotes: 10, ratings: 100 },
    ] as Parameters<typeof renderBookListReportTable>[0];
    const html = renderBookListReportTable(rows, 'most-lists-under-1000-ratings');
    const buttons = [...html.matchAll(/data-sort="([^"]+)"/g)].map((match) => el({ 'data-sort': match[1] }));
    const bodyRows = [...html.matchAll(/<tr data-book-id="([^"]+)"([^>]*)>/g)].map((match) => {
      const attrs: Record<string, string> = { 'data-book-id': match[1] };
      for (const attr of match[2].matchAll(/data-([a-z-]+)="([^"]*)"/g)) attrs[`data-${attr[1]}`] = attr[2];
      return el(attrs);
    });
    expect(bodyRows).toHaveLength(3);
    expect(buttons.map((button) => button.attrs['data-sort'])).toEqual([
      'lists',
      'ratings',
      'listRatingRatio',
    ]);
    expect(html).toContain('data-list-rating-ratio="10"');

    const tbody = el();
    tbody.rows = bodyRows;
    const table = el({ 'data-default-sort': 'lists' }, { buttons, tbody });
    const originalDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      querySelector: (selector: string) => (selector.includes('book-list-') ? table : null),
    };
    try {
      new Function(BOOK_LIST_SORT_SCRIPT)();
      const order = () => tbody.rows.map((row) => row.attrs['data-book-id']);
      const click = (field: string) => buttons.find((button) => button.attrs['data-sort'] === field)!.click();
      expect(order()).toEqual(['b', 'c', 'a']);
      click('ratings');
      expect(order()).toEqual(['c', 'a', 'b']);
      click('ratings');
      expect(order()).toEqual(['b', 'a', 'c']);
      click('lists');
      expect(order()).toEqual(['b', 'c', 'a']);
      click('listRatingRatio');
      expect(order()).toEqual(['b', 'a', 'c']);
      click('listRatingRatio');
      expect(order()).toEqual(['c', 'a', 'b']);

      const rankRows = [
        { bookId: '2', listCount: 3, totalVotes: 20, ratings: 1000, reportedRank: 1, bestRankPct: 0.0001, numVoters: 5000, lastSeen: '2026-11-03T00:00:00.000Z' },
        { bookId: '10', listCount: 2, totalVotes: 60, ratings: 100, reportedRank: 2, bestRankPct: 0.0002, numVoters: 2000, lastSeen: '2026-11-02T00:00:00.000Z' },
        { bookId: '1', listCount: 4, totalVotes: 10, ratings: 500, reportedRank: 3, bestRankPct: 0.0003, numVoters: 1000, lastSeen: '2026-11-01T00:00:00.000Z' },
      ] as Parameters<typeof renderBookListReportTable>[0];
      const rankHtml = renderBookListReportTable(rankRows, 'high-rank-on-popular-lists');
      expect(rankHtml).toContain('data-default-sort="ratio"');
      const rankButtons = [...rankHtml.matchAll(/data-sort="([^"]+)"/g)].map((match) => el({ 'data-sort': match[1] }));
      expect([...rankButtons.map((button) => button.attrs['data-sort'])].sort())
        .toEqual([
          'lastSeen',
          'lists',
          'rank',
          'rankPct',
          'ratings',
          'ratio',
          'voters',
          'votes',
        ]);
      const rankBodyRows = [...rankHtml.matchAll(/<tr data-book-id="([^"]+)"([^>]*)>/g)].map((match) => {
        const attrs: Record<string, string> = { 'data-book-id': match[1] };
        for (const attr of match[2].matchAll(/data-([a-z-]+)="([^"]*)"/g)) attrs[`data-${attr[1]}`] = attr[2];
        return el(attrs);
      });
      const rankTbody = el();
      rankTbody.rows = rankBodyRows;
      const rankTable = el({ 'data-default-sort': 'ratio' }, { buttons: rankButtons, tbody: rankTbody });
      (globalThis as { document?: unknown }).document = {
        querySelector: (selector: string) => (selector.includes('book-list-') ? rankTable : null),
      };
      new Function(BOOK_LIST_SORT_SCRIPT)();
      const rankOrder = () => rankTbody.rows.map((row) => row.attrs['data-book-id']);
      const clickRank = (field: string) => rankButtons.find((button) => button.attrs['data-sort'] === field)!.click();
      expect(rankOrder()).toEqual(['10', '1', '2']);
      clickRank('lists');
      expect(rankOrder()).toEqual(['1', '2', '10']);
      clickRank('rank');
      expect(rankOrder()).toEqual(['1', '10', '2']);
      clickRank('ratio');
      expect(rankOrder()).toEqual(['10', '1', '2']);
      clickRank('ratio');
      expect(rankOrder()).toEqual(['1', '2', '10']);
      clickRank('lastSeen');
      expect(rankOrder()).toEqual(['2', '10', '1']);
    } finally {
      (globalThis as { document?: unknown }).document = originalDocument;
    }
  });

  it('loads only changed lists, newest first', () => {
    const db = getDb();
    const ids = ['upd-new', 'upd-no-count', 'upd-old', 'upd-tie-a', 'upd-tie-b'];
    const holes = ids.map(() => '?').join(', ');
    const insertMeta = db.prepare(`
      INSERT INTO list_meta (
        list_id, num_books, num_voters, num_likes, created_at, created_at_raw,
        creator_id, creator_name, meta_missing, is_static, num_changed,
        last_changed, first_seen, last_seen
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertScrape = db.prepare(`
      INSERT INTO list_scrapes (list_id, list_name, first_scraped, last_scraped, num_scraped, num_books_scraped)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const stamp = '2026-11-01T00:00:00Z';

    try {
      db.prepare(`DELETE FROM list_meta WHERE list_id IN (${holes})`).run(...ids);
      db.prepare(`DELETE FROM list_scrapes WHERE list_id IN (${holes})`).run(...ids);

      insertMeta.run('upd-new', 10, 1, 0, '2020-01-01', 'January 1st, 2020', '1', 'Alice', 0, 0, 0, null, stamp, stamp);
      insertMeta.run('upd-no-count', 10, 1, 0, '2020-01-01', 'January 1st, 2020', '1', 'Alice', 0, 0, 0, '2026-11-22T00:00:00Z', stamp, stamp);
      insertMeta.run('upd-old', 20, 2, 1, '2019-01-01', 'January 1st, 2019', '2', 'Bob', 0, 0, 2, '2026-11-20T00:00:00Z', stamp, stamp);
      insertMeta.run('upd-tie-a', 30, 3, 2, '2018-01-01', 'January 1st, 2018', '3', 'Carol', 1, 1, 3, '2026-11-21T00:00:00Z', stamp, stamp);
      insertMeta.run('upd-tie-b', 40, 4, null, null, null, null, 'deleted user', 0, 0, 1, '2026-11-21T00:00:00Z', stamp, stamp);

      insertScrape.run('upd-new', 'New List', stamp, stamp, 1, 10);
      insertScrape.run('upd-old', 'Old List', stamp, stamp, 1, 20);
      insertScrape.run('upd-tie-a', 'Tie A', stamp, stamp, 1, 30);

      const rows = loadListUpdatedRows();
      expect(rows.map((row) => row.listId)).toEqual(['upd-tie-a', 'upd-tie-b', 'upd-old']);
      expect(rows[0]).toMatchObject({
        title: 'Tie A',
        numBooks: 30,
        numVoters: 3,
        numLikes: 2,
        createdAt: '2018-01-01',
        creatorId: '3',
        creatorName: 'Carol',
        numChanged: 3,
        lastChanged: '2026-11-21T00:00:00Z',
      });
      expect(rows[1].title).toBe('upd-tie-b');
      expect(rows[1].numLikes).toBeNull();
      expect(rows[1].createdAt).toBeNull();
      expect(rows[1].creatorId).toBeNull();
      expect(loadListUpdatedRows(2).map((row) => row.listId)).toEqual(['upd-tie-a', 'upd-tie-b']);
    } finally {
      db.prepare(`DELETE FROM list_meta WHERE list_id IN (${holes})`).run(...ids);
      db.prepare(`DELETE FROM list_scrapes WHERE list_id IN (${holes})`).run(...ids);
    }
  });

  it('renders only the requested columns in the recently-updated table', () => {
    const rows = [
      listUpdatedRow({ listId: '100', title: 'Big & bold' }),
      listUpdatedRow({
        listId: '200',
        title: 'No Creator',
        numLikes: null,
        createdAt: null,
        creatorId: null,
        creatorName: 'deleted user',
        lastChanged: '2026-11-20T00:00:00Z',
      }),
    ];
    const html = renderListUpdatedTable(rows);

    for (const label of ['#', 'List', 'Created', 'Creator']) {
      expect(html).toContain(`>${label}</th>`);
    }
    for (const [field, label] of [
      ['lastChanged', 'Last changed'],
      ['numChanged', 'Changes'],
      ['numBooks', 'Books'],
      ['numVoters', 'Voters'],
      ['numLikes', 'Likes'],
    ]) {
      expect(html).toContain(`data-sort="${field}">${label} <span`);
    }
    for (const label of [
      'List ID', 'Created (raw)', 'Creator ID', 'Meta missing', 'Static', 'First seen', 'Last seen',
    ]) {
      expect(html).not.toContain(`>${label}</th>`);
    }
    for (const field of Object.keys(LIST_UPDATED_SORT_ATTRIBUTES)) {
      expect(html).toContain(`data-sort="${field}"`);
    }
    expect(html).toContain('<table id="list-updated-table" data-default-sort="lastChanged">');
    expect(html).toContain('data-list-id="100" data-last-changed="2026-11-21T00:00:00Z" data-changes="2" data-books="100" data-voters="10" data-likes="5"');
    expect(html).toContain('https://www.goodreads.com/list/show/100');
    expect(html).toContain('https://www.goodreads.com/list/created/1');
    expect(html).toContain('Big &amp; bold');
    expect(html.indexOf('Big &amp; bold')).toBeLessThan(html.indexOf('No Creator'));
    expect(html).toContain('deleted user');
    expect(html).not.toContain('list/created/deleted');
    expect(html).toContain('<td class="num">—</td>');
  });

  it('sorts the recently-updated table by change count, books, voters, and likes', () => {
    const rows = [
      listUpdatedRow({ listId: '1', title: 'A', numBooks: 10, numVoters: 300, numLikes: null, numChanged: 5, lastChanged: '2026-11-18T00:00:00Z' }),
      listUpdatedRow({ listId: '2', title: 'B', numBooks: 30, numVoters: 100, numLikes: 2, numChanged: 1, lastChanged: '2026-11-21T00:00:00Z' }),
      listUpdatedRow({ listId: '3', title: 'C', numBooks: 20, numVoters: 200, numLikes: 9, numChanged: 3, lastChanged: '2026-11-20T00:00:00Z' }),
    ];
    const html = renderListUpdatedTable(rows);

    interface FakeEl {
      attrs: Record<string, string>;
      getAttribute: (name: string) => string | null;
      addEventListener: (type: string, fn: () => void) => void;
      click: () => void;
      querySelector: (selector: string) => FakeEl | null;
      querySelectorAll: (selector: string) => FakeEl[];
      appendChild: (child: FakeEl) => void;
      rows: FakeEl[];
      textContent: string;
    }
    function elWithoutNesting(): FakeEl {
      return {
        attrs: {},
        getAttribute: () => null,
        addEventListener: () => {},
        click: () => {},
        querySelector: () => null,
        querySelectorAll: () => [],
        appendChild: () => {},
        rows: [],
        textContent: '',
      };
    }
    function el(attrs: Record<string, string> = {}, options: { buttons?: FakeEl[]; tbody?: FakeEl } = {}): FakeEl {
      const handlers: Array<() => void> = [];
      const arrow = elWithoutNesting();
      const node: FakeEl = {
        attrs,
        getAttribute: (name) => (name in attrs ? attrs[name] : null),
        addEventListener: (_type, fn) => handlers.push(fn),
        click: () => handlers.forEach((fn) => fn()),
        querySelector: (selector) => (selector === 'tbody' ? (options.tbody ?? null) : selector === '.sort-arrow' ? arrow : null),
        querySelectorAll: (selector) => (selector === '[data-sort]' ? (options.buttons ?? []) : []),
        appendChild: (child) => {
          const index = node.rows.indexOf(child);
          if (index !== -1) node.rows.splice(index, 1);
          node.rows.push(child);
        },
        rows: [],
        textContent: '',
      };
      return node;
    }

    const buttons = [...html.matchAll(/data-sort="([^"]+)"/g)].map((match) => el({ 'data-sort': match[1] }));
    const bodyRows = [...html.matchAll(/<tr data-list-id="([^"]+)"([^>]*)>/g)].map((match) => {
      const attrs: Record<string, string> = { 'data-list-id': match[1] };
      for (const attr of match[2].matchAll(/data-([a-z-]+)="([^"]*)"/g)) {
        attrs[`data-${attr[1]}`] = attr[2];
      }
      return el(attrs);
    });
    expect(bodyRows).toHaveLength(3);
    for (const field of Object.keys(LIST_UPDATED_SORT_ATTRIBUTES)) {
      expect(buttons.some((button) => button.attrs['data-sort'] === field)).toBe(true);
      const attr = LIST_UPDATED_SORT_ATTRIBUTES[field as keyof typeof LIST_UPDATED_SORT_ATTRIBUTES];
      expect(bodyRows[0].attrs[`data-${attr}`]).toBeDefined();
    }

    const tbody = el();
    tbody.rows = bodyRows;
    const table = el({ 'data-default-sort': 'lastChanged' }, { buttons, tbody });
    const originalDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      querySelector: (selector: string) => (selector === '#list-updated-table' ? table : null),
    };
    try {
      new Function(LIST_UPDATED_SORT_SCRIPT)();
      const order = () => tbody.rows.map((row) => row.attrs['data-list-id']);
      const click = (field: string) => buttons.find((button) => button.attrs['data-sort'] === field)!.click();

      click('numBooks');
      expect(order()).toEqual(['2', '3', '1']);
      click('numBooks');
      expect(order()).toEqual(['1', '3', '2']);
      click('numVoters');
      expect(order()).toEqual(['1', '3', '2']);
      click('numLikes');
      expect(order()).toEqual(['3', '2', '1']);
      click('numChanged');
      expect(order()).toEqual(['1', '3', '2']);
      click('lastChanged');
      expect(order()).toEqual(['2', '3', '1']);
      click('lastChanged');
      expect(order()).toEqual(['1', '3', '2']);
    } finally {
      (globalThis as { document?: unknown }).document = originalDocument;
    }
  });

  it('defines the sitemap-gap report directly after the updated report in the Lists nav', () => {
    expect(LIST_SITEMAP_GAP_REPORT).toMatchObject({
      id: 'lists/missing-from-sitemap',
      title: 'Lists — Missing From Sitemap',
      navLabel: 'Missing From Sitemap',
    });
    expect(LIST_SITEMAP_GAP_REPORT_LIMIT).toBe(2000);
    expect(DEFAULT_RECENT_ERROR_WINDOW_DAYS).toBe(30);
    expect(DEFAULT_MAX_RECENT_ERRORS).toBe(3);

    const nav = renderNav(buildNav(), LIST_SITEMAP_GAP_REPORT.id, '../');
    const updated = nav.indexOf(`href="../${LIST_UPDATED_REPORT.id}.html"`);
    const gap = nav.indexOf(`href="../${LIST_SITEMAP_GAP_REPORT.id}.html"`);
    const staticLists = nav.indexOf('href="../lists/static-lists.html"');
    expect(updated).toBeGreaterThanOrEqual(0);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(staticLists).toBeGreaterThanOrEqual(0);
    expect(staticLists).toBeLessThan(gap);
    expect(nav).toContain(
      `<a class="active" title="${LIST_SITEMAP_GAP_REPORT.navLabel}" href="../${LIST_SITEMAP_GAP_REPORT.id}.html">missing</a>`,
    );
    expect(nav).not.toContain(`>${LIST_SITEMAP_GAP_REPORT.navLabel}</a>`);
  });

  it('loads only verified sitemap gaps, newest sitemap first', () => {
    const db = getDb();
    const prefix = 'sg-';
    const cleanup = (): void => {
      db.prepare('DELETE FROM list_check_events WHERE list_id LIKE ?').run(`${prefix}%`);
      db.prepare('DELETE FROM list_checks WHERE list_id LIKE ?').run(`${prefix}%`);
      db.prepare('DELETE FROM list_sitemap_lists WHERE list_id LIKE ?').run(`${prefix}%`);
      db.prepare('DELETE FROM list_scrapes WHERE list_id LIKE ?').run(`${prefix}%`);
      db.prepare('DELETE FROM list_meta WHERE list_id LIKE ?').run(`${prefix}%`);
    };
    cleanup();
    db.prepare('DELETE FROM list_sitemap_snapshots').run();

    const stamp = '2026-11-01T00:00:00Z';
    const now = new Date('2026-11-30T00:00:00Z');
    const insertMeta = db.prepare(`
      INSERT INTO list_meta (
        list_id, num_books, num_voters, num_likes, created_at, created_at_raw,
        creator_id, creator_name, meta_missing, is_static, num_changed,
        last_changed, first_seen, last_seen
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertScrape = db.prepare(`
      INSERT INTO list_scrapes (list_id, list_name, first_scraped, last_scraped, num_scraped, num_books_scraped)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertSitemap = db.prepare(`
      INSERT INTO list_sitemap_lists (list_id, first_sitemap_date, last_sitemap_date, last_sitemap_lastmod)
      VALUES (?, ?, ?, ?)
    `);
    const insertCheck = db.prepare(`
      INSERT INTO list_checks (list_id, checked_at, source, outcome, http_status, error, last_verified_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    const insertEvent = db.prepare(`
      INSERT INTO list_check_events (list_id, checked_at, source, outcome, http_status, error)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    try {
      expect(loadListSitemapGapRows({ now })).toEqual([]);

      const insertSnapshot = db.prepare(`
        INSERT INTO list_sitemap_snapshots (snapshot_date, shard_count, entries, first_seen_at, completed_at, status)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      insertSnapshot.run('2026-11-01', 1, 10, stamp, stamp, 'done');
      insertSnapshot.run('2026-11-14', 3, 100, stamp, stamp, 'done');
      insertSnapshot.run('2026-11-21', 2, 50, stamp, stamp, 'in_progress');
      insertSnapshot.run('2026-11-30', 1, 0, stamp, stamp, 'done');

      for (const id of [
        'sg-tie-a', 'sg-tie-b', 'sg-old', 'sg-never', 'sg-windowed', 'sg-latest-only',
        'sg-exact', 'sg-unverified', 'sg-gone', 'sg-flaky', 'sg-future',
      ]) {
        insertMeta.run(id, 10, 1, 0, '2020-01-01', 'January 1st, 2020', '1', 'Alice', 0, 0, 0, null, stamp, stamp);
      }
      db.prepare('UPDATE list_meta SET num_books=30, num_voters=3, num_likes=2, created_at=?, creator_id=?, creator_name=? WHERE list_id=?')
        .run('2018-01-01', '3', 'Carol', 'sg-tie-a');
      db.prepare('UPDATE list_meta SET num_books=40, num_voters=4, num_likes=NULL, created_at=NULL, creator_id=NULL, creator_name=? WHERE list_id=?')
        .run('deleted user', 'sg-tie-b');
      db.prepare('UPDATE list_meta SET num_books=20, num_voters=2, num_likes=1, created_at=?, created_at_raw=?, creator_id=?, creator_name=? WHERE list_id=?')
        .run('2019-01-01', 'January 1st, 2019', '2', 'Bob', 'sg-old');
      db.prepare('UPDATE list_meta SET num_changed=1 WHERE list_id=?').run('sg-tie-b');
      insertScrape.run('sg-tie-a', 'Tie A', stamp, stamp, 1, 30);
      insertScrape.run('sg-old', 'Old List', stamp, stamp, 1, 20);

      insertSitemap.run('sg-tie-a', '2026-11-12', '2026-11-12', '2026-11-12T00:00:00Z');
      insertSitemap.run('sg-tie-b', '2026-11-12', '2026-11-12', '2026-11-12T00:00:00Z');
      insertSitemap.run('sg-old', '2026-11-10', '2026-11-10', '2026-11-10T00:00:00Z');
      insertSitemap.run('sg-latest-only', '2026-11-20', '2026-11-20', '2026-11-20T00:00:00Z');
      insertSitemap.run('sg-exact', '2026-11-14', '2026-11-14', '2026-11-14T00:00:00Z');
      insertSitemap.run('sg-flaky', '2026-11-01', '2026-11-01', '2026-11-01T00:00:00Z');
      insertSitemap.run('sg-future', '2026-11-30', '2026-11-30', '2026-11-30T00:00:00Z');

      for (const id of [
        'sg-tie-a', 'sg-tie-b', 'sg-old', 'sg-never', 'sg-windowed', 'sg-latest-only',
        'sg-exact', 'sg-gone', 'sg-flaky', 'sg-future',
      ]) {
        insertCheck.run(id, '2026-11-22T00:00:00Z', 'sitemap_gap_checker', 'ok', 200, null, '2026-11-29T00:00:00Z');
      }
      insertCheck.run('sg-unverified', '2026-11-22T00:00:00Z', 'sitemap_gap_checker', 'error', 500, 'boom', null);
      db.prepare('UPDATE list_checks SET outcome = ? WHERE list_id = ?').run('gone', 'sg-gone');

      ['error', 'error', 'throttled', 'gone'].forEach((outcome, i) => {
        insertEvent.run('sg-flaky', `2026-11-15T00:00:0${i}Z`, 'sitemap_gap_checker', outcome, 500, 'boom');
      });
      for (let i = 0; i < 3; i++) {
        insertEvent.run('sg-windowed', `2026-11-15T00:00:0${i}Z`, 'sitemap_gap_checker', 'error', 500, 'boom');
      }
      for (let i = 0; i < 2; i++) {
        insertEvent.run('sg-windowed', `2026-10-01T00:00:0${i}Z`, 'sitemap_gap_checker', 'error', 500, 'stale');
      }
      insertEvent.run('sg-windowed', '2026-11-16T00:00:00Z', 'sitemap_gap_checker', 'ok', 200, null);

      const rows = loadListSitemapGapRows({ now });
      expect(rows.map((row) => row.listId)).toEqual([
        'sg-tie-a', 'sg-tie-b', 'sg-old', 'sg-never', 'sg-windowed',
      ]);
      expect(rows[0]).toMatchObject({
        title: 'Tie A',
        numBooks: 30,
        numVoters: 3,
        numLikes: 2,
        createdAt: '2018-01-01',
        creatorId: '3',
        creatorName: 'Carol',
        numChanged: 0,
        lastSitemapDate: '2026-11-12',
        lastVerifiedAt: '2026-11-29T00:00:00Z',
      });
      expect(rows.find((row) => row.listId === 'sg-never')?.lastSitemapDate).toBeNull();
      expect(rows.find((row) => row.listId === 'sg-tie-b')?.numLikes).toBeNull();

      // An explicit snapshot override replaces the resolved 2026-11-14 one.
      expect(loadListSitemapGapRows({ now, snapshotDate: '2026-11-21' }).map((row) => row.listId)).toEqual([
        'sg-latest-only', 'sg-exact', 'sg-tie-a', 'sg-tie-b', 'sg-old', 'sg-never', 'sg-windowed',
      ]);
      // Tightening the threshold withholds the list that had exactly 3 errors.
      expect(loadListSitemapGapRows({ now, maxRecentErrors: 2 }).map((row) => row.listId)).not.toContain('sg-windowed');
    } finally {
      cleanup();
      db.prepare('DELETE FROM list_sitemap_snapshots').run();
    }
  });

  it('caps the sitemap-gap report at 2000 rows regardless of --limit', () => {
    const db = getDb();
    const prefix = 'sgcap-';
    const cleanup = (): void => {
      db.prepare('DELETE FROM list_check_events WHERE list_id LIKE ?').run(`${prefix}%`);
      db.prepare('DELETE FROM list_checks WHERE list_id LIKE ?').run(`${prefix}%`);
      db.prepare('DELETE FROM list_sitemap_lists WHERE list_id LIKE ?').run(`${prefix}%`);
      db.prepare('DELETE FROM list_scrapes WHERE list_id LIKE ?').run(`${prefix}%`);
      db.prepare('DELETE FROM list_meta WHERE list_id LIKE ?').run(`${prefix}%`);
    };
    cleanup();
    const now = new Date('2026-11-30T00:00:00Z');
    const stamp = '2026-11-01T00:00:00Z';
    const insertMeta = db.prepare(`
      INSERT INTO list_meta (list_id, num_books, num_voters, num_likes, created_at, creator_id, creator_name, meta_missing, is_static, num_changed, last_changed, first_seen, last_seen)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertCheck = db.prepare(`
      INSERT INTO list_checks (list_id, checked_at, source, outcome, http_status, error, last_verified_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);

    try {
      for (let i = 0; i < 2001; i++) {
        const id = `${prefix}${String(i).padStart(4, '0')}`;
        insertMeta.run(id, 1, 1, 0, '2020-01-01', '1', 'Alice', 0, 0, 0, null, stamp, stamp);
        insertCheck.run(id, '2026-11-22T00:00:00Z', 'sitemap_gap_checker', 'ok', 200, null, '2026-11-29T00:00:00Z');
      }
      const rows = loadListSitemapGapRows({ snapshotDate: '2026-11-21', now });
      expect(rows).toHaveLength(LIST_SITEMAP_GAP_REPORT_LIMIT);
      expect(rows[0].listId).toBe(`${prefix}0000`);
      expect(rows[1999].listId).toBe(`${prefix}1999`);
      expect(loadListSitemapGapRows({ snapshotDate: '2026-11-21', now, limit: 2 })).toHaveLength(2);
      expect(loadListSitemapGapRows({ snapshotDate: '2026-11-21', now, limit: 3000 })).toHaveLength(2000);
    } finally {
      cleanup();
    }
  });

  it('renders the exact sitemap-gap columns, links, and blank sitemap cells', () => {
    const html = renderListSitemapGapTable([
      listSitemapGapRow({
        listId: '100',
        lastSitemapDate: null,
        numLikes: null,
        createdAt: null,
        creatorId: null,
        creatorName: 'deleted user',
      }),
      listSitemapGapRow({ listId: '200', title: 'Big & bold', lastSitemapDate: '2026-11-01' }),
    ]);

    const head = html.match(/<thead><tr>(.*?)<\/tr><\/thead>/)![1];
    const labels = [...head.matchAll(/<th[^>]*>(?:<button[^>]*>)?([^<]+)/g)].map((match) => match[1].trim());
    expect(labels).toEqual([
      '#', 'Last sitemap', 'Last verified', 'Changes', 'List', 'Books', 'Voters', 'Likes', 'Created', 'Creator',
    ]);
    expect(html).toContain('<table id="list-sitemap-gap-table" data-default-sort="lastSitemap">');
    for (const field of ['lastSitemap', 'lastVerified', 'numChanged', 'numBooks', 'numVoters', 'numLikes']) {
      expect(html).toContain(`data-sort="${field}"`);
    }
    expect(html).not.toContain('data-sort="createdAt"');
    expect(html).toContain(
      '<tr data-list-id="100" data-last-sitemap="" data-last-verified="2026-11-29T00:00:00Z" data-changes="2" data-books="100" data-voters="10" data-likes=""><td class="num">1</td><td class="date"></td><td class="date">2026-11-29T00:00:00Z</td><td class="num">2</td>',
    );
    expect(html).toContain('Big &amp; bold');
    expect(html).toContain('https://www.goodreads.com/list/show/200');
    expect(html).toContain('https://www.goodreads.com/list/created/1');
    expect(html).toContain('deleted user');
    expect(html).not.toContain('list/created/deleted');
    expect(html).toContain('<td class="num">—</td>');
    expect(renderListSitemapGapTable([])).toContain('No verified sitemap-gap lists');
  });

  it('sorts the sitemap-gap table by every sortable column using the client script', () => {
    expect(LIST_SITEMAP_GAP_SORT_SCRIPT).toContain("querySelector('#list-sitemap-gap-table')");
    expect(LIST_SITEMAP_GAP_SORT_SCRIPT).toContain('"lastSitemap":"last-sitemap"');
    expect(LIST_SITEMAP_GAP_SORT_SCRIPT).toContain('"lastVerified":"last-verified"');
    expect(LIST_SITEMAP_GAP_SORT_SCRIPT).toContain("field === 'lastSitemap' || field === 'lastVerified'");
    expect(LIST_SITEMAP_GAP_SORT_SCRIPT).toContain("getAttribute('data-list-id')");

    const rows = [
      listSitemapGapRow({ listId: 'c', lastSitemapDate: '2026-11-20', lastVerifiedAt: '2026-11-30T00:00:00Z', numBooks: 20, numVoters: 200, numLikes: 9, numChanged: 3 }),
      listSitemapGapRow({ listId: 'd', lastSitemapDate: '2026-11-20', lastVerifiedAt: '2026-11-30T00:00:00Z', numBooks: 20, numVoters: 200, numLikes: 9, numChanged: 3 }),
      listSitemapGapRow({ listId: 'a', lastSitemapDate: '2026-11-01', lastVerifiedAt: '2026-11-29T00:00:00Z', numBooks: 10, numVoters: 300, numLikes: null, numChanged: 5 }),
      listSitemapGapRow({ listId: 'b', lastSitemapDate: null, lastVerifiedAt: '2026-11-28T00:00:00Z', numBooks: 30, numVoters: 100, numLikes: 2, numChanged: 1 }),
    ];
    const html = renderListSitemapGapTable(rows);

    interface FakeEl {
      attrs: Record<string, string>;
      getAttribute: (name: string) => string | null;
      addEventListener: (type: string, fn: () => void) => void;
      click: () => void;
      querySelector: (selector: string) => FakeEl | null;
      querySelectorAll: (selector: string) => FakeEl[];
      appendChild: (child: FakeEl) => void;
      rows: FakeEl[];
      textContent: string;
    }
    function el(attrs: Record<string, string> = {}, options: { buttons?: FakeEl[]; tbody?: FakeEl } = {}): FakeEl {
      const handlers: Array<() => void> = [];
      const arrow: FakeEl = {
        attrs: {}, getAttribute: () => null, addEventListener: () => {}, click: () => {},
        querySelector: () => null, querySelectorAll: () => [], appendChild: () => {}, rows: [], textContent: '',
      };
      const node: FakeEl = {
        attrs,
        getAttribute: (name) => (name in attrs ? attrs[name] : null),
        addEventListener: (_type, fn) => handlers.push(fn),
        click: () => handlers.forEach((fn) => fn()),
        querySelector: (selector) => (selector === 'tbody' ? (options.tbody ?? null) : selector === '.sort-arrow' ? arrow : null),
        querySelectorAll: (selector) => (selector === '[data-sort]' ? (options.buttons ?? []) : []),
        appendChild: (child) => {
          const index = node.rows.indexOf(child);
          if (index !== -1) node.rows.splice(index, 1);
          node.rows.push(child);
        },
        rows: [],
        textContent: '',
      };
      return node;
    }

    const buttons = [...html.matchAll(/data-sort="([^"]+)"/g)].map((match) => el({ 'data-sort': match[1] }));
    const bodyRows = [...html.matchAll(/<tr data-list-id="([^"]+)"([^>]*)>/g)].map((match) => {
      const attrs: Record<string, string> = { 'data-list-id': match[1] };
      for (const attr of match[2].matchAll(/data-([a-z-]+)="([^"]*)"/g)) {
        attrs[`data-${attr[1]}`] = attr[2];
      }
      return el(attrs);
    });
    expect(bodyRows).toHaveLength(4);

    const tbody = el();
    tbody.rows = bodyRows;
    const table = el({ 'data-default-sort': 'lastSitemap' }, { buttons, tbody });
    const originalDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      querySelector: (selector: string) => (selector === '#list-sitemap-gap-table' ? table : null),
    };
    try {
      new Function(LIST_SITEMAP_GAP_SORT_SCRIPT)();
      const order = () => tbody.rows.map((row) => row.attrs['data-list-id']);
      const click = (field: string) => buttons.find((button) => button.attrs['data-sort'] === field)!.click();

      expect(order()).toEqual(['c', 'd', 'a', 'b']);
      click('lastSitemap');
      expect(order()).toEqual(['a', 'c', 'd', 'b']);
      click('lastSitemap');
      expect(order()).toEqual(['c', 'd', 'a', 'b']);
      click('lastVerified');
      expect(order()).toEqual(['c', 'd', 'a', 'b']);
      click('lastVerified');
      expect(order()).toEqual(['b', 'a', 'c', 'd']);
      click('numChanged');
      expect(order()).toEqual(['a', 'c', 'd', 'b']);
      click('numBooks');
      expect(order()).toEqual(['b', 'c', 'd', 'a']);
      click('numVoters');
      expect(order()).toEqual(['a', 'c', 'd', 'b']);
      click('numLikes');
      expect(order()).toEqual(['c', 'd', 'b', 'a']);
    } finally {
      (globalThis as { document?: unknown }).document = originalDocument;
    }
  });

  it('sorts lists by the report field with nulls last', () => {
    const rows = [
      listRow({ listId: '2', numLikes: null }),
      listRow({ listId: '1', numLikes: 5 }),
      listRow({ listId: '3', numLikes: 5 }),
    ];
    const report = LIST_REPORTS.find((candidate) => candidate.id === 'lists/most-likes')!;
    expect(sortListRows(rows, report).map((row) => row.listId)).toEqual(['1', '3', '2']);
  });

  it('renders list rows with Goodreads links and sortable columns', () => {
    const rows = [
      listRow({
        listId: '100',
        title: 'Big',
        numBooks: 500,
        numVoters: 100,
        numLikes: 20,
        createdAt: '2010-01-01',
        creatorId: '1',
        creatorName: 'Alice',
      }),
      listRow({
        listId: '200',
        title: 'Small',
        numBooks: 10,
        numVoters: 5,
        numLikes: null,
        createdAt: '2020-01-01',
        creatorId: null,
        creatorName: 'deleted user',
      }),
    ];
    const html = renderListTable(rows, 'numBooks');
    expect(html.indexOf('Big')).toBeLessThan(html.indexOf('Small'));
    expect(html).toContain('https://www.goodreads.com/list/show/100');
    expect(html).toContain('https://www.goodreads.com/list/created/1');
    expect(html).toContain('deleted user');
    expect(html).toContain('—');
    expect(html).toContain('<table id="lists-table" data-default-sort="numBooks">');
    expect(html).toContain('data-sort="numBooks"');
    expect(html).toContain('data-sort="numVoters"');
    expect(html).toContain('data-sort="numLikes"');
    expect(html).toContain('data-sort="likesPerVoter"');
    expect(html).toContain('data-sort="createdAt"');
    expect(html).toContain('<th class="date"><button type="button" class="sort-btn" data-sort="createdAt">');
    expect(html).toContain('<td class="date">2010-01-01</td>');
    expect(html).toContain('data-list-id="100" data-books="500" data-voters="100" data-likes="20" data-likes-per-voter="0.2" data-created="2010-01-01"');
  });

  it('sorts list rows by every column using the generated client script', () => {
    const rows = [
      listRow({ listId: '1', title: 'Alpha', numBooks: 10, numVoters: 200, numLikes: 5, createdAt: '2020-01-01' }),
      listRow({ listId: '2', title: 'Beta', numBooks: 30, numVoters: 100, numLikes: null, createdAt: '2010-01-01' }),
      listRow({ listId: '3', title: 'Gamma', numBooks: 20, numVoters: 300, numLikes: 9, createdAt: '2015-01-01' }),
    ];
    const html = renderListTable(rows, 'numBooks');

    // Build a minimal DOM from the rendered markup so the real script is exercised.
    interface FakeEl {
      attrs: Record<string, string>;
      getAttribute: (name: string) => string | null;
      addEventListener: (type: string, fn: () => void) => void;
      click: () => void;
      querySelector: (selector: string) => FakeEl | null;
      querySelectorAll: (selector: string) => FakeEl[];
      appendChild: (child: FakeEl) => void;
      rows: FakeEl[];
      textContent: string;
    }
    function el(attrs: Record<string, string> = {}, options: { buttons?: FakeEl[]; tbody?: FakeEl } = {}): FakeEl {
      const handlers: Array<() => void> = [];
      const arrow: FakeEl = elWithoutNesting();
      const node: FakeEl = {
        attrs,
        getAttribute: (name) => (name in attrs ? attrs[name] : null),
        addEventListener: (_type, fn) => handlers.push(fn),
        click: () => handlers.forEach((fn) => fn()),
        querySelector: (selector) => (selector === 'tbody' ? (options.tbody ?? null) : selector === '.sort-arrow' ? arrow : null),
        querySelectorAll: (selector) => (selector === '[data-sort]' ? (options.buttons ?? []) : []),
        appendChild: (child) => {
          const index = node.rows.indexOf(child);
          if (index !== -1) node.rows.splice(index, 1);
          node.rows.push(child);
        },
        rows: [],
        textContent: '',
      };
      return node;
    }
    function elWithoutNesting(): FakeEl {
      return {
        attrs: {},
        getAttribute: () => null,
        addEventListener: () => {},
        click: () => {},
        querySelector: () => null,
        querySelectorAll: () => [],
        appendChild: () => {},
        rows: [],
        textContent: '',
      };
    }

    const buttons = [...html.matchAll(/data-sort="([^"]+)"/g)].map((match) => el({ 'data-sort': match[1] }));
    const bodyRows = [...html.matchAll(/<tr data-list-id="([^"]+)"([^>]*)>/g)].map((match) => {
      const attrs: Record<string, string> = { 'data-list-id': match[1] };
      for (const attr of match[2].matchAll(/data-([a-z-]+)="([^"]*)"/g)) {
        attrs[`data-${attr[1]}`] = attr[2];
      }
      return el(attrs);
    });
    expect(bodyRows).toHaveLength(3);
    for (const field of Object.keys(LIST_SORT_ATTRIBUTES)) {
      expect(buttons.some((button) => button.attrs['data-sort'] === field)).toBe(true);
      expect(bodyRows[0].attrs[`data-${LIST_SORT_ATTRIBUTES[field as keyof typeof LIST_SORT_ATTRIBUTES]}`]).toBeDefined();
    }

    const tbody = el();
    tbody.rows = bodyRows;
    const defaultSort = /data-default-sort="([^"]+)"/.exec(html)![1];
    const table = el({ 'data-default-sort': defaultSort }, { buttons, tbody });
    const originalDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      querySelector: (selector: string) => (selector === '#lists-table' ? table : null),
    };
    try {
      new Function(LIST_SORT_SCRIPT)();
      const order = () => tbody.rows.map((row) => row.attrs['data-list-id']);
      const click = (field: string) => buttons.find((button) => button.attrs['data-sort'] === field)!.click();

      click('numBooks');
      expect(order()).toEqual(['1', '3', '2']);
      click('numBooks');
      expect(order()).toEqual(['2', '3', '1']);
      click('numVoters');
      expect(order()).toEqual(['3', '1', '2']);
      click('numLikes');
      expect(order()).toEqual(['3', '1', '2']);
      click('createdAt');
      expect(order()).toEqual(['1', '3', '2']);
      click('createdAt');
      expect(order()).toEqual(['2', '3', '1']);
    } finally {
      (globalThis as { document?: unknown }).document = originalDocument;
    }
  });

  it('reports when no lists matched', () => {
    expect(renderListTable([], 'numBooks')).toContain('No lists');
    expect(renderListUpdatedTable([])).toContain('No lists');
    expect(renderListCreatorTable([])).toContain('No list creators');
  });

  it('aggregates list creators and sums their list attributes', () => {
    const rows = [
      listRow({ listId: '1', creatorId: '1', creatorName: 'Alice', numBooks: 100, numVoters: 10, numLikes: 5 }),
      listRow({ listId: '2', creatorId: '1', creatorName: 'Alice', numBooks: 50, numVoters: 5, numLikes: null }),
      listRow({ listId: '3', creatorId: null, creatorName: 'deleted', numBooks: 999, numVoters: 99, numLikes: 9 }),
    ];
    const creators = aggregateListCreators(rows);
    expect(creators).toHaveLength(2);
    expect(creators[0]).toMatchObject({
      creatorId: '1',
      creatorName: 'Alice',
      numLists: 2,
      numBooks: 150,
      numVoters: 15,
      numLikes: 5,
      hasLikes: true,
    });
    expect(creators[1]).toMatchObject({
      creatorId: null,
      creatorName: 'deleted',
      numLists: 1,
      numBooks: 999,
      numVoters: 99,
      numLikes: 9,
      hasLikes: true,
    });
    const html = renderListCreatorTable(creators);
    expect(html).toContain('https://www.goodreads.com/list/created/1');
    expect(html).toContain('Lists created');
    expect(html).toContain('<td class="num">2</td>');
    expect(html).toContain('<table id="list-creators" data-default-sort="lists">');
    expect(html).toContain('data-sort="lists"');
    expect(html).toContain('data-sort="likes"');
    expect(html).toContain('data-creator-id="1" data-lists="2" data-books="150" data-voters="15" data-likes="5"');
    expect(html).toContain('<td>deleted</td>');
    expect(html).not.toContain('list/created/deleted');
    expect(html).toContain('data-creator-id="" data-lists="1"');
  });

  it('sorts creators by the selected report metric', () => {
    const creators = aggregateListCreators([
      listRow({ listId: '1', creatorId: '1', creatorName: 'Alice', numBooks: 150, numVoters: 15, numLikes: 5 }),
      listRow({ listId: '2', creatorId: '2', creatorName: 'Bob', numBooks: 999, numVoters: 99, numLikes: 9 }),
      listRow({ listId: '3', creatorId: '3', creatorName: 'No likes', numBooks: 1, numVoters: 1, numLikes: null }),
      listRow({ listId: '4', creatorId: '4', creatorName: 'Zoe', numBooks: 1, numVoters: 1, numLikes: 2 }),
    ]);
    expect(sortListCreators(creators).map((creator) => creator.creatorName)).toEqual([
      'Alice',
      'Bob',
      'No likes',
      'Zoe',
    ]);
    expect(sortListCreators(creators, 'books').map((creator) => creator.creatorName)).toEqual([
      'Bob',
      'Alice',
      'No likes',
      'Zoe',
    ]);
    expect(sortListCreators(creators, 'likes').map((creator) => creator.creatorName)).toEqual([
      'Bob',
      'Alice',
      'Zoe',
      'No likes',
    ]);
    expect(sortListCreators(creators, 'voters').map((creator) => creator.creatorName)).toEqual([
      'Bob',
      'Alice',
      'No likes',
      'Zoe',
    ]);
  });

  it('folds creator-less lists with no captured name into deleted user', () => {
    const creators = aggregateListCreators([
      listRow({ listId: '1', creatorId: null, creatorName: 'deleted user', numBooks: 10, numVoters: 2, numLikes: null }),
      listRow({ listId: '2', creatorId: null, creatorName: 'deleted user', numBooks: 20, numVoters: 3, numLikes: 4 }),
      listRow({ listId: '3', creatorId: null, creatorName: null, numBooks: 5, numVoters: 1, numLikes: null }),
      listRow({ listId: '4', creatorId: null, creatorName: '', numBooks: 7, numVoters: 1, numLikes: null }),
    ]);
    expect(creators).toHaveLength(1);
    expect(creators[0]).toMatchObject({
      creatorId: null,
      creatorName: 'deleted user',
      numLists: 4,
      numBooks: 42,
      numVoters: 7,
      numLikes: 4,
      hasLikes: true,
    });
    const html = renderListCreatorTable(creators);
    expect(html).toContain('<td>deleted user</td>');
    expect(html).not.toContain('list/created/');
    expect(html).toContain('data-creator-id="" data-lists="4"');
  });

  it('marks creators without likes data with an empty sort value', () => {
    const creators = aggregateListCreators([
      listRow({ listId: '1', creatorId: '2', creatorName: 'Bob', numBooks: 1, numVoters: 1, numLikes: null }),
    ]);
    const html = renderListCreatorTable(creators);
    expect(html).toContain('data-creator-id="2" data-lists="1" data-books="1" data-voters="1" data-likes=""');
  });

  it('renders the genre report with sortable columns and both genre links', () => {
    const html = renderGenreStatsTable(
      [
        { name: 'Young Adult', slug: 'young-adult', books: 3, points: 25, ratings: 1000, weightedRatings: 8000 },
        { name: 'Fiction', slug: 'fiction', books: 3, points: 24, ratings: 900, weightedRatings: 7000 },
      ],
      'points',
    );
    expect(html).toContain('<table id="genre-stats" data-default-sort="points">');
    for (const field of ['books', 'points', 'ratings', 'weightedRatings']) {
      expect(html).toContain(`data-sort="${field}"`);
      expect(GENRE_SORT_SCRIPT).toContain(`dataAttrs[field]`);
    }
    expect(html).toContain(
      '<th class="num"><button type="button" class="sort-btn" data-sort="weightedRatings">Weighted ratings <span class="sort-arrow" aria-hidden="true"></span></button></th>',
    );
    expect(html).toContain('data-genre="Young Adult" data-books="3" data-points="25" data-ratings="1000" data-weighted-ratings="8000"');
    expect(html).toContain('<td class="num">1,000</td>');
    expect(html).toContain('https://www.goodreads.com/shelf/show/young-adult');
    expect(html).toContain('https://www.goodreads.com/genres/young-adult');
    expect(GENRE_SORT_SCRIPT).toContain("querySelector('#genre-stats')");
    expect(GENRE_SORT_SCRIPT).toContain(JSON.stringify(GENRE_SORT_ATTRIBUTES));
    expect(renderGenreStatsTable([], 'points')).toContain('No genres matched');
  });

  it('renders the genre similarity-tag report with genre, same-name tag and shelf links', () => {
    const db = getDb();
    const insertXref = db.prepare(
      'INSERT INTO genre_tag_xref (genre_name, tag_name, kind) VALUES (?, ?, ?)',
    );
    insertXref.run('science-fiction', 'genre-science-fiction', 'similarity');
    insertXref.run('science-fiction', 'sciencefiction', 'similarity');
    insertXref.run('fantasy', 'mythic-fantasy', 'similarity');
    // No book set for this tag -> the report must show n/a rather than 0%.
    insertXref.run('fantasy', 'orphan-tag', 'similarity');
    // Curated mappings must not leak into the similarity report.
    insertXref.run('fantasy', 'fantasy', 'exact');
    const insertTagBook = db.prepare(
      'INSERT INTO tag_books (tag_name, book_id, position, shelved, harvested_at) VALUES (?, ?, ?, ?, ?)',
    );
    const stamp = '2026-11-24T00:00:00.000Z';
    for (const [tag, books] of [
      ['science-fiction', ['1', '2', '3', '4']],
      ['genre-science-fiction', ['1', '2', '3']],
      ['sciencefiction', ['1', '2']],
      ['fantasy', ['10', '11']],
      ['mythic-fantasy', ['10', '11', '12']],
    ] as [string, string[]][]) {
      books.forEach((book, index) => insertTagBook.run(tag, book, index + 1, 100, stamp));
    }
    try {
      expect(GENRE_SIMILARITY_TAGS_REPORT).toMatchObject({
        id: 'genres/similarity-tags',
        title: 'Genres — Similarity Tags',
      });
      const nav = renderNav(buildNav(), GENRE_SIMILARITY_TAGS_REPORT.id, '../');
      expect(nav).toContain('href="../genres/similarity-tags.html"');
      expect(nav).toContain('>Similarity Tags</a>');

      const rows = loadGenreSimilarityTags();
      expect(rows.map((row) => row.genre)).toEqual(['fantasy', 'science-fiction']);
      expect(rows[0].tags).toEqual([
        { tag: 'mythic-fantasy', pct: 66.67, overlap: 2, union: 3 },
        { tag: 'orphan-tag', pct: null },
      ]);
      expect(rows[1].tags).toEqual([
        { tag: 'genre-science-fiction', pct: 75, overlap: 3, union: 4 },
        { tag: 'sciencefiction', pct: 50, overlap: 2, union: 4 },
      ]);

      const intro = renderGenreSimilarityTagsIntro(rows);
      expect(intro).toContain('./tagPairings.sh --byGenre');
      expect(intro).toContain('2 genres with 4 similarity tags');
      expect(intro).toContain('Jaccard');
      expect(renderGenreSimilarityTagsIntro([])).toContain('./tagPairings.sh --loadXref');

      const html = renderGenreSimilarityTagsTable(rows);
      expect(html).toContain('<th>Similarity tags</th>');
      expect(html).toContain('https://www.goodreads.com/genres/science-fiction');
      expect(html).toContain('https://www.goodreads.com/shelf/show/science-fiction');
      expect(html).toContain('https://www.goodreads.com/shelf/show/genre-science-fiction');
      expect(html).toContain('https://www.goodreads.com/shelf/show/sciencefiction');
      expect(html).toContain('(75.0%)</span>');
      expect(html).toContain('(66.7%)</span>');
      expect(html).toContain('n/a</span>');
      expect(html).toContain('(2)</span>');
      expect(html).toContain('target="_blank" rel="noopener noreferrer"');
      expect(renderGenreSimilarityTagsTable([])).toBe('');
    } finally {
      db.prepare("DELETE FROM genre_tag_xref WHERE genre_name IN ('science-fiction', 'fantasy')").run();
      db.prepare(
        "DELETE FROM tag_books WHERE tag_name IN ('science-fiction', 'genre-science-fiction', 'sciencefiction', 'fantasy', 'mythic-fantasy', 'orphan-tag')",
      ).run();
    }
  });

  it('builds the genre-by-year report from data-derived years with ten top-genre columns', () => {
    expect(GENRE_BY_YEAR_REPORT).toMatchObject({
      id: 'genres/by-year',
      title: 'Genres — By Year',
      navLabel: 'By Year',
    });
    expect(GENRE_BY_YEAR_MIN_WORKS).toBe(1_000);
    expect(GENRE_BY_YEAR_TOP_GENRES).toBe(10);

    const nav = renderNav(buildNav(), GENRE_BY_YEAR_REPORT.id, '../');
    expect(nav).toContain('href="../genres/by-year.html"');
    expect(nav).toContain('>By Year</a>');

    // Only years with at least 1,000 deduped English works qualify, and the
    // range comes from the data rather than a hardcoded start/end.
    const counts = new Map([
      [1982, 999],
      [1983, 1_000],
      [1984, 1_001],
      [2027, 1_500],
    ]);
    expect(selectGenreYears(counts)).toEqual([1983, 1984, 2027]);
    expect(selectGenreYears(counts, 1_001)).toEqual([1984, 2027]);

    const works: GenreWork[] = [
      { id: '1', workId: 'w1', ratings: 1, genres: ['Fiction', 'Fantasy'], year: 1983 },
      { id: '2', workId: 'w2', ratings: 1, genres: ['Fantasy'], year: 1984 },
      { id: '3', workId: 'w3', ratings: 1, genres: ['Romance'], year: 1984 },
    ];
    const yearRows = aggregateGenreStatsByYear(works);
    const topGenres = selectTopGenresAcrossYears(yearRows, 2);
    expect(topGenres.map((genre) => genre.name)).toEqual(['Fantasy', 'Fiction']);
    expect(topGenres[0]).toMatchObject({ books: 2, points: 9 + 10 });
    expect(selectTopGenresAcrossYears(yearRows).map((genre) => genre.name)).toEqual([
      'Fantasy',
      'Fiction',
      'Romance',
    ]);

    const html = renderGenreYearTable(yearRows, [1983, 1984, 1985], topGenres);
    expect(html).toContain('<table id="genre-by-year">');
    expect(html).toContain('<th class="num">Year</th>');
    expect(html).toContain(
      '<th class="num"><a href="https://www.goodreads.com/genres/fantasy" target="_blank" rel="noopener noreferrer">Fantasy</a></th>',
    );
    expect(html).toContain(
      '<th class="num"><a href="https://www.goodreads.com/genres/fiction" target="_blank" rel="noopener noreferrer">Fiction</a></th>',
    );
    expect(html).toContain(
      '<tr data-year="1983" data-works="1"><th scope="row" class="num">1983</th><td class="num">9</td><td class="num">10</td></tr>',
    );
    // A genre that did not appear in a year gets an em dash.
    expect(html).toContain(
      '<tr data-year="1984" data-works="2"><th scope="row" class="num">1984</th><td class="num">10</td><td class="num">—</td></tr>',
    );
    expect(html).toContain(
      '<tr data-year="1985" data-works="0"><th scope="row" class="num">1985</th><td class="num">—</td><td class="num">—</td></tr>',
    );
    expect(renderGenreYearTable([], [], [])).toContain('No genre-year data matched');
  });

  it('builds 58 year reports from 2027 back to 1970', () => {
    expect(YEAR_REPORTS).toHaveLength(58);
    expect(YEAR_REPORTS[0]).toMatchObject({ year: 2027, id: 'year/2027' });
    expect(YEAR_REPORTS[37]).toMatchObject({ year: 1990, id: 'year/1990' });
    expect(YEAR_REPORTS[47]).toMatchObject({ year: 1980, id: 'year/1980' });
    expect(YEAR_REPORTS[48]).toMatchObject({ year: 1979, id: 'year/1979' });
    expect(YEAR_REPORTS[57]).toMatchObject({ year: 1970, id: 'year/1970' });
  });

  it('builds the matching 58 Top Rated by Year reports', () => {
    expect(TOP_RATED_YEAR_REPORTS).toHaveLength(58);
    expect(TOP_RATED_YEAR_REPORTS[0]).toMatchObject({ year: 2027, id: 'top-rated-year/2027', title: 'Top Rated by Year — 2027' });
    expect(TOP_RATED_YEAR_REPORTS[37]).toMatchObject({ year: 1990, id: 'top-rated-year/1990' });
    expect(TOP_RATED_YEAR_REPORTS[47]).toMatchObject({ year: 1980, id: 'top-rated-year/1980' });
    expect(TOP_RATED_YEAR_REPORTS[48]).toMatchObject({ year: 1979, id: 'top-rated-year/1979' });
    expect(TOP_RATED_YEAR_REPORTS[57]).toMatchObject({ year: 1970, id: 'top-rated-year/1970' });
    expect(TOP_RATED_YEAR_REPORTS.map((report) => report.year)).toEqual(YEAR_REPORTS.map((report) => report.year));
  });

  it('parses published years and ignores out-of-range values', () => {
    expect(parsePublishedYear('2013')).toBe(2013);
    expect(parsePublishedYear('2013.05.01')).toBe(2013);
    expect(parsePublishedYear('Unknown')).toBeNull();
    expect(parsePublishedYear('1970')).toBe(1970);
    expect(parsePublishedYear('1979')).toBe(1979);
    expect(parsePublishedYear('1980')).toBe(1980);
    expect(parsePublishedYear('1989')).toBe(1989);
    expect(parsePublishedYear('1990')).toBe(1990);
    expect(parsePublishedYear('1999')).toBe(1999);
    expect(parsePublishedYear('2027')).toBe(2027);
    expect(parsePublishedYear('1969')).toBeNull();
    expect(parsePublishedYear('2028')).toBeNull();
    expect(parsePublishedYear(null)).toBeNull();
  });

  it('takes the first non-blank genre from the books.genres JSON array', () => {
    expect(firstGenre('["Fiction","Young Adult"]')).toBe('Fiction');
    expect(firstGenre('["","Fantasy"]')).toBe('Fantasy');
    expect(firstGenre('[]')).toBe('');
    expect(firstGenre(null)).toBe('');
    expect(firstGenre('not json')).toBe('');
  });

  it('renders year rows by avg rating then ratings', () => {
    const books: YearBook[] = [
      { id: '1', title: 'Lower', author: 'A', authorId: '101', avgRating: 4.5, ratings: 9000, year: 2024, genre: 'Young Adult' },
      { id: '2', title: 'Tie Fewer', author: 'B', authorId: '', avgRating: 4.8, ratings: 2000, year: 2024 },
      { id: '3', title: 'Tie More', author: 'C', authorId: '103', avgRating: 4.8, ratings: 5000, year: 2024, genre: 'Fiction' },
    ];
    const html = renderYearTable(books, 2024, 1500, 369316, 3);
    expect(html).toContain('1,500 works in 2024 out of 369,316 English-language works in scope.');
    expect(html).toContain('3 works in 2024 have at least 1,000 ratings.');
    expect(html.indexOf('Tie More')).toBeLessThan(html.indexOf('Tie Fewer'));
    expect(html.indexOf('Tie Fewer')).toBeLessThan(html.indexOf('Lower'));
    expect(html).toContain('https://www.goodreads.com/book/show/3');
    expect(html).toContain('https://www.goodreads.com/author/show/103');
    expect(html).toContain('target="_blank" rel="noopener noreferrer">C</a>');
    // No author id: plain text, no link.
    expect(html).toContain('<td>B</td>');
    expect(html).toContain('<th>Genre</th>');
    expect(html).toContain('<a href="https://www.goodreads.com/genres/fiction" target="_blank" rel="noopener noreferrer">Fiction</a>');
    expect(html).toContain('<a href="https://www.goodreads.com/genres/young-adult" target="_blank" rel="noopener noreferrer">Young Adult</a>');
    expect(html).toContain('<td>B</td><td></td><td class="num">4.80</td>');
    expect(html).toContain('4.80');
    expect(html).toContain('5,000');
    expect(html).toContain('at least 1,000 ratings');
    expect(html).not.toContain('Published');
    expect(html).toContain('<table id="year-books-table" data-default-sort="avgRating">');
    expect(html).toContain('data-sort="avgRating"');
    expect(html).toContain('data-sort="ratings"');
    expect(YEAR_BOOK_SORT_ATTRIBUTES).toEqual({ avgRating: 'avg-rating', ratings: 'ratings' });
    expect(YEAR_BOOK_SORT_SCRIPT).toContain("querySelector('#year-books-table')");
    expect(html).toContain('data-book-id="3" data-ratings="5000" data-avg-rating="4.80"');
    expect(html).toContain('>Avg rating <span class="sort-arrow"');
    expect(html).toContain('># ratings <span class="sort-arrow"');
    expect(html).toContain('<a href="https://www.goodreads.com/list/tag/2024" target="_blank" rel="noopener noreferrer">list tag for 2024</a>');
    expect(html).toContain('<a href="https://www.goodreads.com/shelf/show/2024" target="_blank" rel="noopener noreferrer">shelf tag for 2024</a>');
    expect(html).toContain('<a href="https://www.goodreads.com/book/popular_by_date/2024" target="_blank" rel="noopener noreferrer">most popular books for 2024</a>');
    expect(html.indexOf('list/tag/2024')).toBeLessThan(html.indexOf('<table id="year-books-table"'));
    expect(html.indexOf('popular_by_date/2024')).toBeLessThan(html.indexOf('<table id="year-books-table"'));
  });

  it('reports an empty year and still links its list and shelf tags', () => {
    const html = renderYearTable([], 2026, 0, 0, 0);
    expect(html).toContain('No books matched');
    expect(html).toContain('0 works in 2026 out of 0 English-language works in scope.');
    expect(html).toContain('0 works in 2026 have at least 1,000 ratings.');
    expect(html).toContain('href="https://www.goodreads.com/list/tag/2026"');
    expect(html).toContain('href="https://www.goodreads.com/shelf/show/2026"');
    expect(html).toContain('href="https://www.goodreads.com/book/popular_by_date/2026"');
    expect(renderYearTable([], 1990, 0, 0, 0)).toContain('href="https://www.goodreads.com/book/popular_by_date/1990"');
    expect(renderYearTable([], 1980, 0, 0, 0)).toContain('href="https://www.goodreads.com/book/popular_by_date/1980"');
    expect(renderYearTable([], 2027, 0, 0, 0)).toContain('href="https://www.goodreads.com/shelf/show/2027"');
  });

  it('renders Top Rated by Year rows by most ratings, with no minimum floor', () => {
    const books: YearBook[] = [
      { id: '1', title: 'Most Ratings', author: 'A', authorId: '101', avgRating: 3.7, ratings: 5000, year: 2024, genre: 'Science Fiction' },
      { id: '2', title: 'Higher Avg', author: 'B', authorId: '102', avgRating: 4.9, ratings: 700, year: 2024 },
      { id: '3', title: 'Tie More Ratings', author: 'C', authorId: '103', avgRating: 4.1, ratings: 5000, year: 2024 },
    ];
    const html = renderTopRatedYearTable(books, 2024, 1500, 369316);
    expect(html.indexOf('Tie More Ratings')).toBeLessThan(html.indexOf('Most Ratings'));
    expect(html.indexOf('Most Ratings')).toBeLessThan(html.indexOf('Higher Avg'));
    expect(html).toContain('1,500 works in 2024 out of 369,316 English-language works in scope.');
    expect(html.indexOf('works in 2024 out of')).toBeLessThan(html.indexOf('English-language works published in 2024'));
    expect(html).toContain('English-language works published in 2024');
    expect(html).toContain('No minimum ratings requirement');
    expect(html).toContain('top 1,000');
    expect(html).toContain('<a href="https://www.goodreads.com/genres/science-fiction" target="_blank" rel="noopener noreferrer">Science Fiction</a>');
    expect(html).not.toContain('at least 1,000 ratings');
    expect(html).toContain('href="https://www.goodreads.com/list/tag/2024"');
    expect(html).toContain('href="https://www.goodreads.com/shelf/show/2024"');
    expect(html).toContain('href="https://www.goodreads.com/book/popular_by_date/2024"');
    expect(html).toContain('<table id="year-books-table" data-default-sort="ratings">');
    expect(html).toContain('data-sort="avgRating"');
    expect(html).toContain('data-sort="ratings"');
    expect(html).toContain('data-book-id="2" data-ratings="700" data-avg-rating="4.90"');
    expect(html).toContain('># ratings <span class="sort-arrow"');

    const empty = renderTopRatedYearTable([], 2027, 0, 369316);
    expect(empty).toContain('0 works in 2027 out of 369,316 English-language works in scope.');
    expect(empty).toContain('No books matched this report');
    expect(empty).toContain('popular_by_date/2027');
    expect(renderTopRatedYearTable([books[0]], 2024, 1, 10)).toContain(
      '1 work in 2024 out of 10 English-language works in scope.',
    );
  });

  it('sorts year tables by avg rating and # ratings using the client script', () => {
    expect(YEAR_BOOK_SORT_SCRIPT).toContain("querySelector('#year-books-table')");
    expect(YEAR_BOOK_SORT_SCRIPT).toContain('"avgRating":"avg-rating"');
    expect(YEAR_BOOK_SORT_SCRIPT).toContain('"ratings":"ratings"');

    const books: YearBook[] = [
      { id: '1', title: 'Lower Avg', author: 'A', authorId: '101', avgRating: 4.5, ratings: 9000, year: 2024 },
      { id: '2', title: 'Fewer Ratings', author: 'B', authorId: '102', avgRating: 4.8, ratings: 2000, year: 2024 },
      { id: '3', title: 'More Ratings', author: 'C', authorId: '103', avgRating: 4.8, ratings: 5000, year: 2024 },
    ];
    const html = renderYearTable(books, 2024, 3, 369316, 3);

    interface FakeEl {
      attrs: Record<string, string>;
      getAttribute: (name: string) => string | null;
      addEventListener: (type: string, fn: () => void) => void;
      click: () => void;
      querySelector: (selector: string) => FakeEl | null;
      querySelectorAll: (selector: string) => FakeEl[];
      appendChild: (child: FakeEl) => void;
      rows: FakeEl[];
      textContent: string;
    }
    function el(attrs: Record<string, string> = {}, options: { buttons?: FakeEl[]; tbody?: FakeEl } = {}): FakeEl {
      const handlers: Array<() => void> = [];
      const arrow: FakeEl = {
        attrs: {}, getAttribute: () => null, addEventListener: () => {}, click: () => {},
        querySelector: () => null, querySelectorAll: () => [], appendChild: () => {}, rows: [], textContent: '',
      };
      const node: FakeEl = {
        attrs,
        getAttribute: (name) => (name in attrs ? attrs[name] : null),
        addEventListener: (_type, fn) => handlers.push(fn),
        click: () => handlers.forEach((fn) => fn()),
        querySelector: (selector) => (selector === 'tbody' ? (options.tbody ?? null) : selector === '.sort-arrow' ? arrow : null),
        querySelectorAll: (selector) => (selector === '[data-sort]' ? (options.buttons ?? []) : []),
        appendChild: (child) => {
          const index = node.rows.indexOf(child);
          if (index !== -1) node.rows.splice(index, 1);
          node.rows.push(child);
        },
        rows: [],
        textContent: '',
      };
      return node;
    }

    const buttons = [...html.matchAll(/data-sort="([^"]+)"/g)].map((match) => el({ 'data-sort': match[1] }));
    const bodyRows = [...html.matchAll(/<tr data-book-id="([^"]+)"([^>]*)>/g)].map((match) => {
      const attrs: Record<string, string> = { 'data-book-id': match[1] };
      for (const attr of match[2].matchAll(/data-([a-z-]+)="([^"]*)"/g)) {
        attrs[`data-${attr[1]}`] = attr[2];
      }
      return el(attrs);
    });
    expect(bodyRows).toHaveLength(3);

    const tbody = el();
    tbody.rows = bodyRows;
    const table = el({ 'data-default-sort': 'avgRating' }, { buttons, tbody });
    const originalDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      querySelector: (selector: string) => (selector === '#year-books-table' ? table : null),
    };
    try {
      new Function(YEAR_BOOK_SORT_SCRIPT)();
      const order = (): string[] => tbody.rows.map((row) => row.attrs['data-book-id']);
      const click = (field: string): void => buttons.find((button) => button.attrs['data-sort'] === field)!.click();

      expect(order()).toEqual(['3', '2', '1']);
      click('ratings');
      expect(order()).toEqual(['1', '3', '2']);
      click('ratings');
      expect(order()).toEqual(['2', '3', '1']);
      click('avgRating');
      expect(order()).toEqual(['2', '3', '1']);
      click('avgRating');
      expect(order()).toEqual(['1', '2', '3']);
    } finally {
      (globalThis as { document?: unknown }).document = originalDocument;
    }
  });

  it('defines three title reports and one list-tag report', () => {
    expect(TITLE_REPORTS.map((report) => report.id)).toEqual([
      'titles/first-char',
      'titles/last-char',
      'titles/first-word',
    ]);
    expect(LIST_TAG_REPORT.id).toBe('lists/top-list-tags');
  });

  it('computes title char and first-word stats with the 1000-book floor', () => {
    const titles = [
      ...Array.from({ length: TITLE_MIN_BOOKS }, () => 'Alpha'),
      ...Array.from({ length: 5 }, () => 'Beta'),
      'The Odyssey (The Odyssey, #1)',
    ];
    const stats = computeTitleStats(titles);
    expect(stats.total).toBe(TITLE_MIN_BOOKS + 6);
    expect(stats.firstChar).toEqual([{ char: 'A', count: TITLE_MIN_BOOKS }]);
    expect(stats.lastChar).toEqual([{ char: 'a', count: TITLE_MIN_BOOKS + 5 }]);
    expect(stats.firstWords.map((row) => row.word)).toEqual(['alpha', 'beta', 'the']);
    expect(stats.firstWords[0]).toEqual({ word: 'alpha', count: TITLE_MIN_BOOKS });
  });

  it('renders ranked first words', () => {
    const html = renderFirstWordTable([
      { word: 'the', count: 12 },
      { word: 'a', count: 5 },
    ]);
    expect(html).toContain('<td>the</td>');
    expect(html).toContain('<td>a</td>');
    expect(html.indexOf('<td>the</td>')).toBeLessThan(html.indexOf('<td>a</td>'));
    expect(html).toContain('12');
    expect(renderFirstWordTable([])).toContain('No titles matched');
  });

  it('links title labels to list tags only when the tag exists', () => {
    const tags = new Set(['a', 'the']);
    const chars = renderFrequencyPage(
      'intro',
      [
        { label: 'A', count: 10 },
        { label: 'B', count: 5 },
      ],
      15,
      'First character',
      tags,
    );
    expect(chars).toContain('<a href="https://www.goodreads.com/list/tag/a" target="_blank" rel="noopener noreferrer">A</a>');
    expect(chars).toContain('<td>B</td>');
    expect(chars).not.toContain('/list/tag/b');
    expect(renderFrequencyPage('intro', [{ label: 'A', count: 1 }], 1, 'Last character')).not.toContain('/list/tag/a');

    const words = renderFirstWordTable(
      [
        { word: 'the', count: 2 },
        { word: 'year', count: 1 },
      ],
      tags,
    );
    expect(words).toContain('/list/tag/the');
    expect(words).toContain('<td>year</td>');
  });

  it('links list tags to their directory pages', () => {
    const html = renderListTagTable([
      { tagName: 'horror', lists: 1018 },
      { tagName: 'romance', lists: 900 },
    ]);
    expect(html).toContain('https://www.goodreads.com/list/tag/horror');
    expect(html).toContain('https://www.goodreads.com/list/tag/romance');
    expect(html).toContain('1,018');
    expect(html.indexOf('horror')).toBeLessThan(html.indexOf('romance'));
    expect(renderListTagTable([])).toContain('No list tags matched');
  });

  it('renders the /shelf top-tags table with rank, count, scrape date and conditional links', () => {
    const rows = [
      {
        tagName: 'romance',
        bookCount: 19_598_860,
        rank: 2,
        scrapedAt: '2026-11-20T12:34:56.789Z',
        hasListTag: true,
        genreName: 'romance',
      },
      {
        tagName: 'to-read',
        bookCount: 3_186_489_228,
        rank: 1,
        scrapedAt: '2026-11-20T12:34:56.789Z',
        hasListTag: false,
        genreName: null,
      },
    ];

    const intro = renderTopTagIntro(rows);
    expect(intro).toContain('Top 1,000 tags');
    expect(intro).toContain('2026-11-20 12:34:56 UTC');
    expect(renderTopTagIntro([])).not.toContain('Snapshot taken');

    const html = renderTopTagTable(rows);
    expect(html).toContain('id="top-tags-table"');
    expect(html).toContain('data-default-sort="rank"');
    expect(html.indexOf('to-read')).toBeLessThan(html.indexOf('romance'));
    expect(html).toContain('data-rank="1" data-tag-name="to-read" data-book-count="3186489228"');
    expect(html).toContain('3,186,489,228');
    expect(html).toContain('2026-11-20 12:34:56 UTC');
    expect(html).toContain('https://www.goodreads.com/shelf/show/to-read');
    expect(html).toContain('https://www.goodreads.com/list/tag/romance');
    expect(html).toContain('https://www.goodreads.com/genres/romance');
    expect(html).not.toContain('https://www.goodreads.com/list/tag/to-read');
    expect(html).not.toContain('https://www.goodreads.com/genres/to-read');
    for (const field of ['rank', 'tagName', 'bookCount', 'scrapedAt']) {
      expect(html).toContain(`data-sort="${field}"`);
    }
    expect(TOP_TAG_SORT_ATTRIBUTES).toEqual({
      rank: 'rank',
      tagName: 'tag-name',
      bookCount: 'book-count',
      scrapedAt: 'scraped-at',
    });
    expect(TOP_TAG_SORT_SCRIPT).toContain("querySelector('#top-tags-table')");
    expect(renderTopTagTable([])).toContain('npm run shelf-tag-directory');
  });

  it('loads top tags with local list-tag and genre links', () => {
    const db = getDb();
    const stamp = '2026-11-20T00:00:00.000Z';
    const insertShelf = db.prepare(
      'INSERT INTO shelf_tag_directory (tag_name, book_count, rank, scraped_at) VALUES (?, ?, ?, ?)',
    );
    insertShelf.run('horror', 5000, 5, stamp);
    insertShelf.run('sf', 4000, 6, stamp);
    insertShelf.run('no-links', 3000, 7, stamp);
    db.prepare(
      'INSERT INTO list_tags (list_id, tag_name, first_seen, last_seen, from_sidebar, from_directory) VALUES (?, ?, ?, ?, ?, ?)',
    ).run('900', 'horror', stamp, stamp, 1, 0);
    db.prepare('INSERT INTO genres (name, member_count, first_seen, last_updated) VALUES (?, ?, ?, ?)').run(
      'horror',
      123,
      stamp,
      stamp,
    );
    db.prepare(
      'INSERT INTO genre_tag_xref (genre_name, tag_name, kind) VALUES (?, ?, ?)',
    ).run('science-fiction', 'sf', 'cognate');

    try {
      const rows = loadTopTagRows(10);
      const horror = rows.find((row) => row.tagName === 'horror');
      const sf = rows.find((row) => row.tagName === 'sf');
      const noLinks = rows.find((row) => row.tagName === 'no-links');
      expect(horror).toMatchObject({ rank: 5, bookCount: 5000, hasListTag: true, genreName: 'horror' });
      expect(sf).toMatchObject({ rank: 6, hasListTag: false, genreName: 'science-fiction' });
      expect(noLinks).toMatchObject({ rank: 7, hasListTag: false, genreName: null });
    } finally {
      db.prepare("DELETE FROM shelf_tag_directory WHERE tag_name IN ('horror', 'sf', 'no-links')").run();
      db.prepare("DELETE FROM list_tags WHERE list_id = '900'").run();
      db.prepare("DELETE FROM genres WHERE name = 'horror'").run();
      db.prepare("DELETE FROM genre_tag_xref WHERE tag_name = 'sf'").run();
    }
  });

  it('builds the tag-coverage report nav entry and links tags to shelves and genres', () => {
    const db = getDb();
    const stamp = '2026-11-20T00:00:00.000Z';
    db.prepare('INSERT INTO genres (name, member_count, first_seen, last_updated) VALUES (?, ?, ?, ?)').run(
      'fantasy',
      10,
      stamp,
      stamp,
    );
    try {
      expect(TAG_COVERAGE_REPORT).toMatchObject({ id: 'tags/coverage', title: 'Tag Coverage' });
      expect(TAG_COVERAGE_REPORT_LIMIT).toBe(10_000);

      const nav = renderNav(buildNav(), TAG_COVERAGE_REPORT.id, '../');
      expect(nav).toContain('href="../tags/coverage.html"');
      expect(nav).toContain('>Tag Coverage</a>');
      expect(nav).toContain('class="active"');

      const data = {
        rows: [
          {
            tag: 'fantasy',
            tagBooks: 600,
            newBooks: 1200,
            cumulative: 1200,
            pct: 12.3,
            avgRatings: 5432.4,
          },
          { tag: 'شعر', tagBooks: 949, newBooks: 100, cumulative: 1300, pct: 13.4 },
          { tag: 'lts', tagBooks: 603, newBooks: 50, cumulative: 1350, pct: 13.9, avgRatings: 100 },
        ],
        totalBooks: 10_000,
        totalTags: 3,
        reachedFull: false,
      };

      const intro = renderTagCoverageIntro(data);
      expect(intro).toContain('./tagCoverage.sh --limit 10,000');
      expect(intro).toContain('10,000 unique books across 3 tags');
      expect(intro).toContain('Stopped at the 10,000-tag cap');

      const html = renderTagCoverageTable(data);
      expect(html).toContain('<th class="num">Coverage %</th>');
      expect(html).toContain('https://www.goodreads.com/shelf/show/fantasy');
      expect(html).toContain('https://www.goodreads.com/genres/fantasy');
      expect(html).toContain('>(genre)</a>');
      expect(html).toContain('dir="ltr"');
      expect(html).not.toContain('https://www.goodreads.com/genres/%D8%B4%D8%B9%D8%B1');
      expect(html).toContain('5,432');
      expect(html).toContain('8,800');
      expect(html).toContain('12.3%');
      expect(renderTagCoverageTable({ ...data, rows: [] })).toContain('Run a shelf-tag harvest first');
    } finally {
      db.prepare("DELETE FROM genres WHERE name = 'fantasy'").run();
    }
  });

  it('loads tag coverage from tag_books using the greedy set-cover order', () => {
    const db = getDb();
    const stamp = '2026-11-20T00:00:00.000Z';
    const insertTagBook = db.prepare(
      'INSERT INTO tag_books (tag_name, book_id, position, shelved, harvested_at) VALUES (?, ?, ?, ?, ?)',
    );
    insertTagBook.run('coverage-a', '1', 1, 100, stamp);
    insertTagBook.run('coverage-a', '2', 2, 100, stamp);
    insertTagBook.run('coverage-b', '3', 1, 100, stamp);
    try {
      const data = loadTagCoverageReportRows();
      const a = data.rows.findIndex((row) => row.tag === 'coverage-a');
      const b = data.rows.findIndex((row) => row.tag === 'coverage-b');
      expect(a).toBeGreaterThanOrEqual(0);
      expect(b).toBeGreaterThan(a);
      expect(data.totalBooks).toBeGreaterThanOrEqual(3);
      expect(data.totalTags).toBeGreaterThanOrEqual(2);
      expect(data.reachedFull).toBe(true);
    } finally {
      db.prepare("DELETE FROM tag_books WHERE tag_name IN ('coverage-a', 'coverage-b')").run();
    }
  });

  it('renders a sortable tag-book table with ratings, avg rating and #tags', () => {
    const report = tagBookReportsByRanking('ratings').find((entry) => entry.tag === 'romance')!;
    const intro = renderTagBookIntro(report);
    expect(intro).toContain('https://www.goodreads.com/list/tag/romance');
    expect(intro).toContain('https://www.goodreads.com/shelf/show/romance');
    expect(intro).toContain('target="_blank" rel="noopener noreferrer"');
    expect(intro).toContain('Top 1,000 books');
    expect(intro).toContain('by number of ratings');

    const tagCountReport = tagBookReportsByRanking('tagCount').find((entry) => entry.tag === 'romance')!;
    expect(renderTagBookIntro(tagCountReport)).toContain('by shelf count for the tag');
    expect(renderTagBookIntro(tagCountReport)).not.toContain('total number of tags');

    const rows = [
      { id: '2', title: 'Few Ratings', author: 'B', authorId: '', genre: 'Mystery', ratings: 500, avgRating: 4.9, shelved: 1 },
      { id: '1', title: 'Most Ratings', author: 'A', authorId: '7', genre: 'Fiction', ratings: 9000, avgRating: 3.8, shelved: 25 },
      { id: '3', title: 'No Avg', author: 'C', authorId: '', genre: '', ratings: 1000, avgRating: null, shelved: 10 },
    ];
    const html = renderTagBookTable(rows);
    expect(html.indexOf('Most Ratings')).toBeLessThan(html.indexOf('No Avg'));
    expect(html.indexOf('No Avg')).toBeLessThan(html.indexOf('Few Ratings'));
    expect(html).toContain('id="tag-books-table"');
    expect(html).toContain('data-default-sort="ratings"');
    for (const field of ['ratings', 'avgRating', 'shelved']) {
      expect(html).toContain(`data-sort="${field}"`);
    }
    expect(TAG_BOOK_SORT_ATTRIBUTES).toEqual({ ratings: 'ratings', avgRating: 'avg-rating', shelved: 'shelved' });
    expect(TAG_BOOK_SORT_SCRIPT).toContain("querySelector('#tag-books-table')");
    expect(html).toContain('data-ratings="9000" data-avg-rating="3.80" data-shelved="25"');
    expect(html).toContain('3.80');
    expect(html).toContain('>Avg rating <span class="sort-arrow"');
    expect(html).toContain('>Shelved <span class="sort-arrow"');
    expect(html).toContain('<th>Genre</th>');
    expect(html).toContain('https://www.goodreads.com/genres/fiction');
    expect(html).toContain('>Fiction</a>');
    expect(html).not.toContain('# tags');
    expect(html).toContain('https://www.goodreads.com/author/show/7');

    const tagCountHtml = renderTagBookTable(rows, 'tagCount');
    expect(tagCountHtml).toContain('data-default-sort="shelved"');
    expect(tagCountHtml.indexOf('Most Ratings')).toBeLessThan(tagCountHtml.indexOf('No Avg'));
    expect(tagCountHtml.indexOf('No Avg')).toBeLessThan(tagCountHtml.indexOf('Few Ratings'));
    expect(renderTagBookTable([])).toContain('No books matched');
  });

  it('loads top books per tag from the xref with each tag’s shelf count', () => {
    const db = getDb();
    const insertBook = db.prepare(
      'INSERT INTO books (id, title, author, author_id, genres, ratings, avg_rating, last_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const insertTag = db.prepare(
      'INSERT INTO tag_books (tag_name, book_id, position, shelved, harvested_at) VALUES (?, ?, ?, ?, ?)',
    );
    const stamp = '2026-11-20T00:00:00.000Z';
    const ids = ['7001', '7002', '7003'];
    const tags = ['romance', 'fantasy', 'science-fiction', 'graphic-novels'];
    try {
      insertBook.run('7001', 'Tagged A', 'Author A', '1', '["Fiction"]', 5000, 4.5, stamp);
      insertBook.run('7002', 'Tagged B', 'Author B', '2', '["Young Adult","Fantasy"]', 9000, 3.2, stamp);
      insertBook.run('7003', 'Tagged C', 'Author C', '3', null, 1000, 4.0, stamp);
      insertTag.run('romance', '7001', 1, 50, stamp);
      insertTag.run('romance', '7002', 2, 900, stamp);
      insertTag.run('romance', '7003', 3, 300, stamp);
      insertTag.run('fantasy', '7001', 1, 50, stamp);
      insertTag.run('fantasy', '7002', 2, 900, stamp);
      insertTag.run('science-fiction', '7002', 1, 10, stamp);
      insertTag.run('graphic-novels', '7003', 1, 20, stamp);

      const byTag = loadTagBookReports(['romance', 'fantasy'], 2);
      const romance = byTag.get('romance')!;
      expect(romance.map((book) => book.id)).toEqual(['7002', '7001']);
      expect(romance.map((book) => book.ratings)).toEqual([9000, 5000]);
      expect(romance.map((book) => book.shelved)).toEqual([900, 50]);
      expect(romance.map((book) => book.genre)).toEqual(['Young Adult', 'Fiction']);
      expect(romance[0]).toMatchObject({ title: 'Tagged B', author: 'Author B', authorId: '2', avgRating: 3.2 });
      expect(byTag.get('fantasy')?.map((book) => book.id)).toEqual(['7002', '7001']);
      expect(byTag.get('fantasy')?.map((book) => book.shelved)).toEqual([900, 50]);
      expect(loadTagBookReports(['missing-tag']).get('missing-tag')).toEqual([]);
    } finally {
      const idHoles = ids.map(() => '?').join(', ');
      const tagHoles = tags.map(() => '?').join(', ');
      db.prepare(`DELETE FROM tag_books WHERE tag_name IN (${tagHoles})`).run(...tags);
      db.prepare(`DELETE FROM books WHERE id IN (${idHoles})`).run(...ids);
    }
  });

  it('loads true top books by tag shelf count, not the ratings top-N re-sorted', () => {
    const db = getDb();
    const insertBook = db.prepare(
      'INSERT INTO books (id, title, author, author_id, genres, ratings, avg_rating, last_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const insertTag = db.prepare(
      'INSERT INTO tag_books (tag_name, book_id, position, shelved, harvested_at) VALUES (?, ?, ?, ?, ?)',
    );
    const stamp = '2026-11-20T00:00:00.000Z';
    const ids = ['7101', '7102', '7103'];
    try {
      insertBook.run('7101', 'High Ratings', 'Author A', '1', '["Fantasy"]', 9000, 4.5, stamp);
      insertBook.run('7102', 'Most Shelved', 'Author B', '2', '["Mystery","Thriller"]', 100, 3.2, stamp);
      insertBook.run('7103', 'Middle', 'Author C', '3', null, 500, 4.0, stamp);
      insertTag.run('romance', '7101', 1, 10, stamp);
      insertTag.run('romance', '7102', 1, 900, stamp);
      insertTag.run('fantasy', '7102', 2, 800, stamp);
      insertTag.run('science-fiction', '7102', 3, 700, stamp);
      insertTag.run('graphic-novels', '7102', 4, 600, stamp);
      insertTag.run('manga', '7102', 5, 500, stamp);
      insertTag.run('romance', '7103', 1, 200, stamp);
      insertTag.run('fantasy', '7103', 2, 150, stamp);

      expect(loadTagBookReports(['romance'], 2).get('romance')?.map((book) => book.id)).toEqual([
        '7101',
        '7103',
      ]);
      const byTagCount = loadTagBookReportsByTagCount(['romance'], 2).get('romance')!;
      expect(byTagCount.map((book) => book.id)).toEqual(['7102', '7103']);
      expect(byTagCount.map((book) => book.shelved)).toEqual([900, 200]);
      expect(byTagCount.map((book) => book.genre)).toEqual(['Mystery', '']);
      expect(byTagCount[0]).toMatchObject({ title: 'Most Shelved', ratings: 100, avgRating: 3.2 });
      expect(loadTagBookReportsByTagCount(['missing-tag']).get('missing-tag')).toEqual([]);
    } finally {
      const holes = ids.map(() => '?').join(', ');
      db.prepare(`DELETE FROM tag_books WHERE book_id IN (${holes})`).run(...ids);
      db.prepare(`DELETE FROM books WHERE id IN (${holes})`).run(...ids);
    }
  });

  it('escapes html', () => {
    expect(escapeHtml(`<a & "b" 'c'>`)).toBe('&lt;a &amp; &quot;b&quot; &#39;c&#39;&gt;');
  });

  it('renders nav sections and the active link', () => {
    const html = renderNav(buildNav(), 'author/top-authors-by-ratings', '../');
    expect(html).toContain('Genres');
    expect(html).toContain('href="../genres/books-and-ratings.html"');
    expect(html).toContain('Books and Ratings');
    expect(html).toContain('Overall');
    expect(html).toContain('Author');
    expect(html).toContain('Book ID');
    expect(html).toContain('Book Detail');
    expect(html).toContain('Titles');
    expect(html).toContain('Highest Rated by Year');
    expect(html).toContain('Top Rated by Year');
    const authorStart = html.indexOf('<summary class="nav-heading">Author</summary>');
    const authorSection = html.slice(authorStart, html.indexOf('</details>', authorStart));
    expect(authorSection).toContain('<div class="nav-groups">');
    expect(authorSection.match(/<div class="nav-group">/g)).toHaveLength(4);
    expect(authorSection).toContain('<span class="nav-group-label">recently discovered</span>');
    expect(authorSection).toContain('<span class="nav-group-label">top avg rating</span>');
    expect(authorSection).toContain('<span class="nav-group-label">bottom avg rating</span>');
    expect(authorSection).toContain(
      '<a class="active" title="Top Authors by Ratings" href="../author/top-authors-by-ratings.html">ratings</a>',
    );
    for (const [label, href, title] of [
      ['reviews', 'author/top-authors-by-reviews', 'Top Authors by Reviews'],
      ['shelves', 'author/top-authors-by-shelves', 'Top Authors by Shelves'],
      ['catalog', 'author/top-authors-by-catalog-pages', 'Top Authors by Catalog Pages'],
      ['histogram', AUTHOR_TOP_BOOK_HISTOGRAM_REPORT.id, AUTHOR_TOP_BOOK_HISTOGRAM_REPORT.navLabel],
      ['100', RECENTLY_DISCOVERED_AUTHORS_REPORTS[0].id, RECENTLY_DISCOVERED_AUTHORS_REPORTS[0].title],
      ['1k', RECENTLY_DISCOVERED_AUTHORS_REPORTS[1].id, RECENTLY_DISCOVERED_AUTHORS_REPORTS[1].title],
      ['100k', 'author/top-authors-by-avg-rating-min-100k', 'Top Authors by Avg Rating (min 100k ratings)'],
      ['10k', 'author/top-authors-by-avg-rating-min-10k', 'Top Authors by Avg Rating (min 10k ratings)'],
      ['1k', 'author/top-authors-by-avg-rating-min-1k', 'Top Authors by Avg Rating (min 1k ratings)'],
      ['10k', 'author/bottom-authors-by-avg-rating-min-10k', 'Bottom Authors by Avg Rating (min 10k ratings)'],
      ['1k', 'author/bottom-authors-by-avg-rating-min-1k', 'Bottom Authors by Avg Rating (min 1k ratings)'],
    ]) {
      expect(authorSection).toContain(
        `<a title="${title}" href="../${href}.html">${label}</a>`,
      );
    }
    expect(authorSection).not.toContain(
      '<li><a href="../author/top-authors-by-ratings.html">Top Authors by Ratings</a></li>',
    );
    const listsStart = html.indexOf('<summary class="nav-heading">Lists</summary>');
    const listsSection = html.slice(listsStart, html.indexOf('</details>', listsStart));
    expect(listsSection.match(/<div class="nav-group">/g)).toHaveLength(2);
    for (const [label, id, title] of [
      ['books', 'lists/most-books', 'Most Books'],
      ['voters', 'lists/most-voters', 'Most Voters'],
      ['likes', 'lists/most-likes', 'Most Likes'],
      ['likes/voter', 'lists/likes-per-voter', 'Likes / Voters'],
      ['earliest', 'lists/earliest-created', 'Earliest Created'],
      ['latest', 'lists/latest-created', 'Latest Created'],
      ['histograms', LIST_HISTOGRAMS_REPORT.id, LIST_HISTOGRAMS_REPORT.navLabel],
      ['updated', LIST_UPDATED_REPORT.id, LIST_UPDATED_REPORT.navLabel],
      ['changes', LIST_MOST_CHANGES_REPORT.id, LIST_MOST_CHANGES_REPORT.navLabel],
      ['static', STATIC_LISTS_REPORT.id, STATIC_LISTS_REPORT.navLabel],
      ['list tags', LIST_TAG_REPORT.id, LIST_TAG_REPORT.navLabel],
      ['missing', LIST_SITEMAP_GAP_REPORT.id, LIST_SITEMAP_GAP_REPORT.navLabel],
      ['books', LIST_CREATOR_BOOKS_REPORT.id, LIST_CREATOR_BOOKS_REPORT.navLabel],
      ['likes', LIST_CREATOR_LIKES_REPORT.id, LIST_CREATOR_LIKES_REPORT.navLabel],
      ['lists', LIST_CREATOR_REPORT.id, LIST_CREATOR_REPORT.navLabel],
      ['voters', LIST_CREATOR_VOTERS_REPORT.id, LIST_CREATOR_VOTERS_REPORT.navLabel],
    ]) {
      expect(listsSection).toContain(
        `<a title="${title}" href="../${id}.html">${label}</a>`,
      );
    }
    expect(listsSection).not.toContain(
      '<li><a href="../lists/most-books.html">Most Books</a></li>',
    );
    expect(listsSection).toContain('<span class="nav-group-label">creator:</span>');
    expect(html).not.toContain('<summary class="nav-heading">Creator</summary>');

    // The four heavy book scopes use the same labelled inline groups as Author.
    for (const heading of ['Works (English)', 'Book ID', 'Work ID', 'Works']) {
      const start = html.indexOf(`<summary class="nav-heading">${heading}</summary>`);
      const section = html.slice(start, html.indexOf('</details>', start));
      expect(section, `${heading} nav should be grouped`).toContain('<div class="nav-groups">');
      expect(section.match(/<div class="nav-group">/g), heading).toHaveLength(8);
      expect(section, heading).not.toContain('<li>');
      for (const label of [
        'top by:',
        'skewness:',
        'variance:',
        'kurtosis:',
        'review ratio:',
        'avg rating:',
        'avg rating hist:',
        'recently discovered:',
      ]) {
        expect(section, `${heading} needs the ${label} group`).toContain(
          `<span class="nav-group-label">${label}</span>`,
        );
      }
    }
    expect(html).toContain('href="../author/top-authors-by-ratings.html"');
    expect(html).toContain('class="active"');
    expect(html).toContain(
      '<a title="Book ID — Top by Ratings" href="../book-id/ratings.html">ratings</a>',
    );
    expect(html).toContain('href="../book-id/ratings.html"');
    expect(html).toContain('href="../lists/most-books.html"');
    expect(html).toContain(`href="../${LIST_UPDATED_REPORT.id}.html"`);
    expect(html).toContain(LIST_UPDATED_REPORT.navLabel);
    expect(html).toContain('href="../lists/static-lists.html"');
    expect(html).toContain('Static Lists');
    expect(html).toContain('Creators with Most Lists');
    expect(html).toContain('href="../year/2027.html"');
    expect(html).toContain('href="../year/2026.html"');
    expect(html).toContain('href="../year/2000.html"');
    expect(html).toContain('href="../year/1990.html"');
    expect(html).toContain('href="../year/1980.html"');
    expect(html).toContain('href="../top-rated-year/2027.html"');
    expect(html).toContain('href="../top-rated-year/2026.html"');
    expect(html).toContain('href="../top-rated-year/2000.html"');
    expect(html).toContain('href="../top-rated-year/1990.html"');
    expect(html).toContain('href="../top-rated-year/1980.html"');
    expect(html).toContain('href="../titles/first-char.html"');
    expect(html).toContain('href="../titles/first-word.html"');
    expect(html).toContain('href="../lists/top-list-tags.html"');
    expect(html).toContain(
      '<a title="Works (English) — Highest Skewness (min 100k ratings)" href="../works-en/highest-skewness-min-100k.html">high 100k</a>',
    );
    expect(html).toContain('href="../book-id/highest-skewness-min-100k.html"');
    expect(html).toContain('href="../book-id/highest-skewness-min-10k.html"');
    expect(html).toContain('href="../book-id/lowest-skewness-min-100k.html"');
    expect(html).toContain('href="../works-en/lowest-skewness-min-10k.html"');
    expect(html).toContain('href="../work-id/highest-variance-min-100k.html"');
    expect(html).toContain('href="../work-id/highest-variance-min-10k.html"');
    expect(html).toContain('href="../book-id/lowest-variance-min-100k.html"');
    expect(html).toContain('href="../works-en/lowest-variance-min-10k.html"');
    expect(html).toContain('href="../works/highest-kurtosis-min-100k.html"');
    expect(html).toContain('href="../book-id/highest-kurtosis-min-10k.html"');
    expect(html).toContain('href="../works/lowest-kurtosis-min-100k.html"');
    expect(html).toContain('href="../works/lowest-kurtosis-min-10k.html"');
    expect(html).toContain('href="../works-en/highest-avg-rating-min-1k.html"');
    expect(html).toContain('href="../book-id/highest-avg-rating-min-100.html"');
    expect(html).toContain('href="../book-id/lowest-avg-rating-min-1k.html"');
    expect(html).toContain('href="../work-id/lowest-avg-rating-min-100.html"');
    expect(html).toContain('href="../works/highest-review-ratio-min-1k.html"');
    expect(html).toContain('href="../works-en/highest-review-ratio-min-100.html"');
    expect(html).toContain('href="../per-field.html"');
    expect(html).toContain('href="../ratings-histogram.html"');
    expect(html).toContain('href="../publication-years.html"');
    expect(html).toContain('href="../books-added.html"');
    expect(html).toContain('href="../authors-added.html"');
    expect(html).toContain('href="../author/top-authors-by-avg-rating-min-1k.html"');
    expect(html).toContain('href="../author/bottom-authors-by-avg-rating-min-1k.html"');
    expect(html).toContain('href="../book-detail/publishers-most-books.html"');
    expect(html).toContain('href="../book-detail/publishers-most-ratings.html"');
    // Expando: only the section holding the active report starts open.
    expect(html).toContain('<details class="nav-section" open>\n<summary class="nav-heading">Author</summary>');
    expect(html).toContain('<details class="nav-section">\n<summary class="nav-heading">Overall</summary>');
    // Empty sections keep the muted badge and no details element.
    expect(html).toContain('<summary class="nav-heading">Genres</summary>');
    expect(html).toContain('href="../tags/top-tags.html"');
    expect(html).toContain('href="../tags/first-page-books.html"');
    expect(html).toContain('href="../tags/coverage.html"');
    expect(html).toContain('href="../genres/by-year.html"');
    expect(html).toContain('>By Year</a>');
    expect(html).toContain('href="../genres/similarity-tags.html"');
    expect(html).toContain('<details class="nav-section">\n<summary class="nav-heading">Tags</summary>');

    // The broad identity scopes are parked at the bottom behind a divider.
    const headings = [...html.matchAll(/<summary class="nav-heading">([^<]+)<\/summary>/g)].map(
      (match) => match[1],
    );
    expect(headings.slice(-3)).toEqual(['Book ID', 'Work ID', 'Works']);
    expect(html.indexOf('Tag Books — by Shelf Count')).toBeLessThan(html.indexOf('<hr class="nav-divider">'));
    expect(html.indexOf('<hr class="nav-divider">')).toBeLessThan(
      html.indexOf('<summary class="nav-heading">Book ID</summary>'),
    );
    expect(html.indexOf('<summary class="nav-heading">Works (English)</summary>')).toBeLessThan(
      html.indexOf('<hr class="nav-divider">'),
    );

    // Author, Lists (including its creator line), the four heavy scopes, and
    // Books — by List use labelled inline groups; the two by-year and two
    // tag-book sections use wrapping inline links.
    expect(html.match(/<div class="nav-groups">/g)).toHaveLength(7);
    expect(html.match(/<div class="nav-inline">/g)).toHaveLength(4);
    expect(html).toContain('<a href="../year/2027.html">2027</a>');
    expect(html).toContain('<a href="../top-rated-year/2027.html">2027</a>');
    expect(html).not.toContain('<li><a href="../year/2027.html">2027</a></li>');
    const yearHtml = renderNav(buildNav(), 'year/2024', '../');
    expect(yearHtml).toContain(
      '<details class="nav-section" open>\n<summary class="nav-heading">Highest Rated by Year</summary>',
    );
    expect(yearHtml).toContain('<a class="active" href="../year/2024.html">2024</a>');
  });

  it('keeps the active report highlighted inside a grouped book nav section', () => {
    const html = renderNav(buildNav(), 'book-id/highest-skewness-min-100k', '../');
    const start = html.indexOf('<summary class="nav-heading">Book ID</summary>');
    const section = html.slice(start, html.indexOf('</details>', start));

    expect(html).toContain('<details class="nav-section" open>\n<summary class="nav-heading">Book ID</summary>');
    expect(section).toContain(
      '<a class="active" title="Book ID — Highest Skewness (min 100k ratings)" href="../book-id/highest-skewness-min-100k.html">high 100k</a>',
    );
    expect(section).toContain(
      '<a title="Book ID — Top by Ratings" href="../book-id/ratings.html">ratings</a>',
    );
  });

  it('renders placeholder cache-size stats filled by the shared stats.js', () => {
    expect(formatCompactCount(22_300_000)).toBe('22.3M');
    expect(formatCompactCount(6_964_437)).toBe('7.0M');
    expect(formatCompactCount(489_185)).toBe('489K');
    expect(formatCompactCount(1_674)).toBe('1.7K');

    const stats = [
      { label: 'book_id', value: '22.3M' },
      { label: 'book details', value: '489K' },
      { label: 'genres', value: '1,674' },
    ];
    const html = renderNav(buildNav(), null, '');
    expect(html.indexOf('class="brand"')).toBeLessThan(html.indexOf('class="nav-stats"'));
    expect(html.indexOf('class="nav-stats"')).toBeLessThan(html.indexOf('<details class="nav-section"'));
    expect(html).toContain('<div class="nav-stats" data-nav-stats aria-label="Local cache sizes" hidden>');
    for (const stat of stats) {
      expect(html).toContain(`data-nav-stat="${stat.label}"`);
      // Counter values must not be baked into the page: they would make every
      // page differ whenever the crawl advances.
      expect(html).not.toContain(`>${stat.value}</span>`);
    }

    const script = renderNavStatsScript(stats);
    for (const stat of stats) {
      expect(script).toContain(`"${stat.label}":"${stat.value}"`);
    }
    expect(script).toContain("document.querySelectorAll('[data-nav-stat]')");
    expect(script).toContain('blocks[j].hidden = false');
  });

  it('renders a page with title, generated stamp, nav and content', () => {
    const html = renderPage({
      title: 'Top <Authors>',
      nav: buildNav(),
      activeId: 'author/top-authors-by-ratings',
      rootPrefix: '../',
      content: '<p>hello</p>',
      generatedAt: '2026-11-11T12:34:56.789Z',
    });
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('<title>Top &lt;Authors&gt; — Goodreads Zeitgeist</title>');
    expect(html).toContain('<h1>Top &lt;Authors&gt;</h1>');
    expect(html).toContain('Last generated: 2026-11-11 12:34:56 UTC');
    expect(html).toContain('<p>hello</p>');
    expect(html).toContain('.nav-section > summary');
    expect(html).toContain('.nav-section[open] > summary::before');

    const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
    const mobileStart = css.indexOf('@media (max-width:720px)');
    const desktopStart = css.indexOf('.nav-section { margin-bottom:16px; }');
    expect(desktopStart).toBeGreaterThanOrEqual(0);
    expect(mobileStart).toBeGreaterThan(desktopStart);
    expect(css).toContain(
      '.nav-group-label { min-width:0; color:var(--muted); font-size:0.72rem; white-space:nowrap; }',
    );
    const mobileCss = css.slice(mobileStart);
    expect(mobileCss).toContain(
      '.nav-section { margin-bottom:10px; border-bottom:1px solid var(--border); padding-bottom:6px; }',
    );
    expect(mobileCss).toContain('.nav-section > summary { padding:6px 0; }');
    expect(mobileCss).toContain(
      '.nav-inline a, .nav-group a { padding:6px 8px; background:#f4f4f4; }',
    );
    expect(mobileCss).toContain(
      '.nav-inline a.active, .nav-group a.active { background:var(--accent); color:#fff; }',
    );
    expect(mobileCss).not.toContain('.nav-group-label { min-width:84px; }');
  });

  it('renders a self-referencing canonical URL when supplied', () => {
    const html = renderPage({
      title: 'Canonical test',
      headTitle: 'Goodreads statistics — Canonical test',
      nav: buildNav(),
      activeId: null,
      rootPrefix: '../',
      content: '<p>hello</p>',
      generatedAt: '2026-11-11T12:34:56.789Z',
      canonicalUrl: 'https://example.test/site/top-rated-year/2011.html',
      description: 'English-language works published in 2011 & ranked by ratings.',
    });
    expect(html).toContain('<title>Goodreads statistics — Canonical test</title>');
    expect(html).toContain('<h1>Canonical test</h1>');
    expect(html).toContain('<link rel="canonical" href="https://example.test/site/top-rated-year/2011.html">');
    expect(html).toContain(
      '<meta name="description" content="English-language works published in 2011 &amp; ranked by ratings.">',
    );
  });

  it('renders a report note between the generated stamp and the report content', () => {
    const html = renderPage({
      title: 'Note test',
      nav: buildNav(),
      activeId: null,
      rootPrefix: '../',
      content: '<p>Existing intro.</p>',
      generatedAt: '2026-11-11T12:34:56.789Z',
      description: 'Existing description.',
      reportNoteHtml: '<section class="report-note prose"><p>Note text.</p></section>',
    });
    const generated = html.indexOf('class="generated"');
    const note = html.indexOf('<section class="report-note');
    const intro = html.indexOf('Existing intro.');
    expect(generated).toBeGreaterThanOrEqual(0);
    expect(note).toBeGreaterThan(generated);
    expect(intro).toBeGreaterThan(note);
    expect(html).toContain('<meta name="description" content="Existing description.">');
  });

  it('builds canonical URLs and sitemap XML from generated file paths', () => {
    expect(resolveSiteBaseUrl(' https://example.test/site/ ')).toBe('https://example.test/site');
    expect(canonicalUrlForFile('/tmp/site/index.html', '/tmp/site', DEFAULT_SITE_BASE_URL)).toBe(
      `${DEFAULT_SITE_BASE_URL}/`,
    );
    expect(canonicalUrlForFile('/tmp/site/top-rated-year/2011.html', '/tmp/site', DEFAULT_SITE_BASE_URL)).toBe(
      `${DEFAULT_SITE_BASE_URL}/top-rated-year/2011.html`,
    );

    const xml = renderSitemap([`${DEFAULT_SITE_BASE_URL}/`, `${DEFAULT_SITE_BASE_URL}/about.html`]);
    expect(xml).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      `  <url><loc>${DEFAULT_SITE_BASE_URL}/</loc></url>\n` +
      `  <url><loc>${DEFAULT_SITE_BASE_URL}/about.html</loc></url>\n` +
      '</urlset>\n',
    );

    const withLastmod = renderSitemap([
      { url: `${DEFAULT_SITE_BASE_URL}/`, lastmod: '2026-12-07T14:20:00.000Z' },
      { url: `${DEFAULT_SITE_BASE_URL}/about.html` },
    ]);
    expect(withLastmod).toBe(
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      `  <url><loc>${DEFAULT_SITE_BASE_URL}/</loc><lastmod>2026-12-07T14:20:00.000Z</lastmod></url>\n` +
      `  <url><loc>${DEFAULT_SITE_BASE_URL}/about.html</loc></url>\n` +
      '</urlset>\n',
    );
  });

  it('keeps the previous lastmod only when the page content is unchanged', () => {
    const page = (stamp: string, dateModified: string, body: string): string =>
      `<p class="generated">Last generated: ${stamp}</p>` +
      `<script type="application/ld+json">{"dateModified": "${dateModified}"}</script>` +
      `<p>${body}</p>`;

    const oldHtml = page('2026-12-01 10:00:00 UTC', '2026-12-01T10:00:00.000Z', 'Same body.');
    const newHtml = page('2026-12-07 14:20:00 UTC', '2026-12-07T14:20:00.000Z', 'Same body.');
    expect(unchangedPageLastmod(oldHtml, newHtml)).toBe('2026-12-01T10:00:00.000Z');

    const editedHtml = page('2026-12-07 14:20:00 UTC', '2026-12-07T14:20:00.000Z', 'New body.');
    expect(unchangedPageLastmod(oldHtml, editedHtml)).toBeNull();

    // Pages without Dataset JSON-LD (about/creator) fall back to their stamp.
    const plainOld = '<p class="generated">Last generated: 2026-12-01 10:00:00 UTC</p><p>Same body.</p>';
    const plainNew = '<p class="generated">Last generated: 2026-12-07 14:20:00 UTC</p><p>Same body.</p>';
    expect(unchangedPageLastmod(plainOld, plainNew)).toBe('2026-12-01T10:00:00.000Z');
    expect(unchangedPageLastmod('<p>No stamp.</p>', '<p>No stamp.</p>')).toBeNull();
  });

  it('derives meta descriptions from report intros and builds curated leader text', () => {
    expect(
      deriveDescription(
        '<p>Top &amp; <b>rated</b> books. Click a heading.</p><table><tr><td>ignored</td></tr></table>',
        'Fallback',
      ),
    ).toBe('Top & rated books. Click a heading.');
    expect(
      deriveDescription(
        '<p class="scope-toggle">View: <strong>All languages</strong> · <strong>English only</strong></p><p>Real report intro.</p>',
        'Fallback',
      ),
    ).toBe('Real report intro.');
    expect(describeScopeReport(BOOK_SCOPES[0], 'Top by Ratings', 'Ranked book IDs.')).toBe(
      'Book ID — Top by Ratings: Ranked book IDs.',
    );
    expect(truncateDescription('alpha beta gamma delta', 13)).toBe('alpha beta…');
    expect(compactRatings(4_500_000)).toBe('4.5M ratings');
    expect(compactRatings(12_000)).toBe('12K ratings');
    expect(compactRatings(950)).toBe('950 ratings');
    expect(describeWithLeaders('Top authors by ratings.', ['Alice', 'Bob', 'Carol'])).toBe(
      'Top authors by ratings. Led by Alice, Bob, and Carol.',
    );
    expect(describeWithLeaders('Top authors by ratings.', [])).toBe('Top authors by ratings.');
  });

  it('renders Dataset JSON-LD with provenance, canonical URL and measured variables', () => {
    const html = renderDatasetJsonLd({
      name: 'Top Rated by Year — 2011',
      description: 'Top Goodreads books published in 2011.',
      url: `${DEFAULT_SITE_BASE_URL}/top-rated-year/2011.html`,
      dateModified: '2026-11-26T09:25:00.000Z',
      variables: datasetVariablesFor('top-rated-year/2011'),
      siteBaseUrl: DEFAULT_SITE_BASE_URL,
    });
    expect(html).toContain('<script type="application/ld+json">');

    const json = html
      .replace(/^<script type="application\/ld\+json">\n/, '')
      .replace(/\n<\/script>$/, '');
    const payload = JSON.parse(json);
    expect(payload['@context']).toBe('https://schema.org');
    expect(payload['@type']).toBe('Dataset');
    expect(payload.name).toBe('Top Rated by Year — 2011');
    expect(payload.url).toBe(`${DEFAULT_SITE_BASE_URL}/top-rated-year/2011.html`);
    expect(payload['@id']).toBe(`${payload.url}#dataset`);
    expect(payload.codeRepository).toBe('https://github.com/mjfmjfmjf/goodreads-list-monitor');
    expect(payload.dateModified).toBe('2026-11-26T09:25:00.000Z');
    expect(payload.description.length).toBeGreaterThanOrEqual(50);
    expect(payload.creator).toMatchObject({
      '@type': 'Person',
      '@id': `${DEFAULT_SITE_BASE_URL}/creator.html#mitchell-j-friedman`,
      name: 'Mitchell J. Friedman',
    });
    expect(payload.creator.url).toBe(`${DEFAULT_SITE_BASE_URL}/creator.html`);
    expect(payload.creator.sameAs).toEqual([
      'https://github.com/mjfmjfmjf',
      'https://www.goodreads.com/user/show/970632-mitchell-friedman',
      'https://www.linkedin.com/in/mitchelljfriedman/',
    ]);
    expect(payload.isAccessibleForFree).toBe(true);
    expect(payload.license).toBe('https://creativecommons.org/licenses/by/4.0/');
    expect(payload.isPartOf).toMatchObject({ '@type': 'Dataset', name: 'Goodreads Zeitgeist' });
    expect(payload.variableMeasured.length).toBeGreaterThan(0);
    expect(payload.variableMeasured[0]).toMatchObject({ '@type': 'PropertyValue' });
    expect(datasetDescription('Short.').length).toBeGreaterThanOrEqual(50);
  });

  it('escapes angle brackets in Dataset JSON-LD so titles cannot close the script', () => {
    const html = renderDatasetJsonLd({
      name: '</script><img src=x onerror=alert(1)>',
      description: 'Short.',
      url: `${DEFAULT_SITE_BASE_URL}/index.html`,
      dateModified: '2026-11-26T09:25:00.000Z',
      variables: [{ name: 'Goodreads total ratings' }],
      siteBaseUrl: DEFAULT_SITE_BASE_URL,
      isRoot: true,
    });
    expect(html).not.toContain('</script><img');
    expect(html).toContain('\\u003c/script\\u003e');
    expect(html.match(/<\/script>/g)).toHaveLength(1);
  });

  it('maps report families to the variables their tables measure', () => {
    expect(datasetVariablesFor('overall/about')).toEqual([]);
    expect(datasetVariablesFor('overall').map((variable) => variable.name)).toContain('Goodreads total ratings');
    expect(datasetVariablesFor('author/top-authors-by-ratings').map((variable) => variable.name)).toContain(
      'Author total ratings',
    );
    expect(datasetVariablesFor('books/highest-vote-share').map((variable) => variable.name)).toContain('Vote share');
    expect(datasetVariablesFor('book-id/highest-skewness-min-100k').map((variable) => variable.name)).toContain(
      'Rating distribution skewness',
    );
    expect(datasetVariablesFor('top-rated-year/2011').map((variable) => variable.name)).toContain('Publication year');
    expect(
      datasetVariablesFor('book-detail/longest-works-by-page-count').map((variable) => variable.name),
    ).toContain('Page count');
    expect(datasetVariablesFor(LIST_CREATOR_BOOKS_REPORT.id).map((variable) => variable.name)).toContain(
      'Creator total list books',
    );
    expect(datasetVariablesFor(LIST_CREATOR_LIKES_REPORT.id).map((variable) => variable.name)).toContain(
      'Creator total list likes',
    );
    expect(datasetVariablesFor(LIST_CREATOR_VOTERS_REPORT.id).map((variable) => variable.name)).toContain(
      'Creator total list voters',
    );
  });

  it('builds the curated top-rated-year description with the leading book and ratings', () => {
    const yearBook = (title: string, ratings: number, avgRating = 4.5): YearBook => ({
      id: title,
      title,
      author: 'Author',
      authorId: '1',
      avgRating,
      ratings,
      year: 2011,
    });

    expect(
      describeTopRatedYear(2011, [
        yearBook('Short', 1_000),
        yearBook('Divergent', 4_500_000),
        yearBook('Fifty Shades of Grey', 3_700_000),
        yearBook('The Song of Achilles', 2_100_000),
      ]),
    ).toBe(
      'English-language works published in 2011 on Goodreads, ranked by total ratings. ' +
      'Led by Divergent (4.5M ratings), Fifty Shades of Grey, and The Song of Achilles.',
    );

    const highest = describeHighestRatedYear(2011, [
      yearBook('Best', 500_000, 4.7),
      yearBook('Second', 100_000, 4.6),
    ]);
    expect(highest).toContain('ranked by average rating');
    expect(highest).toContain('Led by Best (4.70 avg) and Second (4.60 avg).');
  });

  it('renders author rows with Goodreads links and every sortable column', () => {
    const authors = [
      author('1077326', {
        name: 'J.K. Rowling',
        numRatings: '1,234',
        numReviews: '56',
        numShelves: '7',
        catalogPages: 8,
        averageRating: '4.567',
      }),
    ];
    const html = renderAuthorTable(authors, 'numRatings', 'desc');
    expect(html).toContain('id="author-table" data-default-sort="numRatings" data-default-direction="desc"');
    expect(html).toContain('<th class="num rank-metric"><button type="button" class="sort-btn" data-sort="numRatings">Ratings');
    for (const [field, label] of Object.entries({
      numRatings: 'Ratings',
      numReviews: 'Reviews',
      numShelves: 'Shelves',
      catalogPages: 'Catalog pages',
      averageRating: 'Avg rating',
    })) {
      expect(html).toContain(`data-sort="${field}"`);
      expect(html).toContain(`>${label} <span class="sort-arrow" aria-hidden="true"></span>`);
    }
    expect(html.indexOf('data-sort="numRatings"')).toBeLessThan(html.indexOf('data-sort="numReviews"'));
    expect(html).toContain('data-author-id="1077326"');
    expect(html).toContain('data-num-ratings="1234"');
    expect(html).toContain('data-num-reviews="56"');
    expect(html).toContain('data-num-shelves="7"');
    expect(html).toContain('data-catalog-pages="8"');
    expect(html).toContain('data-avg-rating="4.567"');
    expect(html).toContain('href="https://www.goodreads.com/author/show/1077326"');
    expect(html).toContain('J.K. Rowling');
    expect(html).toContain('<td class="num rank-metric">1,234</td>');
    expect(html).toContain('<td class="num">4.57</td>');
    expect(renderAuthorTable(authors, 'averageRating', 'asc')).toContain('data-default-direction="asc"');
  });

  it('sorts the author table by every column with the client script', () => {
    type FakeEl = {
      attrs: Record<string, string>;
      rows: FakeEl[];
      textContent: string;
      getAttribute: (name: string) => string | null;
      addEventListener: (type: string, fn: () => void) => void;
      click: () => void;
      querySelector: (selector: string) => FakeEl | null;
      querySelectorAll: (selector: string) => FakeEl[];
      appendChild: (child: FakeEl) => void;
    };
    const leaf = (): FakeEl => ({
      attrs: {}, rows: [], textContent: '', getAttribute: () => null,
      addEventListener: () => {}, click: () => {}, querySelector: () => null,
      querySelectorAll: () => [], appendChild: () => {},
    });
    const el = (attrs: Record<string, string> = {}, options: { buttons?: FakeEl[]; tbody?: FakeEl } = {}): FakeEl => {
      const handlers: Array<() => void> = [];
      const arrow = leaf();
      const node: FakeEl = {
        attrs,
        rows: [],
        textContent: '',
        getAttribute: (name) => (name in attrs ? attrs[name] : null),
        addEventListener: (_type, fn) => handlers.push(fn),
        click: () => handlers.forEach((fn) => fn()),
        querySelector: (selector) => (selector === 'tbody' ? (options.tbody ?? null) : selector === '.sort-arrow' ? arrow : null),
        querySelectorAll: (selector) => (selector === '[data-sort]' ? (options.buttons ?? []) : []),
        appendChild: (child) => {
          const index = node.rows.indexOf(child);
          if (index !== -1) node.rows.splice(index, 1);
          node.rows.push(child);
        },
      };
      return node;
    };

    expect(AUTHOR_SORT_SCRIPT).toContain(JSON.stringify(AUTHOR_SORT_ATTRIBUTES));
    expect(AUTHOR_SORT_SCRIPT).toContain("querySelector('#author-table')");
    expect(AUTHOR_SORT_SCRIPT).toContain('data-default-direction');

    const authors = [
      author('a', { numRatings: '10', numReviews: '1', numShelves: '1', catalogPages: 1, averageRating: '4.5' }),
      author('b', { numRatings: '5', numReviews: '100', numShelves: '1', catalogPages: 9, averageRating: '3.5' }),
      author('c', { numRatings: '1', numReviews: '2', numShelves: '50', catalogPages: 2, averageRating: '4.9' }),
    ];
    const html = renderAuthorTable(authors, 'numRatings', 'desc');
    const buttons = [...html.matchAll(/data-sort="([^"]+)"/g)].map((match) => el({ 'data-sort': match[1] }));
    const bodyRows = [...html.matchAll(/<tr data-author-id="([^"]+)"([^>]*)>/g)].map((match) => {
      const attrs: Record<string, string> = { 'data-author-id': match[1] };
      for (const attr of match[2].matchAll(/data-([a-z-]+)="([^"]*)"/g)) attrs[`data-${attr[1]}`] = attr[2];
      return el(attrs);
    });
    expect(bodyRows).toHaveLength(3);
    expect(buttons.map((button) => button.attrs['data-sort']).sort()).toEqual(
      Object.keys(AUTHOR_SORT_ATTRIBUTES).sort(),
    );

    const tbody = el();
    tbody.rows = bodyRows;
    const table = el({ 'data-default-sort': 'numRatings', 'data-default-direction': 'desc' }, { buttons, tbody });
    const originalDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      querySelector: (selector: string) => (selector === '#author-table' ? table : null),
    };
    try {
      new Function(AUTHOR_SORT_SCRIPT)();
      const order = () => tbody.rows.map((row) => row.attrs['data-author-id']);
      const click = (field: string) => buttons.find((button) => button.attrs['data-sort'] === field)!.click();
      expect(order()).toEqual(['a', 'b', 'c']);
      click('numReviews');
      expect(order()).toEqual(['b', 'c', 'a']);
      click('numReviews');
      expect(order()).toEqual(['a', 'c', 'b']);
      click('averageRating');
      expect(order()).toEqual(['c', 'a', 'b']);
    } finally {
      (globalThis as { document?: unknown }).document = originalDocument;
    }
  });

  it('reports when no authors matched', () => {
    expect(renderAuthorTable([], 'numRatings')).toContain('No authors');
  });

  it('formats generated timestamps', () => {
    expect(formatGeneratedAt('2026-11-11T12:34:56.789Z')).toBe('2026-11-11 12:34:56 UTC');
    expect(formatGeneratedAt('not-a-date')).toBe('not-a-date');
  });

  it('renders histogram shares', () => {
    const acc = createAccumulators()['book-id'].metrics.ratings;
    acc.counts[0] = 1;
    acc.counts[1] = 2;
    acc.count = 3;
    const html = renderHistogram(acc, 3);
    expect(html).toContain('<td>0</td>');
    expect(html).toContain('33.3%');
    expect(html).toContain('66.7%');
  });

  it('renders top books best-first with work links and all five sortable metric columns', () => {
    const metric = BOOK_METRICS.find((candidate) => candidate.id === 'ratings')!;
    const html = renderTopBooks(
      [
        {
          id: '1',
          title: 'Low',
          author: 'A',
          authorId: '',
          workId: '',
          value: 10,
          ratings: 10,
          avgRating: 3.5,
          metrics: {
            ratings: 10,
            reviews: 5,
            'currently-reading': 1,
            'to-read': 2,
            'edition-count': 3,
          },
        },
        {
          id: '2',
          title: 'High',
          author: 'B',
          authorId: 'A2',
          workId: 'W2',
          value: 99,
          ratings: 99,
          avgRating: null,
        },
      ],
      metric,
      true,
    );
    expect(html.indexOf('High')).toBeLessThan(html.indexOf('Low'));
    expect(html).toContain('<th>Work ID</th>');
    expect(html).toContain('https://www.goodreads.com/work/editions/W2');
    expect(html).toContain('https://www.goodreads.com/book/show/2');
    expect(html).toContain('https://www.goodreads.com/author/show/A2');
    expect(html).toContain('<table id="top-books-table" data-default-sort="ratings">');
    expect(html.match(/data-sort="ratings"/g)).toHaveLength(1);
    for (const field of [...BOOK_METRICS.map((candidate) => candidate.id), 'avgRating']) {
      expect(html).toContain(`data-sort="${field}"`);
      expect(Object.values(BOOK_METRIC_SORT_ATTRIBUTES)).toContain(
        field === 'avgRating' ? 'avg-rating' : field,
      );
    }
    expect(html).toContain('data-reviews="5"');
    expect(html).toContain('<td class="num rank-metric">99</td>');
    expect(html).toContain('<td class="num">3.50</td>');
    expect(html).toContain('<td class="num">—</td>');
  });

  it('shows the same five metric columns and avg rating on every top-N metric table', () => {
    const metrics = {
      ratings: 123456,
      reviews: 900,
      'currently-reading': 80,
      'to-read': 7000,
      'edition-count': 42,
    };
    for (const id of BOOK_METRICS.map((candidate) => candidate.id)) {
      const metric = BOOK_METRICS.find((candidate) => candidate.id === id)!;
      const html = renderTopBooks(
        [
          {
            id: '1',
            title: 'Book',
            author: 'A',
            authorId: '',
            workId: '',
            value: metrics[id],
            ratings: 123456,
            avgRating: 4.25,
            metrics,
          },
        ],
        metric,
        false,
      );
      expect(html).toContain(`data-default-sort="${id}"`);
      for (const field of [...BOOK_METRICS.map((candidate) => candidate.id), 'avgRating']) {
        expect(html).toContain(`data-sort="${field}"`);
      }
      expect(html).toContain('data-ratings="123456"');
      expect(html).toContain('>123,456</td>');
      expect(html).toContain('<td class="num">4.25</td>');
      expect(html).toContain(
        `<th class="num rank-metric"><button type="button" class="sort-btn" data-sort="${id}">`,
      );
    }
  });

  it('sorts every metric column via BOOK_METRIC_SORT_SCRIPT, with missing values last', () => {
    const metric = BOOK_METRICS.find((candidate) => candidate.id === 'ratings')!;
    const html = renderTopBooks(
      [
        {
          id: '1',
          title: 'A',
          author: 'A',
          authorId: '',
          workId: '',
          value: 300,
          ratings: 300,
          avgRating: 4.1,
          metrics: { ratings: 300, reviews: 100, 'currently-reading': 10, 'to-read': 500, 'edition-count': 5 },
        },
        {
          id: '2',
          title: 'B',
          author: 'B',
          authorId: '',
          workId: '',
          value: 200,
          ratings: 200,
          avgRating: 4.9,
          metrics: { ratings: 200, reviews: 900, 'currently-reading': 50, 'to-read': 100, 'edition-count': 30 },
        },
        {
          id: '3',
          title: 'C',
          author: 'C',
          authorId: '',
          workId: '',
          value: 100,
          ratings: 100,
          avgRating: null,
          metrics: { ratings: 100, reviews: null, 'currently-reading': null, 'to-read': 1000, 'edition-count': null },
        },
      ],
      metric,
      false,
    );

    interface FakeEl {
      attrs: Record<string, string>;
      getAttribute: (name: string) => string | null;
      addEventListener: (type: string, fn: () => void) => void;
      click: () => void;
      querySelector: (selector: string) => FakeEl | null;
      querySelectorAll: (selector: string) => FakeEl[];
      appendChild: (child: FakeEl) => void;
      rows: FakeEl[];
      textContent: string;
    }
    const blank = (): FakeEl => ({
      attrs: {},
      getAttribute: () => null,
      addEventListener: () => {},
      click: () => {},
      querySelector: () => null,
      querySelectorAll: () => [],
      appendChild: () => {},
      rows: [],
      textContent: '',
    });
    const make = (attrs: Record<string, string> = {}, options: { buttons?: FakeEl[]; tbody?: FakeEl } = {}): FakeEl => {
      const handlers: Array<() => void> = [];
      const arrow = blank();
      return {
        attrs,
        getAttribute: (name) => (name in attrs ? attrs[name] : null),
        addEventListener: (_type, fn) => handlers.push(fn),
        click: () => handlers.forEach((fn) => fn()),
        querySelector: (selector) =>
          selector === 'tbody' ? (options.tbody ?? null) : selector === '.sort-arrow' ? arrow : null,
        querySelectorAll: (selector) => (selector === '[data-sort]' ? (options.buttons ?? []) : []),
        appendChild: (child) => {
          const index = tbody.rows.indexOf(child);
          if (index !== -1) tbody.rows.splice(index, 1);
          tbody.rows.push(child);
        },
        rows: [],
        textContent: '',
      };
    };
    const buttons = [...html.matchAll(/data-sort="([^"]+)"/g)].map((match) => make({ 'data-sort': match[1] }));
    const bodyRows = [...html.matchAll(/<tr data-book-id="([^"]+)"([^>]*)>/g)].map((match) => {
      const attrs: Record<string, string> = { 'data-book-id': match[1] };
      for (const attr of match[2].matchAll(/data-([a-z-]+)="([^"]*)"/g)) {
        attrs[`data-${attr[1]}`] = attr[2];
      }
      return make(attrs);
    });
    expect(bodyRows).toHaveLength(3);
    const tbody = make();
    tbody.rows = bodyRows;
    const table = make({ 'data-default-sort': 'ratings' }, { buttons, tbody });
    const originalDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      querySelector: (selector: string) => (selector === '#top-books-table' ? table : null),
    };
    try {
      new Function(BOOK_METRIC_SORT_SCRIPT)();
      const order = () => tbody.rows.map((row) => row.attrs['data-book-id']);
      const click = (field: string) => buttons.find((button) => button.attrs['data-sort'] === field)!.click();

      expect(order()).toEqual(['1', '2', '3']);
      click('reviews');
      expect(order()).toEqual(['2', '1', '3']);
      click('reviews');
      expect(order()).toEqual(['1', '2', '3']);
      click('to-read');
      expect(order()).toEqual(['3', '1', '2']);
      click('avgRating');
      expect(order()).toEqual(['2', '1', '3']);
      click('edition-count');
      expect(order()).toEqual(['2', '1', '3']);
    } finally {
      (globalThis as { document?: unknown }).document = originalDocument;
    }
  });

  it('renders derived tables best-first with ratio columns', () => {
    const skewness = DERIVED_REPORTS.find((report) => report.id === 'highest-skewness-min-100k')!;
    const html = renderDerivedTable(
      [
        { id: '1', title: 'Low', author: 'A', authorId: '', workId: '', value: 1, ratings: 200000, reviews: 0, avgRating: 3.1 },
        { id: '2', title: 'High', author: 'B', authorId: 'A2', workId: 'W2', value: 5, ratings: 100000, reviews: 0, avgRating: 4.55 },
      ],
      skewness,
      true,
    );
    expect(html.indexOf('High')).toBeLessThan(html.indexOf('Low'));
    expect(html).not.toContain('<th>Work ID</th>');
    expect(html).not.toContain('/work/editions/W2');
    expect(html).toContain('<th class="num">Avg rating</th>');
    expect(html).toContain('5.0000');
    expect(html).toContain('4.55');
    expect(html).toContain('3.10');
    expect(html).toContain('https://www.goodreads.com/book/show/2');
    expect(html).toContain('https://www.goodreads.com/author/show/A2');

    const kurtosis = DERIVED_REPORTS.find((report) => report.id === 'lowest-kurtosis-min-100k')!;
    const asc = renderDerivedTable(
      [
        { id: '1', title: 'Negative', author: 'A', authorId: '', workId: '', value: -2, ratings: 200000, reviews: 0, avgRating: null },
        { id: '2', title: 'Positive', author: 'B', authorId: '', workId: '', value: 3, ratings: 200000, reviews: 0, avgRating: 4.0 },
      ],
      kurtosis,
      false,
    );
    expect(asc.indexOf('Negative')).toBeLessThan(asc.indexOf('Positive'));
    expect(asc).toContain('-2.0000');
    expect(asc).toContain('<th class="num">Avg rating</th>');
    expect(asc).toContain('—');
    expect(asc).toContain('4.00');

    const ratio = DERIVED_REPORTS.find((report) => report.id === 'highest-review-ratio-min-1k')!;
    const ratioHtml = renderDerivedTable(
      [{ id: '3', title: 'Ratio', author: 'C', authorId: '', workId: '', value: 1.6667, ratings: 150000, reviews: 250000, avgRating: 4.2 }],
      ratio,
      false,
    );
    expect(ratioHtml).toContain(
      '<table id="derived-table" data-default-sort="ratio" data-default-direction="desc">',
    );
    expect(ratioHtml).toContain(
      '<th class="num rank-metric"><button type="button" class="sort-btn" data-sort="ratio">Reviews / Ratings <span class="sort-arrow" aria-hidden="true"></span></button></th>',
    );
    expect(ratioHtml).toContain('data-sort="reviews">Reviews');
    expect(ratioHtml).toContain('data-sort="ratings"># ratings');
    expect(ratioHtml).toContain(
      'data-book-id="3" data-ratio="1.6667" data-reviews="250000" data-ratings="150000"',
    );
    expect(ratioHtml).toContain('1.667');
    expect(ratioHtml).toContain('250,000');
    expect(ratioHtml).toContain('150,000');

    expect(renderDerivedTable([], skewness, false)).toContain('No books matched');
  });

  it('sorts review-ratio columns via DERIVED_SORT_SCRIPT', () => {
    const ratio = DERIVED_REPORTS.find((report) => report.id === 'highest-review-ratio-min-1k')!;
    const html = renderDerivedTable(
      [
        { id: '1', title: 'A', author: 'A', authorId: '', workId: '', value: 0.5, ratings: 200, reviews: 100, avgRating: null },
        { id: '2', title: 'B', author: 'B', authorId: '', workId: '', value: 2, ratings: 75, reviews: 150, avgRating: null },
        { id: '3', title: 'C', author: 'C', authorId: '', workId: '', value: 1, ratings: 300, reviews: 300, avgRating: null },
      ],
      ratio,
      false,
    );

    expect(DERIVED_SORT_SCRIPT).toContain("querySelector('#derived-table')");
    expect(DERIVED_SORT_SCRIPT).toContain(JSON.stringify(DERIVED_SORT_ATTRIBUTES));
    expect(DERIVED_SORT_SCRIPT).toContain('data-default-direction');

    interface FakeEl {
      attrs: Record<string, string>;
      getAttribute: (name: string) => string | null;
      addEventListener: (type: string, fn: () => void) => void;
      click: () => void;
      querySelector: (selector: string) => FakeEl | null;
      querySelectorAll: (selector: string) => FakeEl[];
      appendChild: (child: FakeEl) => void;
      rows: FakeEl[];
      textContent: string;
    }
    const blank = (): FakeEl => ({
      attrs: {},
      getAttribute: () => null,
      addEventListener: () => {},
      click: () => {},
      querySelector: () => null,
      querySelectorAll: () => [],
      appendChild: () => {},
      rows: [],
      textContent: '',
    });
    const make = (attrs: Record<string, string> = {}, options: { buttons?: FakeEl[]; tbody?: FakeEl } = {}): FakeEl => {
      const handlers: Array<() => void> = [];
      const arrow = blank();
      return {
        attrs,
        getAttribute: (name) => (name in attrs ? attrs[name] : null),
        addEventListener: (_type, fn) => handlers.push(fn),
        click: () => handlers.forEach((fn) => fn()),
        querySelector: (selector) =>
          selector === 'tbody' ? (options.tbody ?? null) : selector === '.sort-arrow' ? arrow : null,
        querySelectorAll: (selector) => (selector === '[data-sort]' ? (options.buttons ?? []) : []),
        appendChild: (child) => {
          const index = tbody.rows.indexOf(child);
          if (index !== -1) tbody.rows.splice(index, 1);
          tbody.rows.push(child);
        },
        rows: [],
        textContent: '',
      };
    };
    const buttons = [...html.matchAll(/data-sort="([^"]+)"/g)].map((match) => make({ 'data-sort': match[1] }));
    const bodyRows = [...html.matchAll(/<tr data-book-id="([^"]+)"([^>]*)>/g)].map((match) => {
      const attrs: Record<string, string> = { 'data-book-id': match[1] };
      for (const attr of match[2].matchAll(/data-([a-z-]+)="([^"]*)"/g)) {
        attrs[`data-${attr[1]}`] = attr[2];
      }
      return make(attrs);
    });
    expect(bodyRows).toHaveLength(3);
    const tbody = make();
    tbody.rows = bodyRows;
    const table = make(
      { 'data-default-sort': 'ratio', 'data-default-direction': 'desc' },
      { buttons, tbody },
    );
    const originalDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = {
      querySelector: (selector: string) => (selector === '#derived-table' ? table : null),
    };
    try {
      new Function(DERIVED_SORT_SCRIPT)();
      const order = () => tbody.rows.map((row) => row.attrs['data-book-id']);
      expect(order()).toEqual(['2', '3', '1']);

      const click = (field: string) => buttons.find((button) => button.attrs['data-sort'] === field)!.click();
      click('ratio');
      expect(order()).toEqual(['1', '3', '2']);
      click('ratio');
      expect(order()).toEqual(['2', '3', '1']);

      click('reviews');
      expect(order()).toEqual(['3', '2', '1']);
      click('reviews');
      expect(order()).toEqual(['1', '2', '3']);

      click('ratings');
      expect(order()).toEqual(['3', '1', '2']);
      click('ratings');
      expect(order()).toEqual(['2', '1', '3']);
    } finally {
      (globalThis as { document?: unknown }).document = originalDocument;
    }
  });

  it('scans derived stats per scope, filtering by ratings and dropping nulls', () => {
    const db = getDb();
    const insertBook = db.prepare(
      'INSERT INTO books (id, title, author, ratings, work_id, is_work_rep, last_updated) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    insertBook.run('40', 'High Skew', 'Author 40', 200000, 'W40', 1, '2026-11-11T00:00:00.000Z');
    insertBook.run('41', 'High Ratio', 'Author 41', 150000, 'W40', 0, '2026-11-11T00:00:00.000Z');
    insertBook.run('42', 'Loose', 'Author 42', 120000, null, 0, '2026-11-11T00:00:00.000Z');
    insertBook.run('43', 'Too Few', 'Author 43', 500, 'W43', 1, '2026-11-11T00:00:00.000Z');
    insertBook.run('44', 'No Stats', 'Author 44', 200000, 'W44', 1, '2026-11-11T00:00:00.000Z');

    const insertPage = db.prepare(
      'INSERT INTO book_page (book_id, reviews_count, ratings_skewness, ratings_variance, ratings_kurtosis, scraped_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertPage.run('40', '100000', 5, 9, -2, '2026-11-11T00:00:00.000Z');
    insertPage.run('41', '300000', 1, 4, 2, '2026-11-11T00:00:00.000Z');
    insertPage.run('42', '1000', 9, 1, 1, '2026-11-11T00:00:00.000Z');
    insertPage.run('43', '10', 99, 99, 99, '2026-11-11T00:00:00.000Z');
    insertPage.run('44', '50000', null, null, null, '2026-11-11T00:00:00.000Z');

    try {
      const acc = createAccumulators();
      scanBookPages(acc, 10);
      const heapIds = (scope: BookScopeId, report: DerivedReportId): string[] =>
        acc[scope].derived[report].heap.map((book) => book.id).sort();

      expect(heapIds('book-id', 'highest-skewness-min-100k')).toEqual(['40', '41', '42']);
      expect(heapIds('book-id', 'lowest-skewness-min-100k')).toEqual(['40', '41', '42']);
      expect(heapIds('works', 'lowest-skewness-min-100k')).toEqual(['40']);
      expect(heapIds('book-id', 'highest-variance-min-100k')).toEqual(['40', '41', '42']);
      expect(heapIds('work-id', 'highest-variance-min-100k')).toEqual(['40', '41']);
      expect(heapIds('works', 'highest-variance-min-100k')).toEqual(['40']);
      expect(heapIds('book-id', 'lowest-variance-min-100k')).toEqual(['40', '41', '42']);
      expect(heapIds('work-id', 'lowest-variance-min-100k')).toEqual(['40', '41']);
      expect(heapIds('book-id', 'highest-kurtosis-min-100k')).toEqual(['40', '41', '42']);
      expect(heapIds('works', 'highest-kurtosis-min-100k')).toEqual(['40']);
      expect(heapIds('book-id', 'lowest-kurtosis-min-100k')).toEqual(['40', '41', '42']);
      expect(heapIds('works', 'lowest-kurtosis-min-100k')).toEqual(['40']);

      const lowSkewReport = DERIVED_REPORTS.find((report) => report.id === 'lowest-skewness-min-100k')!;
      const lowSkewHtml = renderDerivedTable(
        acc['book-id'].derived[lowSkewReport.id].heap,
        lowSkewReport,
        false,
      );
      expect(lowSkewHtml.indexOf('High Ratio')).toBeLessThan(lowSkewHtml.indexOf('High Skew'));
      expect(lowSkewHtml.indexOf('High Skew')).toBeLessThan(lowSkewHtml.indexOf('Loose'));
      // Review ratio at min 10k excludes the 500-rating book, admits the null-stat book.
      expect(heapIds('book-id', 'highest-review-ratio-min-10k')).toEqual(['40', '41', '42', '44']);
      expect(heapIds('work-id', 'highest-review-ratio-min-10k')).toEqual(['40', '41', '44']);
      expect(heapIds('works', 'highest-review-ratio-min-10k')).toEqual(['40', '44']);
      expect(acc['book-id'].derived['highest-review-ratio-min-10k'].count).toBe(4);
      // Review ratio needs only >= 1k ratings, so the null-stat book qualifies.
      expect(heapIds('book-id', 'highest-review-ratio-min-1k')).toEqual(['40', '41', '42', '44']);
      expect(heapIds('work-id', 'highest-review-ratio-min-1k')).toEqual(['40', '41', '44']);
      expect(heapIds('works', 'highest-review-ratio-min-1k')).toEqual(['40', '44']);
      expect(acc['book-id'].derived['highest-review-ratio-min-1k'].count).toBe(4);
      // The min-100 variant also admits the 500-rating book in every scope.
      expect(heapIds('book-id', 'highest-review-ratio-min-100')).toEqual(['40', '41', '42', '43', '44']);
      expect(heapIds('work-id', 'highest-review-ratio-min-100')).toEqual(['40', '41', '43', '44']);
      expect(heapIds('works', 'highest-review-ratio-min-100')).toEqual(['40', '43', '44']);
      expect(acc['book-id'].derived['highest-review-ratio-min-100'].count).toBe(5);

      const byId = new Map(acc['book-id'].derived['highest-review-ratio-min-1k'].heap.map((book) => [book.id, book]));
      expect(byId.get('41')?.value).toBeCloseTo(2);
      expect(byId.get('40')?.value).toBeCloseTo(0.5);
      expect(byId.get('40')?.reviews).toBe(100000);
      expect(byId.get('40')?.ratings).toBe(200000);
    } finally {
      db.prepare('DELETE FROM book_page WHERE book_id IN (?, ?, ?, ?, ?)').run('40', '41', '42', '43', '44');
      db.prepare('DELETE FROM books WHERE id IN (?, ?, ?, ?, ?)').run('40', '41', '42', '43', '44');
    }
  });

  it('applies the 10k and 100k thresholds to the new derived reports', () => {
    const db = getDb();
    const insertBook = db.prepare(
      'INSERT INTO books (id, title, author, ratings, work_id, is_work_rep, last_updated) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    const insertPage = db.prepare(
      'INSERT INTO book_page (book_id, reviews_count, ratings_skewness, ratings_variance, ratings_kurtosis, scraped_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const stamp = '2026-11-19T00:00:00.000Z';
    const rows: [string, number, number, number, number][] = [
      ['89001', 150000, 1, 9, -3],
      ['89002', 50000, -2, 2, 4],
    ];
    const ids = rows.map((row) => row[0]);
    try {
      for (const [id, ratings, skew, variance, kurtosis] of rows) {
        insertBook.run(id, `Book ${id}`, `Author ${id}`, ratings, null, 0, stamp);
        insertPage.run(id, '0', skew, variance, kurtosis, stamp);
      }
      const acc = createAccumulators();
      scanBookPages(acc, 10);
      const heapIds = (report: DerivedReportId): string[] => acc['book-id'].derived[report].heap.map((book) => book.id).sort();

      for (const report of ['lowest-skewness', 'lowest-variance', 'highest-kurtosis']) {
        expect(heapIds(`${report}-min-100k` as DerivedReportId)).toEqual(['89001']);
        expect(heapIds(`${report}-min-10k` as DerivedReportId)).toEqual(['89001', '89002']);
      }

      const lowVariance = DERIVED_REPORTS.find((report) => report.id === 'lowest-variance-min-10k')!;
      const lowVarianceHtml = renderDerivedTable(acc['book-id'].derived[lowVariance.id].heap, lowVariance, false);
      expect(lowVarianceHtml.indexOf('Book 89002')).toBeLessThan(lowVarianceHtml.indexOf('Book 89001'));

      const highKurtosis = DERIVED_REPORTS.find((report) => report.id === 'highest-kurtosis-min-10k')!;
      const highKurtosisHtml = renderDerivedTable(acc['book-id'].derived[highKurtosis.id].heap, highKurtosis, false);
      expect(highKurtosisHtml.indexOf('Book 89002')).toBeLessThan(highKurtosisHtml.indexOf('Book 89001'));
    } finally {
      const holes = ids.map(() => '?').join(', ');
      db.prepare(`DELETE FROM book_page WHERE book_id IN (${holes})`).run(...ids);
      db.prepare(`DELETE FROM books WHERE id IN (${holes})`).run(...ids);
    }
  });

  it('dedupes English works by normalized title and author, keeping the best edition', () => {
    const deduped = dedupeEnglishWorks([
      pageRow({
        id: '1',
        title: 'Harry Potter and the Prisoner of Azkaban (Harry Potter, #3)',
        author_id: 'A',
        ratings: 100,
        work_id: 'W1',
      }),
      pageRow({
        id: '2',
        title: 'Harry Potter and the Prisoner of Azkaban',
        author_id: 'A',
        ratings: 200,
        work_id: 'W2',
      }),
      pageRow({ id: '3', title: 'Different', author_id: 'A', ratings: 300, work_id: 'W3' }),
      pageRow({ id: '4', title: '', author_id: 'A', ratings: 50, work_id: 'W4' }),
      pageRow({ id: '5', title: '', author_id: 'A', ratings: 40, work_id: 'W5' }),
    ]);
    expect(deduped.map((row) => row.id).sort()).toEqual(['2', '3', '4', '5']);
    expect(deduped.find((row) => row.id === '2')?.ratings).toBe(200);
  });

  it('renders the all-language/English works toggle on both works scopes', () => {
    const works = BOOK_SCOPES.find((scope) => scope.id === 'works')!;
    const english = BOOK_SCOPES.find((scope) => scope.id === 'works-en')!;
    const bookId = BOOK_SCOPES.find((scope) => scope.id === 'book-id')!;
    expect(renderScopeToggle(works, 'ratings')).toContain('href="../works-en/ratings.html"');
    expect(renderScopeToggle(works, 'ratings')).toContain('<strong>All languages</strong>');
    expect(renderScopeToggle(english, 'highest-avg-rating-min-100k')).toContain(
      'href="../works/highest-avg-rating-min-100k.html"',
    );
    expect(renderScopeToggle(english, 'highest-avg-rating-min-100k')).toContain('<strong>English only</strong>');
    expect(renderScopeToggle(bookId, 'ratings')).toBe('');
  });

  it('scans avg-rating reports with min-rating filters in both directions', () => {
    const db = getDb();
    const insertBook = db.prepare(
      'INSERT INTO books (id, title, author, ratings, avg_rating, work_id, is_work_rep, last_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertBook.run('50', 'High Avg', 'Author 50', 200000, 4.9, 'W50', 1, '2026-11-11T00:00:00.000Z');
    insertBook.run('51', 'Low Avg', 'Author 51', 50000, 2.1, 'W51', 1, '2026-11-11T00:00:00.000Z');
    insertBook.run('52', 'Too Few', 'Author 52', 5000, 1.0, 'W52', 1, '2026-11-11T00:00:00.000Z');

    const insertPage = db.prepare(
      'INSERT INTO book_page (book_id, ratings_skewness, scraped_at) VALUES (?, ?, ?)',
    );
    insertPage.run('50', null, '2026-11-11T00:00:00.000Z');
    insertPage.run('51', null, '2026-11-11T00:00:00.000Z');
    insertPage.run('52', null, '2026-11-11T00:00:00.000Z');

    try {
      const acc = createAccumulators();
      scanBookPages(acc, 10);
      const ids = (report: DerivedReportId): string[] =>
        acc['book-id'].derived[report].heap.map((book) => book.id).sort();

      expect(ids('highest-avg-rating-min-100k')).toEqual(['50']);
      expect(ids('highest-avg-rating-min-10k')).toEqual(['50', '51']);
      expect(ids('lowest-avg-rating-min-10k')).toEqual(['50', '51']);
      expect(acc['book-id'].derived['highest-avg-rating-min-10k'].count).toBe(2);
      // min 100 admits the 5k-rating book that the 10k threshold excludes.
      expect(ids('highest-avg-rating-min-100')).toEqual(['50', '51', '52']);
      expect(ids('lowest-avg-rating-min-100')).toEqual(['50', '51', '52']);
      expect(acc['book-id'].derived['highest-avg-rating-min-100'].count).toBe(3);
      expect(acc['book-id'].derived['lowest-avg-rating-min-100'].count).toBe(3);

      const highest = renderDerivedTable(
        acc['book-id'].derived['highest-avg-rating-min-10k'].heap,
        DERIVED_REPORTS.find((report) => report.id === 'highest-avg-rating-min-10k')!,
        false,
      );
      expect(highest.indexOf('High Avg')).toBeLessThan(highest.indexOf('Low Avg'));
      expect(highest).toContain('4.90');

      const lowest = renderDerivedTable(
        acc['book-id'].derived['lowest-avg-rating-min-10k'].heap,
        DERIVED_REPORTS.find((report) => report.id === 'lowest-avg-rating-min-10k')!,
        false,
      );
      expect(lowest.indexOf('Low Avg')).toBeLessThan(lowest.indexOf('High Avg'));
      expect(lowest).toContain('2.10');
    } finally {
      db.prepare('DELETE FROM book_page WHERE book_id IN (?, ?, ?)').run('50', '51', '52');
      db.prepare('DELETE FROM books WHERE id IN (?, ?, ?)').run('50', '51', '52');
    }
  });

  it('builds avg-rating histograms per threshold, step, and scope from details pages', () => {
    const db = getDb();
    const insertBook = db.prepare(
      'INSERT INTO books (id, title, author, ratings, avg_rating, work_id, is_work_rep, last_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const books: [string, number, number | null, string][] = [
      ['60', 200000, 4.9, 'W60'],
      ['61', 120000, 4.6, 'W61'],
      ['62', 50000, 3.2, 'W62'],
      ['63', 2000, 2.1, 'W63'],
      ['64', 500, 1.5, 'W64'],
      ['65', 200000, 5.0, 'W65'], // no details row: excluded by --hasDetails
      ['66', 200000, null, 'W66'], // details row but no avg rating: excluded
    ];
    for (const [id, ratings, avgRating, workId] of books) {
      insertBook.run(id, `Book ${id}`, `Author ${id}`, ratings, avgRating, workId, 1, '2026-11-11T00:00:00.000Z');
    }
    const insertPage = db.prepare('INSERT INTO book_page (book_id, language, scraped_at) VALUES (?, ?, ?)');
    for (const id of ['60', '61', '62', '63', '64', '66']) {
      insertPage.run(id, 'English', '2026-11-11T00:00:00.000Z');
    }

    try {
      const acc = createAccumulators();
      scanBookPages(acc, 10);
      const english = createAccumulators();
      scanEnglishWorks(english, 10);
      const histogram = (scope: BookScopeId, id: string) => acc[scope].avgRatingHistograms[id];
      const reportId = 'avg-ratings-histogram-min-100k';

      expect(histogram('book-id', reportId).count).toBe(2);
      expect(histogram('book-id', 'avg-ratings-histogram-min-10k').count).toBe(3);
      expect(histogram('book-id', 'avg-ratings-histogram-min-1k').count).toBe(4);
      expect(histogram('book-id', 'avg-ratings-histogram-min-100').count).toBe(5);
      expect(histogram('works', reportId).count).toBe(2);
      expect(english['works-en'].avgRatingHistograms[reportId].count).toBe(2);
      expect(english['works-en'].avgRatingHistograms['avg-ratings-histogram-min-100'].count).toBe(5);

      const buckets = histogram('book-id', reportId).buckets;
      expect(buckets[0.5][9]).toBe(2); // 4.50 to 4.99 holds both 4.6 and 4.9
      expect(buckets[0.2][24]).toBe(1); // 4.80 to 4.99
      expect(buckets[0.2][23]).toBe(1); // 4.60 to 4.79
      expect(buckets[0.1][49]).toBe(1); // 4.90
      expect(buckets[0.1][46]).toBe(1); // 4.60

      const html = renderAvgRatingHistogramPage(BOOK_SCOPES[0], AVG_RATING_HISTOGRAM_REPORTS[0], acc['book-id']);
      for (const step of AVG_RATING_HISTOGRAM_STEPS) {
        expect(html).toContain(`${step.toFixed(1)} star buckets`);
      }
      expect(html).toContain('4.50 to 4.99');
      expect(html).toContain('4.80 to 4.99');
      expect(html).toContain('4.90');
      expect(html).toContain('avgHistogram.sh --hasDetails');
    } finally {
      db.prepare('DELETE FROM book_page WHERE book_id IN (?, ?, ?, ?, ?, ?, ?)').run(
        '60', '61', '62', '63', '64', '65', '66',
      );
      db.prepare('DELETE FROM books WHERE id IN (?, ?, ?, ?, ?, ?, ?)').run('60', '61', '62', '63', '64', '65', '66');
    }
  });

  it('renders publisher tables with the sort metric first', () => {
    const publishers = [
      { publisher: 'Penguin', books: 2, totalRatings: 150000, avgRating: 4.1 },
      { publisher: 'Acme', books: 1, totalRatings: 9000, avgRating: 3.9 },
    ];
    const books = renderPublisherTable(publishers, 'books');
    expect(books).toContain('<th class="num">Books</th><th class="num">Total ratings</th>');
    expect(books.indexOf('Penguin')).toBeLessThan(books.indexOf('Acme'));
    expect(books).toContain('150,000');

    const ratings = renderPublisherTable(publishers, 'totalRatings');
    expect(ratings).toContain('<th class="num">Total ratings</th><th class="num">Books</th>');
    expect(renderPublisherTable([], 'books')).toContain('No publishers matched');
  });

  it('renders field coverage grouped by table', () => {
    const html = renderFieldCoveragePage([
      { table: 'books', field: 'author_id', populated: 3, total: 4, distinct: 2 },
      { table: 'books', field: 'pages', populated: 4, total: 4 },
      { table: 'authors', field: 'slug', populated: 1, total: 2, distinct: 1 },
    ]);
    expect(html).toContain('<h2>books</h2>');
    expect(html).toContain('<h2>authors</h2>');
    expect(html).toContain('<td>author_id</td><td class="num">3</td><td class="num">4</td><td class="num">75.0%</td>');
    expect(html).toContain('<td>pages</td><td class="num">4</td><td class="num">4</td><td class="num">100.0%</td>');
    expect(html).toContain('—');
    expect(renderFieldCoveragePage([])).toContain('No field coverage data');
  });

  it('covers every reported schema table in the per-field page', () => {
    const db = getDb();
    const schemaTables = new Set(
      (db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'`).all() as { name: string }[]).map(r => r.name),
    );
    // list_tag_walks is pending drop; list_walk is created lazily by the walker.
    const expected = REPORTED_TABLES.filter(
      (table) => schemaTables.has(table) && table !== 'list_tag_walks',
    );
    const actual = [...new Set(loadFieldCoverageRows().map((row) => row.table))];
    expect(actual.sort()).toEqual([...expected].sort());
  });

  it('renders the overall ratings histogram with compact grouped headers', () => {
    const buckets = [
      { label: 'A', min: 2, max: Infinity },
      { label: 'B', min: 1, max: 1 },
      { label: 'C', min: 0, max: 0 },
    ];
    const html = renderOverallRatingsHistogram({
      all: [2, 3, 5],
      work: [0, 0, 0],
      workWithField: [0, 0, 0],
      works: [0, 0, 0],
      field: [0, 0, 0],
      worksWithField: [0, 0, 0],
      totalAll: 10,
      totalWork: 0,
      totalWorkWithField: 0,
      totalWorks: 0,
      totalField: 0,
      totalWorksWithField: 0,
    }, buckets);
    expect(html).toContain('<th rowspan="2">Rating bracket</th>');
    expect(html).toContain('<th colspan="2" class="num" title="every cached book">ALL</th>');
    expect(html).toContain(
      '<th colspan="2" class="num group-start" title="cached books with a non-empty work id">WORK-ID</th>',
    );
    expect(html).toContain(
      '<th colspan="2" class="num group-start" title="a distinct work whose representative edition also has a book_page field-coverage row">WORK+FIELD</th>',
    );
    expect(html).toContain('<th class="num group-start">#</th>');
    expect(html).toContain('↑ = rollup (this bracket and above)');
    expect(html).toContain(
      '<tr><td>A</td><td class="num">2</td><td class="num">2</td><td class="num group-start zero">0</td>',
    );
    expect(html).toContain('<tr><td>B</td><td class="num">3</td><td class="num">5</td>');
    expect(html).toContain('<tr><td>C</td><td class="num">5</td><td class="num">10</td>');
    expect(html).toContain(
      '<tr class="total"><td>Total</td><td class="num">10</td><td class="num">10</td><td class="num group-start">0</td><td class="num">0</td><td class="num group-start">0</td><td class="num">0</td><td class="num group-start">0</td><td class="num">0</td><td class="num group-start">0</td><td class="num">0</td></tr>',
    );
  });

  it('builds the publication-year summary with all four scope tallies', () => {
    const tally = (bookId: number, hasWorkId = 0, works = 0) => ({ bookId, hasWorkId, works });
    const bookTallies: [string, ReturnType<typeof tally>][] = [
      ['2024', tally(2, 1, 1)],
      ['January 1, 2008', tally(1, 1, 1)],
      ['2008', tally(1, 1, 1)],
      ['2024.05.01', tally(1)],
      ['circa 1999?', tally(1, 0, 1)],
      ['Unknown', tally(2)],
      ['', tally(1)],
      ['someday', tally(1, 1, 1)],
      ['zzz', tally(1)],
    ];
    const summary = buildPublicationYearSummary(
      bookTallies,
      new Map([
        ['2024', 2],
        ['2008', 1],
        ['Unknown', 1],
        ['someday', 1],
      ]),
    );

    expect(summary.years).toEqual([
      { year: 1999, bookId: 1, hasWorkId: 0, works: 1, worksEn: 0 },
      { year: 2008, bookId: 2, hasWorkId: 2, works: 2, worksEn: 1 },
      { year: 2024, bookId: 3, hasWorkId: 1, works: 1, worksEn: 2 },
    ]);
    expect(summary.unknown).toEqual({ bookId: 3, hasWorkId: 0, works: 0, worksEn: 1 });
    expect(summary.other).toEqual([
      { label: 'someday', bookId: 1, hasWorkId: 1, works: 1, worksEn: 1 },
      { label: 'zzz', bookId: 1, hasWorkId: 0, works: 0, worksEn: 0 },
    ]);
    expect(summary.total).toEqual({ bookId: 11, hasWorkId: 4, works: 5, worksEn: 5 });
  });

  it('renders publication years with scope columns, unparseable labels, and a total', () => {
    const tally = (bookId: number, hasWorkId = 0, works = 0) => ({ bookId, hasWorkId, works });
    const summary = buildPublicationYearSummary(
      [
        ['2008', tally(2, 1, 1)],
        ['2024', tally(1, 1, 1)],
        ['Unknown', tally(1)],
        ['someday', tally(1, 1, 1)],
      ] as [string, ReturnType<typeof tally>][],
      new Map([
        ['2008', 2],
        ['someday', 1],
      ]),
    );
    const html = renderPublicationYearsPage(summary);
    expect(html).toContain(
      '<thead><tr><th class="num">Year</th><th class="num">book_id</th><th class="num group-start">has a work id</th><th class="num">works</th><th class="num group-start">works (English)</th></tr></thead>',
    );
    expect(html).toContain(
      '<tr><td class="num">2008</td><td class="num">2</td><td class="num group-start">1</td><td class="num">1</td><td class="num group-start">2</td></tr>',
    );
    expect(html).toContain(
      '<tr><td class="num">2024</td><td class="num">1</td><td class="num group-start">1</td><td class="num">1</td><td class="num group-start">0</td></tr>',
    );
    expect(html).toContain(
      '<tr class="muted"><td>Unknown</td><td class="num">1</td><td class="num group-start">0</td><td class="num">0</td><td class="num group-start">0</td></tr>',
    );
    expect(html).toContain(
      '<tr class="muted"><td>someday</td><td class="num">1</td><td class="num group-start">1</td><td class="num">1</td><td class="num group-start">1</td></tr>',
    );
    expect(html).toContain(
      '<tr class="total"><td>Total in cache</td><td class="num">5</td><td class="num group-start">3</td><td class="num">3</td><td class="num group-start">3</td></tr>',
    );
  });

  it('uses tuned, largest-first list histogram buckets', () => {
    const books = buildListHistogramBuckets(LIST_BOOK_HISTOGRAM_BOUNDS);
    const last = <T>(values: T[]): T => values[values.length - 1];
    expect(books[0]).toMatchObject({ label: '>50k', min: 50000, max: null });
    expect(last(books)).toMatchObject({ label: '<10', min: 0, max: 10 });
    for (const label of ['10-25', '25-50', '50-100', '900-1k', '1k-2k', '10k-20k']) {
      expect(books.map((b) => b.label)).toContain(label);
    }

    const voters = buildListHistogramBuckets(LIST_VOTER_HISTOGRAM_BOUNDS);
    expect(voters[0].label).toBe('>100k');
    expect(last(voters).label).toBe('<10');
    const likes = buildListHistogramBuckets(LIST_LIKE_HISTOGRAM_BOUNDS);
    expect(likes[0].label).toBe('>20k');
    expect(last(likes).label).toBe('0');
    expect(likes.map((b) => b.label)).toContain('1-9');
    const creators = buildListHistogramBuckets(LIST_CREATOR_HISTOGRAM_BOUNDS);
    expect(creators[0].label).toBe('>1k');
    expect(last(creators).label).toBe('1');
    expect(creators[creators.length - 2].label).toBe('2-9');
  });

  it('counts list metric values into the right buckets and excludes unknowns', () => {
    const summary = buildListHistogram(
      [0, 99, 100, 999, 1000, 50000, -1, 60000], [100, 1000, 50000, Infinity], 2,
    );
    expect(summary.buckets.map((b) => [b.label, b.count])).toEqual([
      ['>50k', 2], ['1k-50k', 1], ['100-1k', 2], ['<100', 2],
    ]);
    expect(summary.total).toBe(7);
    expect(summary.missing).toBe(3); // negative value + 2 rows without a value
    expect(summary.minObserved).toBe(0);
    expect(summary.maxObserved).toBe(60000);
  });

  it('handles a full-size list_meta without spreading values into Math.min', () => {
    const values = Array.from({ length: 150_000 }, (_, i) => i % 1000);
    const summary = buildListHistogram(values, [100, 1000, Infinity]);
    expect(summary.total).toBe(150_000);
    expect(summary.minObserved).toBe(0);
    expect(summary.maxObserved).toBe(999);
    expect(summary.buckets.reduce((n, b) => n + b.count, 0)).toBe(150_000);
  });

  it('builds all list histograms from raw list_meta-shaped rows', () => {
    const data = buildListHistograms([
      { numBooks: 1500, numVoters: 250000, numLikes: 75000, createdAt: '2015-06-01', creatorId: '1' },
      { numBooks: null, numVoters: 10, numLikes: 0, createdAt: null, creatorId: '1' },
      { numBooks: 50, numVoters: null, numLikes: 25, createdAt: '2020-01-01', creatorId: null },
    ]);

    expect(data.totalLists).toBe(3);
    expect(data.books.total).toBe(2);
    expect(data.books.missing).toBe(1);
    expect(data.books.buckets.find((b) => b.label === '1k-2k')?.count).toBe(1);
    expect(data.voters.buckets.find((b) => b.label === '>100k')?.count).toBe(1);
    expect(data.likes.buckets.find((b) => b.label === '0')?.count).toBe(1);
    expect(data.likes.buckets.find((b) => b.label === '25-50')?.count).toBe(1);
    expect(data.likes.buckets.find((b) => b.label === '>20k')?.count).toBe(1);
    expect(data.creators.total).toBe(1); // one distinct creator
    expect(data.creators.missing).toBe(1); // one creator-less list
    expect(data.creators.buckets.find((b) => b.label === '2-9')?.count).toBe(1);
    expect(data.years).toEqual([{ year: 2015, count: 1 }, { year: 2020, count: 1 }]);
    expect(data.unknownYears).toBe(1);
  });

  it('renders all four list histograms plus the created-year table on one page', () => {
    const data = buildListHistograms([
      { numBooks: 120, numVoters: 500, numLikes: 60, createdAt: '2012-03-04', creatorId: '7' },
      { numBooks: null, numVoters: null, numLikes: null, createdAt: null, creatorId: null },
    ]);
    const html = renderListHistogramsPage(data);
    for (const heading of ['Books', 'Voters', 'Likes', 'Creators', 'Created year']) {
      expect(html).toContain(`<h2>${heading}</h2>`);
    }
    for (const id of [
      'list-books-histogram', 'list-voters-histogram', 'list-likes-histogram',
      'list-creators-histogram', 'list-created-year-histogram',
    ]) {
      expect(html).toContain(`<table id="${id}">`);
    }
    expect(html).toContain('<th>Books per list</th><th class="num">Lists</th>');
    expect(html).toContain('<th>Lists per creator</th><th class="num">Lists</th>');
    expect(html).toContain('<td>100-200</td><td class="num">1</td><td class="num">100.0%</td>');
    expect(html).toContain('<td class="num">2012</td><td class="num">1</td>');
    expect(html).toContain('<td>Unknown year</td><td class="num">1</td>');
    expect(html).toContain('Total with books data</td><td class="num">1</td>');
    expect(html).toContain('Observed range: 120 to 120. 1 row(s) excluded (no books value).');
  });

  it('builds created years with unknown dates separated', () => {
    expect(buildListYearHistogram([
      { numBooks: null, numVoters: null, numLikes: null, createdAt: '1999-12-31', creatorId: null },
      { numBooks: null, numVoters: null, numLikes: null, createdAt: '2024-01-01T00:00:00.000Z', creatorId: null },
      { numBooks: null, numVoters: null, numLikes: null, createdAt: null, creatorId: null },
      { numBooks: null, numVoters: null, numLikes: null, createdAt: 'May 1st, 2013', creatorId: null },
    ])).toEqual({
      years: [{ year: 1999, count: 1 }, { year: 2024, count: 1 }],
      unknownYears: 2,
    });
  });

  it('builds books-added buckets from books.first_seen like books-added-histogram', () => {
    const db = getDb();
    const ins = db.prepare(
      'INSERT INTO books (id, title, author, ratings, first_seen, last_updated) VALUES (?, ?, ?, ?, ?, ?)',
    );
    ins.run('ba0', 'Old', 'X', 10, '2026-09-01T00:00:00.000Z', '2026-09-01T00:00:00.000Z');
    ins.run('ba1', 'A', 'X', 100, '2026-09-05T01:00:00.000Z', '2026-09-05T01:00:00.000Z');
    ins.run('ba2', 'B', 'X', 300, '2026-09-05T23:00:00.000Z', '2026-09-05T23:00:00.000Z');
    ins.run('ba3', 'C', 'X', 50, '2026-09-06T12:00:00.000Z', '2026-09-06T12:00:00.000Z');
    ins.run('ba4', 'D', 'X', 900, '2026-09-07T12:00:00.000Z', '2026-09-07T12:00:00.000Z');

    try {
      const summary = loadBooksAddedBuckets({ days: 3, todayIso: '2026-09-07' });
      expect(summary.unit).toBe('day');
      expect(summary.buckets.map((b) => b.label)).toEqual(['2026-09-05', '2026-09-06', '2026-09-07']);
      expect(summary.buckets[0]).toMatchObject({ added: 2, avgRatings: 200, maxRatings: 300 });
      expect(summary.buckets[1]).toMatchObject({ added: 1, avgRatings: 50, maxRatings: 50 });
      expect(summary.buckets[2]).toMatchObject({ added: 1, avgRatings: 900, maxRatings: 900 });
      expect(summary.addedInWindow).toBe(4);
      expect(summary.totalBooks).toBe((db.prepare('SELECT COUNT(*) AS c FROM books').get() as any).c);
      expect(summary.buckets[summary.buckets.length - 1].total - summary.beforeWindow).toBe(4);
      expect(summary.missingFirstSeen).toBe(
        (db.prepare("SELECT COUNT(*) AS c FROM books WHERE first_seen IS NULL OR first_seen = ''").get() as any).c,
      );
      expect(BOOKS_ADDED_DAYS).toBe(1000);
    } finally {
      db.prepare("DELETE FROM books WHERE id IN ('ba0', 'ba1', 'ba2', 'ba3', 'ba4')").run();
    }
  });

  it('renders the books-added page with daily columns and footer notes', () => {
    const html = renderBooksAddedPage({
      unit: 'day',
      buckets: [
        { label: '2026-09-04', start: '2026-09-04', end: '2026-09-04', added: 0, total: 0, avgRatings: 0, maxRatings: 0 },
        { label: '2026-09-05', start: '2026-09-05', end: '2026-09-05', added: 2, total: 3, avgRatings: 200, maxRatings: 300 },
        { label: '2026-09-06', start: '2026-09-06', end: '2026-09-06', added: 0, total: 3, avgRatings: 0, maxRatings: 0 },
      ],
      totalBooks: 5,
      missingFirstSeen: 1,
      beforeWindow: 1,
      addedInWindow: 2,
      earliestFirstSeen: '2026-09-01T00:00:00.000Z',
    });
    expect(html).toContain('id="books-added"');
    expect(html).not.toContain('<td>2026-09-04</td>');
    expect(html).toContain(
      '<td>2026-09-05</td><td class="num">2</td><td class="num">3</td><td class="num">60.0%</td><td class="num">200</td><td class="num">300</td>',
    );
    expect(html).toContain(
      '<td>2026-09-06</td><td class="num">0</td><td class="num">3</td><td class="num">60.0%</td><td class="num">—</td><td class="num">—</td>',
    );
    expect(html).toContain('2 added in the window');
    expect(html).toContain('1 predate the window');
    expect(html).toContain('First-seen unknown for 1 books');
    expect(html).toContain('last_updated - 1 day');
  });

  it('builds book-details-added buckets with per-bucket median ratings', () => {
    const db = getDb();
    const insBook = db.prepare(
      'INSERT INTO books (id, title, author, ratings, first_seen, last_updated) VALUES (?, ?, ?, ?, ?, ?)',
    );
    const insPage = db.prepare(
      'INSERT INTO book_page (book_id, scraped_at, first_seen) VALUES (?, ?, ?)',
    );
    const books = [
      ['bp0', 10],
      ['bp1', 30],
      ['bp2', 20],
      ['bp3', 100],
      ['bp4', 300],
    ] as const;
    for (const [id, ratings] of books) {
      insBook.run(id, id, 'X', ratings, '2026-09-05T00:00:00.000Z', '2026-09-05T00:00:00.000Z');
    }
    insPage.run('bp0', '2026-09-05T01:00:00.000Z', '2026-09-05T01:00:00.000Z');
    insPage.run('bp1', '2026-09-05T02:00:00.000Z', '2026-09-05T02:00:00.000Z');
    insPage.run('bp2', '2026-09-05T03:00:00.000Z', '2026-09-05T03:00:00.000Z');
    insPage.run('bp3', '2026-09-06T01:00:00.000Z', '2026-09-06T01:00:00.000Z');
    insPage.run('bp4', '2026-09-06T02:00:00.000Z', '2026-09-06T02:00:00.000Z');

    try {
      const summary = loadBookPagesAddedBuckets({ days: 2, todayIso: '2026-09-06' });
      expect(summary.buckets.map((b) => b.label)).toEqual(['2026-09-05', '2026-09-06']);
      // Day 1: [10, 20, 30] -> median 20. Day 2: [100, 300] -> median 200.
      expect(summary.buckets[0]).toMatchObject({ added: 3, avgRatings: 20, medianRatings: 20, maxRatings: 30 });
      expect(summary.buckets[1]).toMatchObject({ added: 2, avgRatings: 200, medianRatings: 200, maxRatings: 300 });

      const html = renderBookDetailsAddedPage(summary);
      expect(html).toContain('<th class="num">Median rating</th>');
      expect(html).toContain(
        '<td>2026-09-05</td><td class="num">3</td><td class="num">3</td><td class="num">60.0%</td><td class="num">20</td><td class="num">20</td><td class="num">30</td>',
      );
      expect(html).toContain('Avg rating / median rating / max rating');
    } finally {
      db.prepare("DELETE FROM book_page WHERE book_id IN ('bp0', 'bp1', 'bp2', 'bp3', 'bp4')").run();
      db.prepare("DELETE FROM books WHERE id IN ('bp0', 'bp1', 'bp2', 'bp3', 'bp4')").run();
    }
  });

  it('builds authors-added buckets from authors.first_seen like authorHist --by day', () => {
    const db = getDb();
    const ins = db.prepare(
      'INSERT INTO authors (id, name, slug, last_seen, average_rating, num_ratings, first_seen) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    ins.run('aa0', 'Old', 'old', '2031-02-25T00:00:00.000Z', 4.0, 999, '2031-02-25T00:00:00.000Z');
    ins.run('aa1', 'A', 'a', '2031-03-01T01:00:00.000Z', 4.1, 100, '2031-03-01T01:00:00.000Z');
    ins.run('aa2', 'B', 'b', '2031-03-01T23:00:00.000Z', 4.2, 300, '2031-03-01T23:00:00.000Z');
    ins.run('aa3', 'C', 'c', '2031-03-02T12:00:00.000Z', 4.3, 50, '2031-03-02T12:00:00.000Z');
    ins.run('aa4', 'D', 'd', '2031-03-03T12:00:00.000Z', 4.4, 900, '2031-03-03T12:00:00.000Z');

    try {
      const summary = loadAuthorArrivalBuckets({ start: '2031-03-01', end: '2031-03-03' });
      expect(summary.buckets.map((b) => b.label)).toEqual(['2031-03-01', '2031-03-02', '2031-03-03']);
      expect(summary.buckets[0]).toMatchObject({ added: 2, total: 3, avgRatings: 200, maxRatings: 300 });
      expect(summary.buckets[1]).toMatchObject({ added: 1, total: 4, avgRatings: 50, maxRatings: 50 });
      expect(summary.buckets[2]).toMatchObject({ added: 1, total: 5, avgRatings: 900, maxRatings: 900 });
      expect(summary.addedInWindow).toBe(4);
      expect(summary.beforeWindow).toBe(1);
      expect(summary.totalAuthors).toBe((db.prepare('SELECT COUNT(*) AS c FROM authors').get() as any).c);
      expect(summary.missingFirstSeen).toBe(
        (db.prepare("SELECT COUNT(*) AS c FROM authors WHERE first_seen IS NULL OR first_seen = ''").get() as any).c,
      );
      expect(summary.earliestFirstSeen).toBe('2031-02-25T00:00:00.000Z');
    } finally {
      db.prepare("DELETE FROM authors WHERE id IN ('aa0', 'aa1', 'aa2', 'aa3', 'aa4')").run();
    }
  });

  it('renders the authors-added page with daily columns and footer notes', () => {
    const html = renderAuthorsAddedPage({
      buckets: [
        { label: '2031-03-01', added: 2, total: 3, avgRatings: 200, maxRatings: 300 },
        { label: '2031-03-02', added: 0, total: 3, avgRatings: 0, maxRatings: 0 },
      ],
      totalAuthors: 5,
      missingFirstSeen: 1,
      beforeWindow: 1,
      addedInWindow: 2,
      earliestFirstSeen: '2031-02-25T00:00:00.000Z',
    });
    expect(html).toContain('id="authors-added"');
    expect(html).toContain('<th class="num">Added</th>');
    expect(html).toContain(
      '<td>2031-03-01</td><td class="num">2</td><td class="num">3</td><td class="num">60.0%</td><td class="num">200</td><td class="num">300</td>',
    );
    expect(html).toContain(
      '<td>2031-03-02</td><td class="num">0</td><td class="num">3</td><td class="num">60.0%</td><td class="num">—</td><td class="num">—</td>',
    );
    expect(html).toContain('Total authors in DB: 5');
    expect(html).toContain('2 added in the window');
    expect(html).toContain('1 predate the window');
    expect(html).toContain('First-seen unknown for 1 authors');
    expect(html).toContain('2031-02-25T00:00:00.000Z');
    expect(html).toContain('last_seen - 1 day');
  });

  it('renders the recently discovered authors table with sort metadata', () => {
    const rows = [
      {
        id: '2',
        name: 'Newer',
        firstSeen: '2031-03-02T00:00:00.000Z',
        numRatings: 500,
        numReviews: 5,
        numShelves: 50,
        avgRating: 4.5,
      },
      {
        id: '1',
        name: 'Older',
        firstSeen: '2031-03-01T00:00:00.000Z',
        numRatings: 100,
        numReviews: 2,
        numShelves: 20,
        avgRating: null,
      },
    ];
    const table = renderRecentlyDiscoveredAuthorsTable(rows);
    expect(table).toContain(
      '<table id="recently-discovered-authors-table" data-default-sort="first-seen" data-default-direction="desc">',
    );
    expect(table).toContain('data-sort="first-seen"');
    expect(table).toContain('data-sort="num-ratings"');
    expect(table).toContain('data-sort="num-reviews"');
    expect(table).toContain('data-sort="num-shelves"');
    expect(table).toContain('data-sort="avg-rating"');
    expect(table).toContain('data-author-id="2"');
    expect(table).toContain('data-first-seen="2031-03-02T00:00:00.000Z"');
    expect(table).toContain('href="https://www.goodreads.com/author/show/2"');
    expect(table).toContain('<td class="num">500</td>');
    expect(table).toContain('<td class="num">—</td>');
    expect(renderRecentlyDiscoveredAuthorsTable([])).toContain('No authors matched');

    const page = renderRecentlyDiscoveredAuthorsPage(
      rows,
      RECENTLY_DISCOVERED_AUTHORS_LIMIT,
      RECENTLY_DISCOVERED_AUTHORS_MIN_RATINGS,
      999,
    );
    expect(page).toContain(
      `Top 2 authors with ${formatCount(RECENTLY_DISCOVERED_AUTHORS_MIN_RATINGS)}–999 ratings`,
    );
    const popular = renderRecentlyDiscoveredAuthorsPage(
      rows,
      RECENTLY_DISCOVERED_AUTHORS_LIMIT,
      1000,
      null,
    );
    expect(popular).toContain('Top 2 authors with at least 1,000 ratings');
    expect(page).toContain('authors.first_seen');
    expect(page).toContain('last_seen - 1 day');
  });

  it('loads recently discovered authors by first_seen within a ratings range', () => {
    const db = getDb();
    const ins = db.prepare(
      'INSERT INTO authors (id, name, slug, last_seen, average_rating, num_ratings, num_reviews, num_shelves, first_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    ins.run('rd1', 'Older', 'older', '2031-04-01T00:00:00.000Z', 4.1, 900001, 1, 10, '2031-04-01T00:00:00.000Z');
    ins.run('rd2', 'Newer', 'newer', '2031-04-02T00:00:00.000Z', 4.2, 900002, 2, 20, '2031-04-02T00:00:00.000Z');
    ins.run('rd3', 'Too Few', 'too-few', '2031-04-03T00:00:00.000Z', 4.3, 99, 0, 1, '2031-04-03T00:00:00.000Z');
    ins.run('rd4', 'No First Seen', 'no-fs', '2031-04-04T00:00:00.000Z', 4.4, 900004, 0, 0, null);
    ins.run('rd5', 'Mid', 'mid', '2031-04-05T00:00:00.000Z', 4.0, 500, 0, 5, '2031-04-05T00:00:00.000Z');
    ins.run('rd6', 'Upper Edge', 'upper-edge', '2031-04-06T00:00:00.000Z', 4.6, 999, 0, 6, '2031-04-06T00:00:00.000Z');
    try {
      const rows = loadRecentlyDiscoveredAuthors(10, 900000);
      expect(rows.map((row) => row.id)).toEqual(['rd2', 'rd1']);
      expect(rows[0]).toMatchObject({
        name: 'Newer',
        numRatings: 900002,
        numReviews: 2,
        numShelves: 20,
        avgRating: 4.2,
      });

      // The 100–999 tier includes the inclusive upper bound and excludes 1,000+.
      expect(loadRecentlyDiscoveredAuthors(10, 100, 999).map((row) => row.id)).toEqual(['rd6', 'rd5']);
      expect(loadRecentlyDiscoveredAuthors(10, 1000, null).map((row) => row.id)).toEqual(['rd2', 'rd1']);
      // The inclusive cap also applies when the floor is above the tier.
      expect(loadRecentlyDiscoveredAuthors(10, 900000, 900001).map((row) => row.id)).toEqual(['rd1']);
    } finally {
      db.prepare("DELETE FROM authors WHERE id IN ('rd1', 'rd2', 'rd3', 'rd4', 'rd5', 'rd6')").run();
    }
  });

  it('renders frequency rows with shares', () => {
    const html = renderFrequencyPage('Based on 2 books.', [{ label: 'English', count: 2 }], 2, 'Language');
    expect(html).toContain('English');
    expect(html).toContain('100.0%');
  });

  it('renders the page-count histogram with fixed buckets and summary stats', () => {
    const html = renderPageCountPage(new Map([[320, 10], [100, 5]]));
    expect(html).toContain('Based on 15 English works with a page count.');
    expect(html).toContain('<td>76-100</td><td class="num">5</td>');
    expect(html).toContain('<td>301-350</td><td class="num">10</td>');
    expect(html).toContain('66.7%');
    expect(html).toContain('<strong>Min:</strong> 100 pages');
    expect(html).toContain('<strong>Max:</strong> 320 pages');
    expect(html).toContain('<strong>Mean:</strong> 246.7 pages');
    expect(html).toContain('<strong>Median:</strong> 320 pages');
    expect(html).toContain('<strong>Mode:</strong> 320 pages (10 works)');
    expect(html).not.toContain('data-sort');
  });

  it('collapses a single-book bucket to its exact page count', () => {
    const html = renderPageCountPage(new Map([[12345, 1]]));
    expect(html).toContain('<td>12,345</td><td class="num">1</td>');
    expect(html).not.toContain('12301-12400');
    expect(html).toContain('<strong>Mode:</strong> 12,345 pages (1 work)');
  });

  it('computes weighted page-count stats including tied modes', () => {
    expect(computePageCountStats(new Map([[100, 1], [200, 2], [300, 1]]))).toEqual({
      min: 100,
      max: 300,
      mean: 200,
      median: 200,
      mode: 200,
      modeCount: 2,
      modeTies: 1,
      total: 4,
    });
    expect(computePageCountStats(new Map([[100, 2], [200, 2]]))).toMatchObject({
      mode: 100,
      modeCount: 2,
      modeTies: 2,
    });
    expect(computePageCountStats(new Map())).toBeNull();
  });

  it('collects the longest English works from the deduped representative editions', () => {
    const deduped = dedupeEnglishWorks([
      pageRow({ id: '1', title: 'Same Work', author_id: 'A', work_id: 'W1', ratings: 100, pages: 500 }),
      pageRow({ id: '2', title: 'Same Work', author_id: 'A', work_id: 'W1b', ratings: 900, pages: 300 }),
      pageRow({ id: '3', title: 'No Pages', author_id: 'B', work_id: 'W2', ratings: 500, pages: 0 }),
      pageRow({ id: '4', title: 'Longest', author_id: 'C', work_id: 'W3', ratings: 10, pages: 1200 }),
      pageRow({ id: '5', title: 'Medium', author_id: 'D', work_id: 'W4', ratings: 20, pages: 800 }),
    ]);

    const collected = collectLongestWorks(deduped, 2);
    expect(collected.total).toBe(3);
    expect(collected.works.map((work) => work.id)).toEqual(['4', '5']);
    expect(collected.works[0]).toMatchObject({
      pages: 1200,
      workId: 'W3',
      ratings: 10,
      avgRating: null,
    });
    expect(LONGEST_WORKS_REPORT_LIMIT).toBe(1000);
  });

  it('builds the page-count histogram from the same deduped English works as the longest-works report', () => {
    const db = getDb();
    const insertBook = db.prepare(
      'INSERT INTO books (id, title, author, author_id, ratings, work_id, pages, last_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const insertPage = db.prepare('INSERT INTO book_page (book_id, language, scraped_at) VALUES (?, ?, ?)');
    const stamp = '2026-11-19T00:00:00.000Z';
    const rows: [string, string, string, string, number, string, number | null, string][] = [
      ['89001', 'English Representative', 'Author A', '1', 900, 'W890', 500, 'English'],
      ['89002', 'English Representative', 'Author A', '1', 100, 'W891', 9000, 'English'],
      ['89003', 'French Huge', 'Author B', '2', 5000, 'W892', 640128416, 'French'],
      ['89004', 'English No Pages', 'Author C', '3', 1000, 'W893', null, 'English'],
    ];
    const ids = rows.map((row) => row[0]);
    try {
      for (const [id, title, author, authorId, ratings, workId, pages, language] of rows) {
        insertBook.run(id, title, author, authorId, ratings, workId, pages, stamp);
        insertPage.run(id, language, stamp);
      }
      const pageFrequency = new Map<number, number>();
      const longestWorks: LongestWorksCollector = { works: [], total: 0 };
      scanEnglishWorks(
        createAccumulators(),
        10,
        new Map(),
        new Map(),
        new Map(),
        longestWorks,
        pageFrequency,
      );
      // The duplicate title/work collapses to the 900-ratings edition, the
      // French edition is excluded, and the page-less English work is skipped.
      expect([...pageFrequency]).toEqual([[500, 1]]);
      expect(longestWorks.total).toBe(1);
      expect(longestWorks.works.map((work) => [work.id, work.pages])).toEqual([['89001', 500]]);
    } finally {
      db.prepare('DELETE FROM book_page WHERE book_id IN (?, ?, ?, ?)').run(...ids);
      db.prepare('DELETE FROM books WHERE id IN (?, ?, ?, ?)').run(...ids);
    }
  });

  it('renders the longest-works table sorted by pages with sortable metric columns', () => {
    const works = [
      {
        id: '1',
        title: 'Short Book',
        author: 'Author A',
        authorId: '1',
        workId: 'W1',
        genre: 'Fiction',
        pages: 100,
        ratings: 9000,
        avgRating: 4.1,
      },
      {
        id: '2',
        title: 'Long Book',
        author: 'Author B',
        authorId: '2',
        workId: 'W2',
        genre: 'Fantasy',
        pages: 900,
        ratings: 10,
        avgRating: 3.5,
      },
    ];
    const html = renderLongestWorksTable(works);
    expect(html).toContain('<th>Genre</th>');
    expect(html).toContain('data-sort="pages"');
    expect(html).toContain('data-sort="ratings"');
    expect(html).toContain('data-sort="avgRating"');
    expect(html).toContain('data-pages="900"');
    expect(html.indexOf('Long Book')).toBeLessThan(html.indexOf('Short Book'));
    expect(html).toContain('https://www.goodreads.com/genres/fantasy');
    expect(renderLongestWorksTable([])).toContain('No works matched');

    const page = renderLongestWorksPage(works, 2);
    expect(page).toContain('Top 1,000 English works by page count.');
    expect(page).toContain('2 English works have a page count.');
    expect(renderLongestWorksPage([], 1)).toContain('1 English work has a page count.');
  });

  it('writes files atomically without leaving temp files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-atomic-'));
    try {
      const file = path.join(dir, 'nested', 'page.html');
      writeFileAtomic(file, 'one');
      expect(fs.readFileSync(file, 'utf8')).toBe('one');
      writeFileAtomic(file, 'two');
      expect(fs.readFileSync(file, 'utf8')).toBe('two');
      const leftovers = fs.readdirSync(path.dirname(file)).filter((name) => name.includes('.tmp-'));
      expect(leftovers).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('publishes index, author, book, book-detail, and list pages end to end', async () => {
    const db = getDb();

    const insertAuthor = db.prepare(
      'INSERT INTO authors (id, name, slug, last_seen, average_rating, num_ratings, num_reviews, num_shelves, catalog_pages, first_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertAuthor.run('1', 'Alice', '1.Alice', '2026-11-11T00:00:00.000Z', 4.5, 1000, 10, 20, 3, '2026-11-09T00:00:00.000Z');
    insertAuthor.run('2', 'Bob', '2.Bob', '2026-11-11T00:00:00.000Z', 4.9, 500000, 5, 30, 4, '2026-11-11T00:00:00.000Z');
    insertAuthor.run('3', 'Carol', '3.Carol', '2026-11-11T00:00:00.000Z', 3.0, 20000, 5, 15, 2, '2026-11-10T00:00:00.000Z');
    // Falls in the 100–999 tier so both split reports have a row.
    insertAuthor.run('5', 'Dave', '5.Dave', '2026-11-11T00:00:00.000Z', 4.0, 400, 1, 1, 1, '2026-11-08T00:00:00.000Z');

    const insertBook = db.prepare(
      'INSERT INTO books (id, title, author, author_id, ratings, avg_rating, genres, work_id, is_work_rep, pages, last_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertBook.run('10', 'Alpha', 'Author A', '1', 150000, 4.5, '["Fiction","Romance"]', 'W1', 1, 320, '2026-11-11T00:00:00.000Z');
    insertBook.run('11', 'Beta', 'Author B', '2', 2000, 4.2, '["Fantasy"]', 'W1', 0, 100, '2026-11-11T00:00:00.000Z');
    insertBook.run('12', 'Gamma', 'Author C', null, 100, 3.0, '["Fiction"]', null, 0, 200, '2026-11-11T00:00:00.000Z');

    const insertYearBook = db.prepare(
      'INSERT INTO books (id, title, author, author_id, ratings, avg_rating, published, is_bad, last_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertYearBook.run('20', 'Year C', 'Author YC', '1', 9000, 4.9, '2024', 0, '2026-11-11T00:00:00.000Z');
    insertYearBook.run('21', 'Year A', 'Author YA', null, 5000, 4.8, '2024', 0, '2026-11-11T00:00:00.000Z');
    insertYearBook.run('22', 'Year B', 'Author YB', null, 2000, 4.8, '2024', 0, '2026-11-11T00:00:00.000Z');
    insertYearBook.run('23', 'Year Bad', 'Author YBad', null, 5000, 4.99, '2024', 1, '2026-11-11T00:00:00.000Z');
    insertYearBook.run('24', 'Year Low Ratings', 'Author YLow', null, 500, 5.0, '2024', 0, '2026-11-11T00:00:00.000Z');
    insertYearBook.run('25', 'Year Old', 'Author YOld', null, 5000, 4.9, '1999', 0, '2026-11-11T00:00:00.000Z');

    const insertDetail = db.prepare(
      'INSERT INTO book_page (book_id, publisher, reviews_count, currently_reading, to_read, editions_count, language, format, ratings_skewness, ratings_variance, ratings_kurtosis, scraped_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertDetail.run('10', 'Penguin', '250,000', 1234, 5678, 12, 'English', 'Hardcover', 3.5, 2.25, -0.5, '2026-11-11T00:00:00.000Z');
    insertDetail.run('12', 'Acme', '5', 0, 10, 1, 'French', 'Paperback', null, null, null, '2026-11-11T00:00:00.000Z');

    const insertListMeta = db.prepare(
      `INSERT INTO list_meta (
        list_id, num_books, num_voters, created_at, created_at_raw, creator_id, creator_name,
        num_likes, meta_missing, is_static, num_changed, last_changed, first_seen, last_seen
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insertListMeta.run('100', 500, 100, '2010-01-01', 'January 1st, 2010', '1', 'Alice', 20, 0, 0, 2, '2026-11-21T00:00:00.000Z', '2026-11-11T00:00:00.000Z', '2026-11-11T00:00:00.000Z');
    insertListMeta.run('200', 10, 5, '2020-01-01', 'January 1st, 2020', '1', 'Alice', null, 0, 0, 0, null, '2026-11-11T00:00:00.000Z', '2026-11-11T00:00:00.000Z');
    insertListMeta.run('300', 50, 10, '2015-06-01', null, null, 'deleted user', 3, 0, 1, 1, '2026-11-20T00:00:00.000Z', '2026-11-11T00:00:00.000Z', '2026-11-11T00:00:00.000Z');

    const insertListScrape = db.prepare(
      'INSERT INTO list_scrapes (list_id, list_name, first_scraped, last_scraped, num_scraped, num_books_scraped) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertListScrape.run('100', 'Big List', '2026-11-11T00:00:00.000Z', '2026-11-11T00:00:00.000Z', 1, 500);
    insertListScrape.run('200', 'New List', '2026-11-11T00:00:00.000Z', '2026-11-11T00:00:00.000Z', 1, 10);
    insertListScrape.run('300', 'No Creator List', '2026-11-11T00:00:00.000Z', '2026-11-11T00:00:00.000Z', 1, 50);
    db.prepare('UPDATE list_scrapes SET reachable_capped = 1 WHERE list_id = ?').run('100');

    const insertListBook = db.prepare(
      'INSERT INTO list_books (list_id, book_id, first_seen, last_seen, gone_at, votes, score, position, reported_rank) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const seen = '2026-11-11T00:00:00.000Z';
    insertListBook.run('100', '10', seen, seen, null, 32, 3070, 1, 1);
    insertListBook.run('100', '11', seen, seen, null, 4, 1200, 2, 2);
    insertListBook.run('100', '12', seen, seen, null, 101, 900, 3, 3); // votes > ratings
    insertListBook.run('200', '10', seen, seen, null, 3, 900, 1, 1);

    db.prepare(`
      INSERT INTO list_sitemap_snapshots (snapshot_date, shard_count, entries, first_seen_at, completed_at, status)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run('2026-11-21', 3, 100, '2026-11-21T00:00:00.000Z', '2026-11-21T01:00:00.000Z', 'done');
    const insertSitemapList = db.prepare(`
      INSERT INTO list_sitemap_lists (list_id, first_sitemap_date, last_sitemap_date, last_sitemap_lastmod)
      VALUES (?, ?, ?, ?)
    `);
    insertSitemapList.run('100', '2026-11-14', '2026-11-14', '2026-11-14T00:00:00.000Z');
    insertSitemapList.run('300', '2026-11-21', '2026-11-21', '2026-11-21T00:00:00.000Z');
    const insertListCheck = db.prepare(`
      INSERT INTO list_checks (list_id, checked_at, source, outcome, http_status, error, last_verified_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertListCheck.run('100', '2026-11-22T00:00:00.000Z', 'sitemap_gap_checker', 'ok', 200, null, '2026-11-22T00:00:00.000Z');
    insertListCheck.run('200', '2026-11-22T00:00:00.000Z', 'sitemap_gap_checker', 'ok', 200, null, '2026-11-22T00:00:00.000Z');
    insertListCheck.run('300', '2026-11-22T00:00:00.000Z', 'sitemap_gap_checker', 'ok', 200, null, '2026-11-22T00:00:00.000Z');

    const insertTagBook = db.prepare(
      'INSERT INTO tag_books (tag_name, book_id, position, shelved, harvested_at) VALUES (?, ?, ?, ?, ?)',
    );
    const tagStamp = '2026-11-20T00:00:00.000Z';
    insertTagBook.run('romance', '10', 1, 500, tagStamp);
    insertTagBook.run('romance', '11', 2, 100, tagStamp);
    insertTagBook.run('romance', '12', 3, 300, tagStamp);
    insertTagBook.run('fantasy', '10', 1, 500, tagStamp);
    insertTagBook.run('fantasy', '12', 2, 300, tagStamp);

    const insertListTag = db.prepare(
      'INSERT INTO list_tags (list_id, tag_name, first_seen, last_seen, from_sidebar, from_directory) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertListTag.run('100', 'horror', '2026-11-11T00:00:00.000Z', '2026-11-11T00:00:00.000Z', 1, 0);
    insertListTag.run('200', 'horror', '2026-11-11T00:00:00.000Z', '2026-11-11T00:00:00.000Z', 1, 0);
    insertListTag.run('100', 'romance', '2026-11-11T00:00:00.000Z', '2026-11-11T00:00:00.000Z', 1, 0);
    insertListTag.run('100', 'alpha', '2026-11-11T00:00:00.000Z', '2026-11-11T00:00:00.000Z', 1, 0);

    const insertShelfTag = db.prepare(
      'INSERT INTO shelf_tag_directory (tag_name, book_count, rank, scraped_at) VALUES (?, ?, ?, ?)',
    );
    insertShelfTag.run('to-read', 3_186_489_228, 1, tagStamp);
    insertShelfTag.run('romance', 19_598_860, 2, tagStamp);
    insertShelfTag.run('fantasy', 20_293_142, 3, tagStamp);
    db.prepare('INSERT INTO genres (name, member_count, first_seen, last_updated) VALUES (?, ?, ?, ?)').run(
      'fantasy',
      500,
      tagStamp,
      tagStamp,
    );
    db.prepare('INSERT INTO genre_tag_xref (genre_name, tag_name, kind) VALUES (?, ?, ?)').run(
      'fantasy',
      'mythic-fantasy',
      'similarity',
    );

    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'publish-e2e-'));
    const read = (relative: string): string => fs.readFileSync(path.join(out, relative), 'utf8');
    const publishOptions = {
      out,
      limit: '10',
      siteBaseUrl: DEFAULT_SITE_BASE_URL,
      yearInBooksRunner: async ({ year, live }: { year?: string; live?: boolean }) => {
        console.log(`📚 Year in Books — ${year}`);
        console.log(`   Offline test report (live=${live === true})`);
      },
      reviewedFilter: {
        reviewedById: new Set(['10']),
        reviewedByTitleAuthor: new Set<string>(),
      },
    };

    try {
      await runPublishSite(publishOptions);

      expect(fs.existsSync(path.join(out, 'index.html'))).toBe(true);
      expect(read('.htaccess')).toBe(
        fs.readFileSync(path.resolve(process.cwd(), '.htaccess'), 'utf8'),
      );
      expect(read('.htaccess')).toContain('RewriteEngine On');
      expect(read('.htaccess')).toContain('https://philmcrew.com%{REQUEST_URI}');
      expect(read('index.html')).toContain('td.date, th.date { white-space:nowrap;');
      expect(read('index.html')).toContain('<a href="about.html">About this project</a>');
      expect(read('index.html')).toContain('<a href="creator.html">About the Creator</a>');
      expect(read('index.html')).toContain(`<link rel="canonical" href="${DEFAULT_SITE_BASE_URL}/">`);
      const homeStats = collectNavStats();
      const homeStat = (label: string): string =>
        homeStats.find((stat) => stat.label === label)?.value ?? '';
      expect(read('index.html')).toContain(
        `<title>Goodreads Zeitgeist — Site-Wide Goodreads Statistics (${homeStat('book_id')} Books)</title>`,
      );
      expect(read('index.html')).toContain(
        '<h1>Goodreads Zeitgeist: Site-Wide Goodreads Statistics</h1>',
      );
      expect(read('index.html')).toContain(
        '<meta name="description" content="Goodreads Zeitgeist publishes Goodreads statistics, site-wide Goodreads data, and Goodreads trends across books, authors, lists, tags, and ratings.">',
      );
      expect(read('index.html')).toContain(
        `<p>Goodreads Zeitgeist is a collection of site-wide Goodreads statistics covering ${homeStat('book_id')} books, ${homeStat('has a work id')} editions with a work ID, ${homeStat('works')} works, ${homeStat('author_id')} authors, and ${homeStat('list votes')} list votes. Reports span ratings, skewness, variance, genres, publication years, lists, and tags.`,
      );
      expect(read('author/top-authors-by-ratings.html')).toContain(
        '<title>Top Authors by Ratings — Goodreads Zeitgeist</title>',
      );
      const recentlyDiscovered100 = read(`${RECENTLY_DISCOVERED_AUTHORS_REPORTS[0].id}.html`);
      expect(recentlyDiscovered100).toContain(
        `<title>${RECENTLY_DISCOVERED_AUTHORS_REPORTS[0].title} — Goodreads Zeitgeist</title>`,
      );
      expect(recentlyDiscovered100).toContain('id="recently-discovered-authors-table"');
      expect(recentlyDiscovered100).toContain('100–999 ratings');
      expect(recentlyDiscovered100).toContain('>Dave</a>');
      expect(recentlyDiscovered100).not.toContain('>Alice</a>');
      expect(recentlyDiscovered100).toContain(
        `href="../${RECENTLY_DISCOVERED_AUTHORS_REPORTS[0].id}.html"`,
      );

      const recentlyDiscovered1k = read(`${RECENTLY_DISCOVERED_AUTHORS_REPORTS[1].id}.html`);
      expect(recentlyDiscovered1k).toContain(
        `<title>${RECENTLY_DISCOVERED_AUTHORS_REPORTS[1].title} — Goodreads Zeitgeist</title>`,
      );
      expect(recentlyDiscovered1k).toContain('id="recently-discovered-authors-table"');
      expect(recentlyDiscovered1k).toContain('1,000–9,999 ratings');
      expect(recentlyDiscovered1k).toContain('>Alice</a>');
      expect(recentlyDiscovered1k).not.toContain('>Bob</a>');
      expect(recentlyDiscovered1k).not.toContain('>Carol</a>');
      expect(recentlyDiscovered1k).not.toContain('>Dave</a>');
      expect(recentlyDiscovered1k).toContain(
        `href="../${RECENTLY_DISCOVERED_AUTHORS_REPORTS[1].id}.html"`,
      );

      const recentlyDiscovered10k = read(`${RECENTLY_DISCOVERED_AUTHORS_REPORTS[2].id}.html`);
      expect(recentlyDiscovered10k).toContain(
        `<title>${RECENTLY_DISCOVERED_AUTHORS_REPORTS[2].title} — Goodreads Zeitgeist</title>`,
      );
      expect(recentlyDiscovered10k).toContain('at least 10,000 ratings');
      expect(recentlyDiscovered10k.indexOf('>Bob</a>')).toBeLessThan(
        recentlyDiscovered10k.indexOf('>Carol</a>'),
      );
      expect(recentlyDiscovered10k).not.toContain('>Alice</a>');
      expect(recentlyDiscovered10k).not.toContain('>Dave</a>');
      expect(read('about.html')).toContain(`<link rel="canonical" href="${DEFAULT_SITE_BASE_URL}/about.html">`);
      expect(read('creator.html')).toContain(`<link rel="canonical" href="${DEFAULT_SITE_BASE_URL}/creator.html">`);
      if (creatorReportsAvailable()) {
        expect(read('creator.html')).toContain('<a href="life-in-books.html">Life in Books</a>');
        expect(read('creator.html')).toContain('<a href="year-in-books-2026.html">Year in Books — 2026</a>');
        expect(read('life-in-books.html')).toContain('<h1>Life in Books</h1>');
        expect(read('life-in-books.html')).toContain('<pre class="text-report">');
        expect(read('year-in-books-2026.html')).toContain('<h1>Year in Books — 2026</h1>');
        expect(read('year-in-books-2026.html')).toContain('<pre class="text-report">');
        expect(read('year-in-books-2026.html')).toContain('Offline test report (live=true)');
        expect(read('creator.html')).toContain('<a href="unreviewed-most-lists-1000-plus-ratings.html">My Unreviewed Books on Most Lists (1k+ Ratings)</a>');
        const unreviewed = read('unreviewed-most-lists-1000-plus-ratings.html');
        expect(unreviewed).toContain('<h1>My Unreviewed Books on Most Lists (1k+ Ratings)</h1>');
        expect(unreviewed).toContain('<table id="book-list-most-lists-1000-plus-ratings-table" data-default-sort="lists">');
        expect(unreviewed).not.toContain('data-sort="listRatingRatio"');
        expect(unreviewed).toContain(`document.querySelector('table[id^="book-list-"]')`);
        expect(unreviewed).toContain('1 book I have posted a review for was removed, leaving 1');
        expect(unreviewed).toContain('Beta');
        expect(unreviewed).not.toContain('data-book-id="10"');
        expect(unreviewed).not.toContain('>Alpha</a>');
        expect(read('sitemap.xml')).toContain(`${DEFAULT_SITE_BASE_URL}/life-in-books.html`);
        expect(read('sitemap.xml')).toContain(`${DEFAULT_SITE_BASE_URL}/year-in-books-2026.html`);
        expect(read('sitemap.xml')).toContain(`${DEFAULT_SITE_BASE_URL}/unreviewed-most-lists-1000-plus-ratings.html`);
      } else {
        expect(read('creator.html')).not.toContain('life-in-books.html');
      }
      expect(read('index.html')).not.toContain('href="life-in-books.html"');
      expect(read('index.html')).not.toContain('href="unreviewed-most-lists-1000-plus-ratings.html"');
      expect(read('author/top-authors-by-ratings.html')).not.toContain('href="life-in-books.html"');
      expect(read('author/top-authors-by-ratings.html')).not.toContain('href="unreviewed-most-lists-1000-plus-ratings.html"');

      const navStats = collectNavStats();
      const navCount = (sql: string): number => {
        const row = db.prepare(sql).get() as { c: number | null };
        return Number(row.c ?? 0);
      };
      expect(navStats.map((stat) => stat.label)).toEqual([
        'book_id',
        'has a work id',
        'works',
        'book details',
        'author_id',
        'list_id',
        'list tags',
        'list votes',
        'genres',
        'distinct tags',
      ]);
      expect(navStats.map((stat) => stat.value)).toEqual([
        formatCompactCount(navCount('SELECT COUNT(*) AS c FROM books')),
        formatCompactCount(navCount("SELECT COUNT(*) AS c FROM books WHERE work_id IS NOT NULL AND work_id != ''")),
        formatCompactCount(navCount('SELECT COUNT(*) AS c FROM books WHERE is_work_rep = 1')),
        formatCompactCount(navCount('SELECT COUNT(*) AS c FROM book_page')),
        formatCompactCount(navCount('SELECT COUNT(*) AS c FROM authors')),
        formatCompactCount(navCount('SELECT COUNT(*) AS c FROM list_meta')),
        formatCompactCount(navCount('SELECT COUNT(DISTINCT tag_name) AS c FROM list_tags')),
        formatCompactCount(navCount('SELECT COALESCE(SUM(votes), 0) AS c FROM list_books WHERE gone_at IS NULL AND votes IS NOT NULL')),
        formatCount(navCount('SELECT COUNT(*) AS c FROM genres')),
        formatCount(navCount('SELECT COUNT(DISTINCT tag_name) AS c FROM tag_books')),
      ]);
      const indexHtml = read('index.html');
      expect(indexHtml).toContain('<div class="nav-stats" data-nav-stats aria-label="Local cache sizes" hidden>');
      expect(indexHtml.indexOf('class="nav-stats"')).toBeLessThan(indexHtml.indexOf('<details class="nav-section"'));
      for (const stat of navStats) {
        expect(indexHtml).toContain(`data-nav-stat="${stat.label}"`);
      }
      expect(indexHtml).toContain('<script src="stats.js"></script>');
      expect(read('author/top-authors-by-ratings.html')).toContain('<script src="../stats.js"></script>');
      const statsScript = read('stats.js');
      for (const stat of navStats) {
        expect(statsScript).toContain(`"${stat.label}":"${stat.value}"`);
      }
      expect(statsScript).toContain('blocks[j].hidden = false');
      expect(indexHtml).toContain('.nav-stat { display:flex; justify-content:space-between; gap:8px; line-height:1.5; }');

      expect(read('top-rated-year/2011.html')).toContain(
        `<link rel="canonical" href="${DEFAULT_SITE_BASE_URL}/top-rated-year/2011.html">`,
      );
      for (const page of ['year/2011.html', 'top-rated-year/2011.html']) {
        expect(read(page), `${page} needs the sortable year table script`).toContain(
          "querySelector('#year-books-table')",
        );
      }
      expect(read('year/2011.html')).toContain(
        '0 works in 2011 out of 1 English-language work in scope. 0 works in 2011 have at least 1,000 ratings.',
      );

      for (const page of [
        'author/top-authors-by-ratings.html',
        'top-rated-year/2011.html',
        'works-en/lowest-skewness-min-10k.html',
      ]) {
        const html = read(page);
        expect(html, `${page} needs a report note`).toContain('<section class="report-note prose">');
        expect(html, `${page} has an unresolved placeholder`).not.toContain('{{');
      }
      for (const report of AUTHOR_REPORTS) {
        const html = read(`${report.id}.html`);
        expect(html, `${report.id} needs the sortable author table`).toContain('id="author-table"');
        expect(html).toContain(`data-default-sort="${report.sortBy}"`);
        for (const field of Object.keys(AUTHOR_SORT_ATTRIBUTES)) {
          expect(html, `${report.id} needs ${field}`).toContain(`data-sort="${field}"`);
        }
        expect(html).toContain(JSON.stringify(AUTHOR_SORT_ATTRIBUTES));
      }
      const notedYear = read('top-rated-year/2011.html');
      expect(notedYear).toContain('0 works in 2011 out of 1 English-language work in scope.');
      expect(notedYear.indexOf('<section class="report-note')).toBeGreaterThan(notedYear.indexOf('class="generated"'));
      expect(notedYear.indexOf('<section class="report-note')).toBeLessThan(
        notedYear.indexOf('<p>0 works in 2011 out of'),
      );
      expect(notedYear.indexOf('<p>0 works in 2011 out of')).toBeLessThan(
        notedYear.indexOf('<p>English-language works published in 2011'),
      );
      expect(notedYear).toContain('2011');
      expect(notedYear).toContain('1,000 most-rated English-language works first published in 2011');
      expect(notedYear).toContain('no minimum rating count required to qualify');
      const notedEarliestYear = read('top-rated-year/1980.html');
      expect(notedEarliestYear).toContain('1,000 most-rated English-language works first published in 1980');

      const sitemap = read('sitemap.xml');
      expect(sitemap).toContain('<?xml version="1.0" encoding="UTF-8"?>');
      expect(sitemap).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
      const htmlFiles: string[] = [];
      const collectHtml = (dir: string): void => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) collectHtml(full);
          else if (entry.name.endsWith('.html')) htmlFiles.push(path.relative(out, full).split(path.sep).join('/'));
        }
      };
      collectHtml(out);
      expect(htmlFiles.length).toBeGreaterThan(0);
      const descriptions = new Set<string>();
      const datasetIds = new Set<string>();
      for (const relative of htmlFiles) {
        const url = relative === 'index.html'
          ? `${DEFAULT_SITE_BASE_URL}/`
          : `${DEFAULT_SITE_BASE_URL}/${relative}`;
        expect(sitemap).toContain(`<loc>${url}</loc>`);
        const html = read(relative);
        const description = html.match(/<meta name="description" content="([^"]*)">/);
        expect(description, `${relative} needs a meta description`).not.toBeNull();
        descriptions.add(description![1]);

        const jsonLd = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
        if (relative === 'about.html' || relative === 'creator.html') {
          expect(jsonLd, `${relative} is not a dataset`).toBeNull();
          continue;
        }
        expect(jsonLd, `${relative} needs Dataset JSON-LD`).not.toBeNull();
        const dataset = JSON.parse(jsonLd![1]);
        expect(dataset['@type']).toBe('Dataset');
        expect(dataset.name).toBeTruthy();
        expect(dataset.description.length).toBeGreaterThanOrEqual(50);
        expect(dataset.url).toBe(url);
        expect(dataset['@id']).toBe(`${url}#dataset`);
        expect(dataset.codeRepository).toBe('https://github.com/mjfmjfmjf/goodreads-list-monitor');
        expect(dataset.dateModified).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        expect(dataset.creator.name).toBe('Mitchell J. Friedman');
        expect(dataset.creator['@id']).toBe(`${DEFAULT_SITE_BASE_URL}/creator.html#mitchell-j-friedman`);
        expect(dataset.creator.url).toBe(`${DEFAULT_SITE_BASE_URL}/creator.html`);
        expect(dataset.creator.sameAs).toEqual([
          'https://github.com/mjfmjfmjf',
          'https://www.goodreads.com/user/show/970632-mitchell-friedman',
          'https://www.linkedin.com/in/mitchelljfriedman/',
        ]);
        expect(dataset.isAccessibleForFree).toBe(true);
        expect(dataset.license).toBe('https://creativecommons.org/licenses/by/4.0/');
        expect(dataset.variableMeasured.length).toBeGreaterThan(0);
        datasetIds.add(dataset['@id']);
      }
      expect(descriptions.size).toBe(htmlFiles.length);
      expect(datasetIds.size).toBe(htmlFiles.length - 2);
      expect((sitemap.match(/<url>/g) ?? []).length).toBe(htmlFiles.length);
      const sitemapLastmods = [...sitemap.matchAll(/<lastmod>([^<]+)<\/lastmod>/g)].map((match) => match[1]);
      expect(sitemapLastmods).toHaveLength(htmlFiles.length);
      for (const value of sitemapLastmods) expect(Number.isNaN(Date.parse(value))).toBe(false);

      expect(read('top-rated-year/2011.html')).toContain(
        '<meta name="description" content="The Top Rated by Year — 2011 report ranks the 1,000 most-rated English-language works first published in 2011.">',
      );
      expect(read('author/top-authors-by-ratings.html')).toContain(
        '<meta name="description" content="The Top Authors by Ratings ranks authors by the number of Goodreads ratings recorded in the zeitgeist database.">',
      );

      const about = read('about.html');
      expect(about).toContain(ABOUT_REPORT.title);
      expect(about).toContain('<article class="prose">');
      expect(about).toContain('href="https://github.com/mjfmjfmjf/goodreads-list-monitor"');
      expect(about).toContain('href="index.html"');

      const creator = read('creator.html');
      expect(creator).toContain(CREATOR_REPORT.title);
      expect(creator).toContain('<article class="prose">');
      // docs/CREATOR.md is user-editable; assert that it rendered prose without
      // pinning the test to specific copy or a paragraph count.
      expect(creator.match(/<p>/g)?.length).toBeGreaterThan(0);
      expect(creator).toContain('href="index.html"');

      const avgHistogram = read('book-id/avg-ratings-histogram-min-100k.html');
      for (const step of AVG_RATING_HISTOGRAM_STEPS) {
        expect(avgHistogram).toContain(`${step.toFixed(1)} star buckets`);
      }
      const avgHistogram100 = read('book-id/avg-ratings-histogram-min-100.html');
      expect(avgHistogram100).toContain('at least 100 ratings');
      expect(avgHistogram100).toContain('4.50 to 4.99');

      const ratings = read('author/top-authors-by-ratings.html');
      expect(ratings).toContain('https://www.goodreads.com/author/show/2');
      expect(ratings).toContain('Bob');
      expect(ratings.indexOf('Bob')).toBeLessThan(ratings.indexOf('Alice'));

      const avg100k = read('author/top-authors-by-avg-rating-min-100k.html');
      expect(avg100k).toContain('Bob');
      expect(avg100k).not.toContain('Alice');

      const bookRatings = read('book-id/ratings.html');
      expect(bookRatings).toContain('Alpha');
      expect(bookRatings.indexOf('Alpha')).toBeLessThan(bookRatings.indexOf('Beta'));
      expect(bookRatings.indexOf('Beta')).toBeLessThan(bookRatings.indexOf('Gamma'));
      expect(bookRatings).toContain('150,000');
      expect(bookRatings).toContain('https://www.goodreads.com/author/show/1');

      const workIdRatings = read('work-id/ratings.html');
      expect(workIdRatings).toContain('Alpha');
      expect(workIdRatings).toContain('Beta');
      expect(workIdRatings).not.toContain('Gamma');
      expect(workIdRatings).toContain('https://www.goodreads.com/work/editions/W1');

      const worksRatings = read('works/ratings.html');
      expect(worksRatings).toContain('Alpha');
      expect(worksRatings).not.toContain('Beta');
      expect(worksRatings).toContain('https://www.goodreads.com/author/show/1');
      expect(worksRatings).toContain('href="../works-en/ratings.html"');
      expect(worksRatings).toContain('<strong>All languages</strong>');

      const worksEnRatings = read('works-en/ratings.html');
      expect(worksEnRatings).toContain('Alpha');
      expect(worksEnRatings).not.toContain('Beta');
      expect(worksEnRatings).toContain('href="../works/ratings.html"');
      expect(worksEnRatings).toContain('<strong>English only</strong>');

      for (const page of [bookRatings, workIdRatings, worksRatings, worksEnRatings]) {
        for (const field of [...BOOK_METRICS.map((candidate) => candidate.id), 'avgRating']) {
          expect(page).toContain(`data-sort="${field}"`);
        }
        expect(page).toContain('<table id="top-books-table" data-default-sort="ratings">');
        expect(page).toContain('data-ratings="150000"');
        expect(page).toContain('4.50');
      }
      const bookReviews = read('book-id/reviews.html');
      expect(bookReviews).toContain('data-sort="reviews"');
      expect(bookReviews).toContain('<table id="top-books-table" data-default-sort="reviews">');
      expect(bookReviews).toContain('data-reviews="250000"');
      expect(bookReviews).toContain('250,000');
      expect(bookReviews).toContain('4.50');

      const bookAvg100k = read('book-id/highest-avg-rating-min-100k.html');
      expect(bookAvg100k).toContain('Alpha');
      expect(bookAvg100k).toContain('4.50');
      expect(bookAvg100k).not.toContain('Gamma');

      const avg10k = read('book-id/highest-avg-rating-min-10k.html');
      expect(avg10k).toContain('Alpha');
      expect(avg10k).not.toContain('Gamma');

      const lowAvg = read('book-id/lowest-avg-rating-min-10k.html');
      expect(lowAvg).toContain('Alpha');
      expect(lowAvg).not.toContain('Gamma');

      const worksEnAvg = read('works-en/highest-avg-rating-min-100k.html');
      expect(worksEnAvg).toContain('Alpha');
      expect(worksEnAvg).toContain('4.50');

      const topAvg1k = read('book-id/highest-avg-rating-min-1k.html');
      expect(topAvg1k).toContain('Alpha');
      expect(topAvg1k).toContain('4.50');
      expect(topAvg1k).not.toContain('Beta');

      const topAvg100 = read('book-id/highest-avg-rating-min-100.html');
      expect(topAvg100).toContain('Alpha');
      expect(topAvg100).toContain('4.50');
      expect(topAvg100).toContain('at least 100 ratings');
      // Gamma has exactly 100 ratings, so it is admitted by this threshold.
      expect(topAvg100).toContain('Gamma');

      const lowAvg100 = read('works-en/lowest-avg-rating-min-100.html');
      expect(lowAvg100).toContain('Alpha');
      expect(lowAvg100).toContain('4.50');

      const worksEnLowAvg1k = read('works-en/lowest-avg-rating-min-1k.html');
      expect(worksEnLowAvg1k).toContain('Alpha');
      expect(worksEnLowAvg1k).toContain('<strong>English only</strong>');

      const bottomAuthors = read('author/bottom-authors-by-avg-rating-min-10k.html');
      expect(bottomAuthors.indexOf('Carol')).toBeLessThan(bottomAuthors.indexOf('Bob'));
      expect(bottomAuthors).not.toContain('Alice');
      expect(bottomAuthors).toContain('3.00');
      expect(bottomAuthors).toContain('4.90');

      const topAuthors1k = read('author/top-authors-by-avg-rating-min-1k.html');
      expect(topAuthors1k).toContain('Bob');
      expect(topAuthors1k).toContain('Alice');
      expect(topAuthors1k).toContain('Carol');
      expect(topAuthors1k.indexOf('Bob')).toBeLessThan(topAuthors1k.indexOf('Alice'));

      const bottomAuthors1k = read('author/bottom-authors-by-avg-rating-min-1k.html');
      expect(bottomAuthors1k.indexOf('Carol')).toBeLessThan(bottomAuthors1k.indexOf('Alice'));
      expect(bottomAuthors1k.indexOf('Alice')).toBeLessThan(bottomAuthors1k.indexOf('Bob'));

      const reviews = read('book-id/reviews.html');
      expect(reviews).toContain('Based on 2 books with reviews data (of 9 Book IDs in scope).');
      expect(reviews).toContain('Alpha');
      expect(reviews).toContain('250,000');

      const skewness = read('book-id/highest-skewness-min-100k.html');
      expect(skewness).toContain('Alpha');
      expect(skewness).toContain('3.5000');
      expect(skewness).toContain('150,000');
      expect(skewness).toContain('<th class="num">Avg rating</th>');
      expect(skewness).toContain('4.50');
      expect(skewness).not.toContain('Gamma');

      const variance = read('book-id/highest-variance-min-100k.html');
      expect(variance).toContain('Alpha');
      expect(variance).toContain('2.2500');

      const kurtosis = read('book-id/lowest-kurtosis-min-100k.html');
      expect(kurtosis).toContain('Alpha');
      expect(kurtosis).toContain('-0.5000');

      const skewness10k = read('book-id/highest-skewness-min-10k.html');
      expect(skewness10k).toContain('Alpha');
      expect(skewness10k).toContain('3.5000');

      const variance10k = read('work-id/highest-variance-min-10k.html');
      expect(variance10k).toContain('Alpha');
      expect(variance10k).not.toContain('https://www.goodreads.com/work/editions/W1');
      expect(variance10k).toContain('<th class="num">Avg rating</th>');
      expect(variance10k).toContain('4.50');

      const kurtosis10k = read('works/lowest-kurtosis-min-10k.html');
      expect(kurtosis10k).toContain('Alpha');
      expect(kurtosis10k).toContain('-0.5000');

      const lowestSkewness = read('book-id/lowest-skewness-min-100k.html');
      expect(lowestSkewness).toContain('Alpha');
      expect(lowestSkewness).toContain('3.5000');
      const lowestSkewness10k = read('book-id/lowest-skewness-min-10k.html');
      expect(lowestSkewness10k).toContain('Alpha');
      expect(lowestSkewness10k).toContain('3.5000');

      const lowestVariance = read('book-id/lowest-variance-min-100k.html');
      expect(lowestVariance).toContain('Alpha');
      expect(lowestVariance).toContain('2.2500');
      const lowestVariance10k = read('works-en/lowest-variance-min-10k.html');
      expect(lowestVariance10k).toContain('Alpha');
      expect(lowestVariance10k).toContain('2.2500');

      const highestKurtosis = read('book-id/highest-kurtosis-min-100k.html');
      expect(highestKurtosis).toContain('Alpha');
      expect(highestKurtosis).toContain('-0.5000');
      const highestKurtosis10k = read('work-id/highest-kurtosis-min-10k.html');
      expect(highestKurtosis10k).toContain('Alpha');
      expect(highestKurtosis10k).toContain('-0.5000');

      const reviewRatio = read('book-id/highest-review-ratio-min-1k.html');
      expect(reviewRatio).toContain('Alpha');
      expect(reviewRatio).toContain('1.667');
      expect(reviewRatio).toContain('data-sort="reviews">Reviews');
      expect(reviewRatio).not.toContain('<th class="num">Avg rating</th>');
      expect(reviewRatio).not.toContain('Gamma');
      expect(reviewRatio).toContain(`<script>${DERIVED_SORT_SCRIPT}</script>`);

      const reviewRatio10k = read('book-id/highest-review-ratio-min-10k.html');
      expect(reviewRatio10k).toContain('Alpha');
      expect(reviewRatio10k).toContain('at least 10,000 ratings');
      expect(reviewRatio10k).toContain('data-sort="reviews">Reviews');
      expect(reviewRatio10k).toContain(`<script>${DERIVED_SORT_SCRIPT}</script>`);

      const reviewRatio100 = read('work-id/highest-review-ratio-min-100.html');
      expect(reviewRatio100).toContain('Alpha');
      expect(reviewRatio100).toContain('data-sort="reviews">Reviews');
      expect(reviewRatio100).toContain('at least 100 ratings');
      for (const scope of BOOK_SCOPES) {
        for (const id of ['highest-review-ratio-min-10k', 'highest-review-ratio-min-1k', 'highest-review-ratio-min-100']) {
          const html = read(`${scope.id}/${id}.html`);
          expect(html).toContain('data-sort="ratio">Reviews / Ratings');
          expect(html).toContain('data-sort="reviews">Reviews');
          expect(html).toContain('data-sort="ratings"># ratings');
          expect(html).toContain(`<script>${DERIVED_SORT_SCRIPT}</script>`);
        }
      }

      const workSkewness = read('work-id/highest-skewness-min-100k.html');
      expect(workSkewness).toContain('Alpha');
      expect(workSkewness).not.toContain('https://www.goodreads.com/work/editions/W1');
      expect(workSkewness).toContain('<th class="num">Avg rating</th>');
      expect(workSkewness).toContain('4.50');
      const worksSkewness = read('works/highest-skewness-min-100k.html');
      expect(worksSkewness).toContain('Alpha');

      const languages = read('book-detail/by-language.html');
      expect(languages).toContain('English');
      expect(languages).toContain('French');

      const pageCounts = read('book-detail/by-page-count.html');
      expect(pageCounts).toContain('1 English work with a page count.');
      expect(pageCounts).toContain('<th>Pages</th><th class="num">Works</th><th class="num">Share</th>');
      expect(pageCounts).toContain('<td>320</td><td class="num">1</td>');
      expect(pageCounts).toContain('<strong>Min:</strong> 320 pages');
      expect(pageCounts).toContain('<strong>Max:</strong> 320 pages');
      expect(pageCounts).not.toContain('data-sort="page"');

      const longestWorksPage = read('book-detail/longest-works-by-page-count.html');
      expect(longestWorksPage).toContain('Top 1,000 English works by page count.');
      expect(longestWorksPage).toContain('1 English work has a page count.');
      expect(longestWorksPage).toContain('data-pages="320"');
      expect(longestWorksPage).toContain('Alpha');

      const publisherBooks = read('book-detail/publishers-most-books.html');
      expect(publisherBooks).toContain(
        '<p>Publisher data is known for 2 books, spanning 2 distinct publishers.</p>',
      );
      expect(publisherBooks).toContain(
        '<meta name="description" content="Book Detail — Publishers with Most Books ranks publishers by number of distinct works after collapsing editions and counting each publisher-work pair once…">',
      );
      expect(publisherBooks).toContain('<th class="num">Books</th><th class="num">Total ratings</th>');
      expect(publisherBooks).toContain('Penguin');
      expect(publisherBooks).toContain('Acme');
      expect(publisherBooks.indexOf('Penguin')).toBeLessThan(publisherBooks.indexOf('Acme'));
      expect(publisherBooks).toContain('150,000');

      const publisherRatings = read('book-detail/publishers-most-ratings.html');
      expect(publisherRatings).toContain(
        '<p>Publisher data is known for 2 books, spanning 2 distinct publishers.</p>',
      );
      expect(publisherRatings).toContain(
        '<meta name="description" content="Book Detail — Publishers with Most Ratings ranks publishers by total ratings across their distinct works after collapsing editions and counting each…">',
      );
      expect(publisherRatings).toContain('<th class="num">Total ratings</th><th class="num">Books</th>');
      expect(publisherRatings.indexOf('Penguin')).toBeLessThan(publisherRatings.indexOf('Acme'));

      const publicationYearsPage = read('publication-years.html');
      expect(publicationYearsPage).toContain('<th class="num">book_id</th>');
      expect(publicationYearsPage).toContain('<th class="num group-start">works (English)</th>');
      expect(publicationYearsPage).toContain('<tr class="total"><td>Total in cache</td>');

      const mostBooks = read('lists/most-books.html');
      expect(mostBooks).toContain('https://www.goodreads.com/list/show/100');
      expect(mostBooks).toContain('https://www.goodreads.com/list/created/1');
      expect(mostBooks.indexOf('Big List')).toBeLessThan(mostBooks.indexOf('No Creator List'));
      expect(mostBooks.indexOf('No Creator List')).toBeLessThan(mostBooks.indexOf('New List'));

      const mostListBooks = read('books/most-lists.html');
      expect(mostListBooks).toContain(LEGACY_BOOK_LIST_REPORTS[0].title);
      expect(mostListBooks).toContain('<table id="book-list-most-lists-table" data-default-sort="lists">');
      expect(mostListBooks).toContain('data-sort="ratings"');
      expect(mostListBooks).toContain('Click a column heading to sort.');
      expect(mostListBooks).toContain(`document.querySelector('table[id^="book-list-"]')`);
      expect(mostListBooks).toContain('4 active list-book memberships');
      expect(mostListBooks).toContain("Goodreads' reachable 100-page cap");
      expect(mostListBooks).toContain('https://www.goodreads.com/book/show/10');
      expect(mostListBooks.indexOf('Alpha')).toBeLessThan(mostListBooks.indexOf('Beta'));

      const mostListVotes = read('books/most-list-votes.html');
      expect(mostListVotes).toContain('<table id="book-list-most-list-votes-table" data-default-sort="votes">');
      expect(mostListVotes).toContain('data-sort="ratings"');
      expect(mostListVotes).toContain(`document.querySelector('table[id^="book-list-"]')`);
      expect(mostListVotes).toContain('same voter on two lists counts twice');
      expect(mostListVotes).toContain('35');
      expect(mostListVotes.indexOf('Alpha')).toBeLessThan(mostListVotes.indexOf('Beta'));

      const mostListsUnder = read('books/most-lists-under-1000-ratings.html');
      expect(mostListsUnder).toContain('fewer than 1,000 cached Goodreads ratings');
      expect(mostListsUnder).toContain('<table id="book-list-most-lists-under-1000-ratings-table" data-default-sort="lists">');
      expect(mostListsUnder).toContain('data-sort="listRatingRatio"');
      expect(mostListsUnder).toContain('Gamma');
      expect(mostListsUnder).not.toContain('Alpha');
      const mostListsMid = read('books/most-lists-1000-99999-ratings.html');
      expect(mostListsMid).toContain('1,000–99,999 cached Goodreads ratings');
      expect(mostListsMid).toContain('<table id="book-list-most-lists-1000-99999-ratings-table" data-default-sort="lists">');
      expect(mostListsMid).toContain('data-sort="listRatingRatio"');
      expect(mostListsMid).toContain('Beta');
      expect(mostListsMid).not.toContain('Alpha');
      expect(mostListsMid).not.toContain('Gamma');
      const mostListsHigh = read('books/most-lists-100000-plus-ratings.html');
      expect(mostListsHigh).toContain('100,000 or more cached Goodreads ratings');
      expect(mostListsHigh).toContain('<table id="book-list-most-lists-100000-plus-ratings-table" data-default-sort="lists">');
      expect(mostListsHigh).toContain('data-sort="listRatingRatio"');
      expect(mostListsHigh).toContain('Alpha');
      expect(mostListsHigh).not.toContain('Beta');
      const mostListsPlus = read('books/most-lists-1000-plus-ratings.html');
      expect(mostListsPlus).toContain('1,000 or more cached Goodreads ratings');
      expect(mostListsPlus).toContain('<table id="book-list-most-lists-1000-plus-ratings-table" data-default-sort="lists">');
      expect(mostListsPlus).toContain('data-sort="listRatingRatio"');
      expect(mostListsPlus.indexOf('Alpha')).toBeLessThan(mostListsPlus.indexOf('Beta'));
      expect(mostListsPlus).not.toContain('Gamma');
      const mostVotesUnder = read('books/most-list-votes-under-1000-ratings.html');
      expect(mostVotesUnder).toContain('<table id="book-list-most-list-votes-under-1000-ratings-table" data-default-sort="votes">');
      expect(mostVotesUnder).toContain('data-sort="listRatingRatio"');
      expect(mostVotesUnder).toContain('Gamma');
      expect(mostVotesUnder).not.toContain('Alpha');
      const mostVotesMid = read('books/most-list-votes-1000-99999-ratings.html');
      expect(mostVotesMid).toContain('<table id="book-list-most-list-votes-1000-99999-ratings-table" data-default-sort="votes">');
      expect(mostVotesMid).toContain('data-sort="listRatingRatio"');
      expect(mostVotesMid).toContain('Beta');
      expect(mostVotesMid).not.toContain('Alpha');
      const mostVotesHigh = read('books/most-list-votes-100000-plus-ratings.html');
      expect(mostVotesHigh).toContain('<table id="book-list-most-list-votes-100000-plus-ratings-table" data-default-sort="votes">');
      expect(mostVotesHigh).toContain('Alpha');
      expect(mostVotesHigh).not.toContain('Beta');
      const mostVotesPlus = read('books/most-list-votes-1000-plus-ratings.html');
      expect(mostVotesPlus).toContain('1,000 or more cached Goodreads ratings');
      expect(mostVotesPlus).toContain('<table id="book-list-most-list-votes-1000-plus-ratings-table" data-default-sort="votes">');
      expect(mostVotesPlus).toContain('data-sort="listRatingRatio"');
      expect(mostVotesPlus).toContain('35');
      expect(mostVotesPlus).not.toContain('Gamma');

      const ratioUnder = read('books/highest-list-rating-ratio-under-1000-ratings.html');
      expect(ratioUnder).toContain('1–999 cached Goodreads ratings');
      expect(ratioUnder).toContain('lists per 100 ratings');
      expect(ratioUnder).toContain('<table id="book-list-highest-list-rating-ratio-under-1000-ratings-table" data-default-sort="listRatingRatio">');
      expect(ratioUnder).toContain('data-sort="listRatingRatio"');
      expect(ratioUnder).toContain('Gamma');
      expect(ratioUnder).not.toContain('Alpha');
      const ratioMid = read('books/highest-list-rating-ratio-1000-99999-ratings.html');
      expect(ratioMid).toContain('1,000–99,999 cached Goodreads ratings');
      expect(ratioMid).toContain('<table id="book-list-highest-list-rating-ratio-1000-99999-ratings-table" data-default-sort="listRatingRatio">');
      expect(ratioMid).toContain('data-sort="listRatingRatio"');
      expect(ratioMid).toContain('Beta');
      expect(ratioMid).not.toContain('Alpha');
      const ratioHigh = read('books/highest-list-rating-ratio-100000-plus-ratings.html');
      expect(ratioHigh).toContain('100,000 or more cached Goodreads ratings');
      expect(ratioHigh).toContain('<table id="book-list-highest-list-rating-ratio-100000-plus-ratings-table" data-default-sort="listRatingRatio">');
      expect(ratioHigh).toContain('Alpha');
      expect(ratioHigh).not.toContain('Beta');
      const ratioPlus = read('books/highest-list-rating-ratio-1000-plus-ratings.html');
      expect(ratioPlus).toContain('1,000 or more cached Goodreads ratings');
      expect(ratioPlus).toContain('<table id="book-list-highest-list-rating-ratio-1000-plus-ratings-table" data-default-sort="listRatingRatio">');
      expect(ratioPlus).toContain('data-sort="listRatingRatio"');
      expect(ratioPlus).toContain('Beta');
      expect(ratioPlus).not.toContain('Gamma');

      const highestScore = read('books/highest-list-score.html');
      expect(highestScore).toContain('<table id="book-list-highest-list-score-table">');
      expect(highestScore).toContain('not a cross-list normalized ranking');
      expect(highestScore).toContain('data-book-id="10" data-list-id="100"');
      expect(highestScore).toContain('3,070');
      expect(highestScore).toContain('Big List');

      const highestShare = read('books/highest-vote-share.html');
      expect(highestShare).toContain('<table id="book-list-highest-vote-share-table">');
      expect(highestShare).toContain('shares do not sum to 100%');
      expect(highestShare).toContain('32.0%');
      expect(highestShare).toContain('4.0%');
      expect(highestShare.indexOf('Alpha')).toBeLessThan(highestShare.indexOf('Beta'));

      const votesVsRatings = read('books/votes-vs-ratings.html');
      expect(votesVsRatings).toContain('<table id="book-list-votes-vs-ratings-table" data-default-sort="lists">');
      expect(votesVsRatings).toContain('One row per book');
      expect(votesVsRatings).toContain('Votes are summed across those lists');
      expect(votesVsRatings).toContain('data-sort="ratings"');
      expect(votesVsRatings).toContain('data-ratings="100"');
      expect(votesVsRatings).toContain('data-lists="1"');
      expect(votesVsRatings).toContain('data-votes="101"');
      expect(votesVsRatings).not.toContain('data-list-id=');
      expect(votesVsRatings).toContain(`document.querySelector('table[id^="book-list-"]')`);

      const highRank = read('books/high-rank-on-popular-lists.html');
      expect(highRank).toContain('list(s) have metadata loaded with at least 1,000 books and 1,000 voters');
      expect(highRank).toContain('of those have fresh metadata and a tracked membership in the top 1%');
      expect(highRank).toContain('older scrapes cannot be reconstructed');
      expect(highRank).toContain('Click a column heading to sort.');
      expect(highRank).toContain(`document.querySelector('table[id^="book-list-"]')`);
      expect(highRank).toContain('data-default-sort');

      const mostLikes = read('lists/most-likes.html');
      expect(mostLikes).toContain('Based on 2 lists with likes data (of 3 lists).');
      expect(mostLikes).toContain('Big List');

      const earliest = read('lists/earliest-created.html');
      expect(earliest.indexOf('Big List')).toBeLessThan(earliest.indexOf('No Creator List'));

      const latest = read('lists/latest-created.html');
      expect(latest.indexOf('New List')).toBeLessThan(latest.indexOf('Big List'));

      const histograms = read('lists/histograms.html');
      expect(histograms).toContain(LIST_HISTOGRAMS_REPORT.title);
      for (const id of [
        'list-books-histogram', 'list-voters-histogram', 'list-likes-histogram',
        'list-creators-histogram', 'list-created-year-histogram',
      ]) {
        expect(histograms).toContain(`<table id="${id}">`);
      }
      expect(histograms).toContain('Distribution of 3 lists with metadata.');
      expect(histograms).toContain('<td>100-200</td><td class="num">1</td>');
      expect(histograms).toContain('<td class="num">2010</td><td class="num">1</td>');
      expect(histograms).toContain('<td class="num">2015</td><td class="num">1</td>');
      expect(histograms).toContain('<td class="num">2020</td><td class="num">1</td>');

      const updated = read('lists/most-recently-updated.html');
      expect(updated).toContain(LIST_UPDATED_REPORT.title);
      expect(updated).toContain('New and never-changed lists are excluded.');
      expect(updated).toContain('<table id="list-updated-table" data-default-sort="lastChanged">');
      expect(updated).toContain('Click a column heading to sort.');
      expect(updated).toContain('data-sort="numChanged"');
      expect(updated).toContain('data-sort="numBooks"');
      expect(updated).toContain('data-sort="numVoters"');
      expect(updated).toContain('data-sort="numLikes"');
      expect(updated).not.toContain('Created (raw)');
      expect(updated).not.toContain('First seen');
      expect(updated).not.toContain('Last seen');
      expect(updated).toContain('https://www.goodreads.com/list/show/100');
      expect(updated).toContain('https://www.goodreads.com/list/created/1');
      expect(updated).toContain('data-last-changed="2026-11-21T00:00:00.000Z" data-changes="2" data-books="500" data-voters="100" data-likes="20"');
      expect(updated.indexOf('Big List')).toBeLessThan(updated.indexOf('No Creator List'));
      expect(updated).not.toContain('>New List</a>');
      expect(updated).toContain(`querySelector('#list-updated-table')`);

      const mostChanges = read('lists/most-changes.html');
      expect(mostChanges).toContain(LIST_MOST_CHANGES_REPORT.title);
      expect(mostChanges).toContain('New and never-changed lists are excluded.');
      expect(mostChanges).toContain('<table id="list-most-changes-table" data-default-sort="numChanged">');
      expect(mostChanges).toContain('Click a column heading to sort.');
      expect(mostChanges).toContain('data-sort="lastChanged"');
      expect(mostChanges).toContain('data-sort="numBooks"');
      expect(mostChanges).toContain('ordered by number of changes');
      expect(mostChanges).toContain('https://www.goodreads.com/list/show/100');
      expect(mostChanges).toContain('data-last-changed="2026-11-21T00:00:00.000Z" data-changes="2" data-books="500" data-voters="100" data-likes="20"');
      expect(mostChanges.indexOf('Big List')).toBeLessThan(mostChanges.indexOf('No Creator List'));
      expect(mostChanges).not.toContain('>New List</a>');
      expect(mostChanges).toContain(`querySelector('#list-most-changes-table')`);

      const missing = read('lists/missing-from-sitemap.html');
      expect(missing).toContain(LIST_SITEMAP_GAP_REPORT.title);
      expect(missing).toContain('Against the 2026-11-21 sitemap');
      expect(missing).toContain('2 verified lists are missing overall.');
      expect(missing).toContain('This table shows 2 of at most 2,000 publishable lists');
      expect(missing).toContain('30 days');
      expect(missing).toContain('0 flaky lists are withheld');
      expect(missing).toContain('<table id="list-sitemap-gap-table" data-default-sort="lastSitemap">');
      expect(missing).toContain(`querySelector('#list-sitemap-gap-table')`);
      expect(missing).toContain('data-sort="lastVerified"');
      expect(missing).toContain('data-last-sitemap="2026-11-14"');
      expect(missing).toContain('data-last-sitemap=""');
      expect(missing).toContain('https://www.goodreads.com/list/show/100');
      expect(missing).toContain('Big List');
      expect(missing).toContain('New List');
      expect(missing).not.toContain('No Creator List');

      const creators = read(`${LIST_CREATOR_REPORT.id}.html`);
      expect(creators).toContain('Alice');
      expect(creators).toContain('https://www.goodreads.com/list/created/1');
      expect(creators).toContain('<td class="num">2</td>');
      expect(creators).toContain('Based on 2 list creators across 3 lists.');
      expect(creators).toContain('Ranked by lists created.');
      expect(creators).toContain('<td>deleted user</td>');
      expect(creators).toContain('data-creator-id="" data-lists="1"');
      expect(creators).not.toContain('list/created/deleted');
      expect(creators).toContain('<table id="list-creators" data-default-sort="lists">');
      expect(creators).toContain('data-sort="lists"');
      expect(creators).toContain('data-sort="books"');
      expect(creators).toContain('data-sort="voters"');
      expect(creators).toContain('data-sort="likes"');
      expect(creators).toContain("querySelector('#list-creators')");

      for (const report of [
        LIST_CREATOR_BOOKS_REPORT,
        LIST_CREATOR_LIKES_REPORT,
        LIST_CREATOR_VOTERS_REPORT,
      ]) {
        const related = read(`${report.id}.html`);
        expect(related, `${report.id} needs a unique intro`).toContain(
          `Ranked by ${LIST_CREATOR_RANKING_LABELS[report.sortBy]}.`,
        );
        expect(related, `${report.id} needs its own default sort`).toContain(
          `<table id="list-creators" data-default-sort="${report.sortBy}">`,
        );
        expect(related).toContain('Alice');
        expect(related).toContain('deleted user');
        expect(related.indexOf('Alice')).toBeLessThan(related.indexOf('deleted user'));
      }

      const genres = read('genres/books-and-ratings.html');
      expect(genres).toContain(GENRE_STATS_REPORT.title);
      expect(genres).toContain('Based on 2 genres across 1 works with at least 1,000 ratings.');
      expect(genres).toContain('data-genre="Fiction" data-books="1" data-points="10" data-ratings="150000" data-weighted-ratings="1500000"');
      expect(genres).toContain('data-genre="Romance" data-books="1" data-points="9" data-ratings="150000" data-weighted-ratings="1350000"');
      expect(genres).toContain('https://www.goodreads.com/shelf/show/fiction');
      expect(genres).toContain('https://www.goodreads.com/genres/romance');
      expect(genres).toContain("querySelector('#genre-stats')");
      expect(genres).not.toContain('https://www.goodreads.com/shelf/show/fantasy');

      const genreByYear = read('genres/by-year.html');
      expect(genreByYear).toContain(GENRE_BY_YEAR_REPORT.title);
      expect(genreByYear).toContain('The year list is derived from the data, not fixed.');
      // The fixture's only English work has no published year, so no year qualifies.
      expect(genreByYear).toContain('No genre-year data matched this report.');

      const similarityTags = read('genres/similarity-tags.html');
      expect(similarityTags).toContain(GENRE_SIMILARITY_TAGS_REPORT.title);
      expect(similarityTags).toContain('https://www.goodreads.com/genres/fantasy');
      expect(similarityTags).toContain('https://www.goodreads.com/shelf/show/fantasy');
      expect(similarityTags).toContain('https://www.goodreads.com/shelf/show/mythic-fantasy');
      expect(similarityTags).toContain('<th>Similarity tags</th>');
      expect(similarityTags).toContain('n/a</span>');

      const year2024 = read('year/2024.html');
      expect(year2024).toContain('https://www.goodreads.com/book/show/20');
      expect(year2024).toContain('https://www.goodreads.com/author/show/1');
      expect(year2024).toContain('rel="noopener noreferrer">Author YC</a>');
      expect(year2024).toContain('<td>Author YA</td>');
      expect(year2024.indexOf('Year C')).toBeLessThan(year2024.indexOf('Year A'));
      expect(year2024.indexOf('Year A')).toBeLessThan(year2024.indexOf('Year B'));
      expect(year2024).not.toContain('Year Bad');
      expect(year2024).not.toContain('Year Low Ratings');
      expect(year2024).not.toContain('Year Old');
      expect(year2024).toContain('4.90');
      expect(year2024).toContain('9,000');

      const year2026 = read('year/2026.html');
      expect(year2026).toContain('No books matched');

      const firstChar = read('titles/first-char.html');
      expect(firstChar).toContain('characters with at least 1,000 books');
      expect(firstChar).not.toContain('<td>A</td>');

      const firstWord = read('titles/first-word.html');
      expect(firstWord).toContain('Top 4 first words across 9 books.');
      expect(firstWord.indexOf('year') < firstWord.indexOf('alpha')).toBe(true);
      expect(firstWord).toContain('<a href="https://www.goodreads.com/list/tag/alpha" target="_blank" rel="noopener noreferrer">alpha</a>');
      expect(firstWord).toContain('<td>year</td>');

      const topTags = read('tags/top-tags.html');
      expect(topTags).toContain('<title>Top 1000 Tags');
      expect(topTags).toContain('id="top-tags-table"');
      expect(topTags).toContain('data-default-sort="rank"');
      expect(topTags.indexOf('to-read')).toBeLessThan(topTags.indexOf('romance'));
      expect(topTags).toContain('3,186,489,228');
      expect(topTags).toContain('https://www.goodreads.com/shelf/show/to-read');
      expect(topTags).toContain('https://www.goodreads.com/list/tag/romance');
      expect(topTags).toContain('https://www.goodreads.com/genres/fantasy');
      expect(topTags).not.toContain('https://www.goodreads.com/list/tag/to-read');

      const tagCoverage = read('tags/coverage.html');
      expect(tagCoverage).toContain('<title>Tag Coverage');
      expect(tagCoverage).toContain('<th class="num">Coverage %</th>');
      expect(tagCoverage).toContain('https://www.goodreads.com/shelf/show/romance');
      expect(tagCoverage).toContain('100.0%');

      const tagRomance = read('tags/romance.html');
      expect(tagRomance).toContain('https://www.goodreads.com/list/tag/romance');
      expect(tagRomance).toContain('https://www.goodreads.com/shelf/show/romance');
      expect(tagRomance).toContain('id="tag-books-table"');
      expect(tagRomance).toContain('data-default-sort="ratings"');
      expect(tagRomance).toContain('data-sort="avgRating"');
      expect(tagRomance).toContain('data-sort="shelved"');
      expect(tagRomance).toContain("querySelector('#tag-books-table')");
      expect(tagRomance.indexOf('Alpha')).toBeLessThan(tagRomance.indexOf('Beta'));
      expect(tagRomance).toContain('150,000');
      expect(tagRomance).toContain('4.50');
      expect(tagRomance).toContain('data-shelved="500"');
      expect(tagRomance).toContain('>Shelved <span class="sort-arrow"');
      expect(tagRomance).not.toContain('# tags');

      const tagRomanceByCount = read('tags/romance-by-tag-count.html');
      expect(tagRomanceByCount).toContain('by shelf count for the tag');
      expect(tagRomanceByCount).toContain('data-default-sort="shelved"');
      expect(tagRomanceByCount.indexOf('Alpha')).toBeLessThan(tagRomanceByCount.indexOf('Gamma'));
      expect(tagRomanceByCount.indexOf('Gamma')).toBeLessThan(tagRomanceByCount.indexOf('Beta'));

      const tagFantasy = read('tags/fantasy.html');
      expect(tagFantasy).toContain('Alpha');
      expect(tagFantasy).toContain('shelf/show/fantasy');
      expect(read('tags/graphic-novels.html')).toContain('No books matched');
      expect(read('tags/science-fiction.html')).toContain('No books matched');

      for (const report of TAG_BOOK_REPORTS) {
        const html = read(`${report.id}.html`);
        expect(html).toContain(`<title>${report.title}`);
        expect(html).toContain(
          report.ranking === 'tagCount' ? 'by shelf count for the tag' : 'by number of ratings',
        );
        expect(html).toContain(`https://www.goodreads.com/list/tag/${encodeURIComponent(report.tag)}`);
        expect(html).toContain(`https://www.goodreads.com/shelf/show/${encodeURIComponent(report.tag)}`);
        if (html.includes('id="tag-books-table"')) {
          expect(html).toContain(`data-default-sort="${report.ranking === 'tagCount' ? 'shelved' : 'ratings'}"`);
        }
      }

      const listTags = read('lists/top-list-tags.html');
      expect(listTags).toContain(
        'The local cache knows about 3 distinct list tags from the unified list_tags xref. This table shows the top 3 by number of lists.',
      );
      expect(listTags).toContain('https://www.goodreads.com/list/tag/horror');
      expect(listTags).toContain('https://www.goodreads.com/list/tag/romance');
      expect(listTags.indexOf('>horror</a></td>')).toBeLessThan(listTags.indexOf('>romance</a></td>'));
      expect(listTags).toContain('>horror</a></td><td class="num">2</td>');

      const perField = read('per-field.html');
      expect(perField).toContain('<h2>books</h2>');
      expect(perField).toContain('<h2>book_page</h2>');
      expect(perField).toContain('<h2>shelf_tag_directory</h2>');
      expect(perField).toContain('<h2>work_tag_books</h2>');
      expect(perField).toContain('<h2>author_slugs</h2>');
      expect(perField).toContain('<td>author_id</td>');
      expect(perField).toContain('<td>publisher</td>');
      expect(perField).toContain('<td>ratings_skewness</td>');
      expect(perField).toContain('<td>is_work_rep</td>');
      expect(perField).toContain('100.0%');

      const ratingsHistogram = read('ratings-histogram.html');
      expect(ratingsHistogram).toContain('id="ratings-histogram"');
      expect(ratingsHistogram).toContain('<th rowspan="2">Rating bracket</th>');
      expect(ratingsHistogram).toContain('>WORK+FIELD</th>');
      expect(ratingsHistogram).toContain('th.group-start, td.group-start { border-left:2px solid #cbd0d8; }');
      expect(ratingsHistogram).toContain(
        '<tr class="total"><td>Total</td><td class="num">9</td><td class="num">9</td><td class="num group-start">2</td><td class="num">2</td><td class="num group-start">1</td><td class="num">1</td><td class="num group-start">2</td><td class="num">2</td><td class="num group-start">1</td><td class="num">1</td></tr>',
      );

      const booksAdded = read('books-added.html');
      expect(booksAdded).toContain('id="books-added"');
      expect(booksAdded).toContain('Total books in DB:');

      const authorsAdded = read('authors-added.html');
      expect(authorsAdded).toContain('id="authors-added"');
      expect(authorsAdded).toContain('Total authors in DB:');

      // A second publish with unchanged data must not rewrite pages: that keeps
      // the Last generated stamp and file mtime stable so the uploader skips it.
      const firstIndex = read('index.html');
      const firstSitemap = read('sitemap.xml');
      const firstIndexMtime = fs.statSync(path.join(out, 'index.html')).mtimeMs;
      const firstHtaccessMtime = fs.statSync(path.join(out, '.htaccess')).mtimeMs;
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      let loggedLines: string[] = [];
      try {
        await runPublishSite(publishOptions);
      } finally {
        loggedLines = logSpy.mock.calls.map((args) => args.join(' ').trim());
        logSpy.mockRestore();
      }
      expect(loggedLines).toContain('about.html');
      expect(loggedLines).toContain('creator.html');
      expect(loggedLines).toContain('author/top-authors-by-ratings.html');
      expect(loggedLines).toContain('sitemap.xml');
      expect(loggedLines.some((line) => /^Unchanged \(\d+\):$/.test(line))).toBe(true);
      expect(read('index.html')).toBe(firstIndex);
      expect(read('sitemap.xml')).toBe(firstSitemap);
      expect(fs.statSync(path.join(out, 'index.html')).mtimeMs).toBe(firstIndexMtime);
      expect(fs.statSync(path.join(out, '.htaccess')).mtimeMs).toBe(firstHtaccessMtime);

      // A crawler advancing only a sidebar counter must not rewrite pages whose
      // own content is unchanged. The counters live in stats.js, so about.html
      // and creator.html stay byte-identical while the counter file updates.
      const firstStatsScript = read('stats.js');
      const firstAbout = read('about.html');
      const firstCreator = read('creator.html');
      const aboutMtime = fs.statSync(path.join(out, 'about.html')).mtimeMs;
      const creatorMtime = fs.statSync(path.join(out, 'creator.html')).mtimeMs;
      db.prepare(
        'INSERT INTO authors (id, name, slug, last_seen, average_rating, num_ratings, first_seen) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run('4', 'Dave', 'dave', '2026-11-11T00:00:00.000Z', 4.2, 200, '2026-11-11T00:00:00.000Z');
      const authorCountAfter = collectNavStats().find((stat) => stat.label === 'author_id')?.value;
      expect(authorCountAfter).not.toBe(navStats.find((stat) => stat.label === 'author_id')?.value);
      await runPublishSite(publishOptions);
      expect(read('stats.js')).not.toBe(firstStatsScript);
      expect(read('stats.js')).toContain(`"author_id":"${authorCountAfter}"`);
      expect(read('about.html')).toBe(firstAbout);
      expect(read('creator.html')).toBe(firstCreator);
      expect(fs.statSync(path.join(out, 'about.html')).mtimeMs).toBe(aboutMtime);
      expect(fs.statSync(path.join(out, 'creator.html')).mtimeMs).toBe(creatorMtime);
      // The home page prints the author count in its overview prose, so it does
      // change and is allowed to rewrite.
      expect(read('index.html')).not.toBe(firstIndex);
    } finally {
      fs.rmSync(out, { recursive: true, force: true });
      db.prepare('DELETE FROM book_page WHERE book_id IN (?, ?)').run('10', '12');
      db.prepare('DELETE FROM books WHERE id IN (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(
        '10',
        '11',
        '12',
        '20',
        '21',
        '22',
        '23',
        '24',
        '25',
      );
      db.prepare('DELETE FROM authors WHERE id IN (?, ?, ?, ?, ?)').run('1', '2', '3', '4', '5');
      db.prepare("DELETE FROM list_books WHERE list_id IN ('100', '200', '300')").run();
      db.prepare('DELETE FROM list_check_events WHERE list_id IN (?, ?, ?)').run('100', '200', '300');
      db.prepare('DELETE FROM list_checks WHERE list_id IN (?, ?, ?)').run('100', '200', '300');
      db.prepare('DELETE FROM list_sitemap_lists WHERE list_id IN (?, ?, ?)').run('100', '200', '300');
      db.prepare("DELETE FROM list_sitemap_snapshots WHERE snapshot_date = '2026-11-21'").run();
      db.prepare('DELETE FROM list_meta WHERE list_id IN (?, ?, ?)').run('100', '200', '300');
      db.prepare('DELETE FROM list_scrapes WHERE list_id IN (?, ?, ?)').run('100', '200', '300');
      db.prepare('DELETE FROM list_tags WHERE list_id IN (?, ?, ?)').run('100', '200', '300');
      db.prepare("DELETE FROM tag_books WHERE tag_name IN ('romance', 'fantasy')").run();
      db.prepare("DELETE FROM shelf_tag_directory WHERE tag_name IN ('to-read', 'romance', 'fantasy')").run();
      db.prepare("DELETE FROM genres WHERE name = 'fantasy'").run();
      db.prepare("DELETE FROM genre_tag_xref WHERE genre_name = 'fantasy'").run();
    }
  });

  it('dedupes Highest Rated by Year to one edition per work', () => {
    const db = getDb();
    const insert = db.prepare(
      'INSERT INTO books (id, title, author, author_id, ratings, avg_rating, published, is_bad, work_id, last_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const stamp = '2026-11-11T00:00:00.000Z';
    // Same work_id: the higher-ratings edition survives.
    insert.run('30', 'Shared Work', 'Author S', '7', 5000, 4.9, '2023', 0, 'W9', stamp);
    insert.run('31', 'Shared Work', 'Author S', '7', 9000, 4.8, '2023', 0, 'W9', stamp);
    // Same work_id and ratings: lower numeric id wins.
    insert.run('32', 'Tie Work', 'Author T', '8', 6000, 4.7, '2023', 0, 'W8', stamp);
    insert.run('33', 'Tie Work', 'Author T', '8', 6000, 4.7, '2023', 0, 'W8', stamp);
    // No work_id: normalized title + author collapses editions.
    insert.run('40', 'No Work Edition', 'Author N', '9', 4000, 4.6, '2023', 0, null, stamp);
    insert.run('41', 'No Work Edition', 'Author N', '9', 7000, 4.5, '2023', 0, null, stamp);
    // Same title but a different author is a different work.
    insert.run('42', 'No Work Edition', 'Author O', '10', 3000, 4.4, '2023', 0, null, stamp);

    try {
      const yearHeaps = new Map<number, YearBook[]>();
      const highestRatedYearCounts = new Map<number, number>();
      const publicationYearTallies = new Map<
        string,
        { bookId: number; hasWorkId: number; works: number }
      >();
      scanBooks(
        createAccumulators(),
        10,
        yearHeaps,
        highestRatedYearCounts,
        publicationYearTallies,
      );
      const ids = (yearHeaps.get(2023) ?? []).map((book) => book.id).sort();
      expect(ids).toEqual(['31', '32', '41', '42']);
      expect(highestRatedYearCounts.get(2023)).toBe(4);
      expect(publicationYearTallies.get('2023')).toEqual({ bookId: 7, hasWorkId: 4, works: 0 });
      expect((yearHeaps.get(2023) ?? []).find((book) => book.id === '31')?.authorId).toBe('7');
    } finally {
      db.prepare('DELETE FROM books WHERE id IN (?, ?, ?, ?, ?, ?, ?)').run(
        '30',
        '31',
        '32',
        '33',
        '40',
        '41',
        '42',
      );
    }
  });

  it('builds Top Rated by Year heaps from English works by ratings, with no minimum', () => {
    const db = getDb();
    const insertBook = db.prepare(
      'INSERT INTO books (id, title, author, author_id, ratings, avg_rating, published, work_id, last_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const insertPage = db.prepare('INSERT INTO book_page (book_id, language, scraped_at) VALUES (?, ?, ?)');
    const stamp = '2026-11-19T00:00:00.000Z';
    // id, title, author, authorId, ratings, avg, year, workId, language
    const rows: [string, string, string, string, number, number, string, string, string][] = [
      ['88001', 'Shared Work', 'Author S', '1', 9000, 3.5, '2024', 'W880', 'English'],
      ['88002', 'Shared Work', 'Author S', '1', 12000, 3.4, '2024', 'W880', 'English'],
      ['88003', 'Low Ratings', 'Author L', '2', 250, 4.9, '2024', 'W881', 'English'],
      ['88004', 'French Book', 'Author F', '3', 999999, 4.8, '2024', 'W882', 'French'],
      ['88005', 'Nineties', 'Author N', '4', 4000, 4.2, '1990', 'W883', 'English'],
      ['88006', 'Eighties', 'Author O', '5', 8000, 4.2, '1980', 'W884', 'English'],
      ['88009', 'Too Old', 'Author R', '9', 8000, 4.2, '1979', 'W889', 'English'],
      ['88007', 'Too New', 'Author P', '6', 8000, 4.2, '2028', 'W885', 'English'],
      ['88008', 'Future English', 'Author Q', '7', 300, 4.0, '2027', 'W886', 'English'],
      ['88010', 'Duplicate Work', 'Author D', '8', 11000, 4.1, '2024', 'W887', 'English'],
      ['88011', 'Duplicate Work', 'Author D', '8', 11000, 4.1, '2024', 'W888', 'English'],
    ];
    const ids = rows.map((row) => row[0]);
    try {
      for (const [id, title, author, authorId, ratings, avg, year, workId, language] of rows) {
        insertBook.run(id, title, author, authorId, ratings, avg, year, workId, stamp);
        insertPage.run(id, language, stamp);
      }
      const heaps = new Map<number, YearBook[]>();
      const counts = new Map<number, number>();
      const englishPublicationYearCounts = new Map<string, number>();
      scanEnglishWorks(createAccumulators(), 10, heaps, counts, englishPublicationYearCounts);
      const ranked2024 = [...(heaps.get(2024) ?? [])].sort(
        (a, b) => b.ratings - a.ratings || Number(a.id) - Number(b.id),
      );
      expect(ranked2024.map((book) => book.id)).toEqual(['88002', '88010', '88003']);
      expect((heaps.get(1990) ?? []).map((book) => book.id)).toEqual(['88005']);
      expect((heaps.get(1980) ?? []).map((book) => book.id)).toEqual(['88006']);
      expect((heaps.get(1979) ?? []).map((book) => book.id)).toEqual(['88009']);
      expect((heaps.get(2027) ?? []).map((book) => book.id)).toEqual(['88008']);
      // One candidate each for W880/W881/W887 after the shared-work and
      // normalized-title dedupe; the duplicate W888 is not counted.
      expect(counts.get(2024)).toBe(3);
      expect(counts.get(1990)).toBe(1);
      expect(counts.get(1980)).toBe(1);
      expect(counts.get(1979)).toBe(1);
      expect(counts.get(2027)).toBe(1);
      // Publication-year tallies use the deduped rows before the report year
      // filter, so out-of-range published strings still appear.
      expect(englishPublicationYearCounts.get('2024')).toBe(3);
      expect(englishPublicationYearCounts.get('1979')).toBe(1);
      expect(englishPublicationYearCounts.get('2028')).toBe(1);
      expect(heaps.has(1979)).toBe(true);
      expect(heaps.has(2028)).toBe(false);
      expect(heaps.get(2024)?.find((book) => book.id === '88002')?.ratings).toBe(12000);
    } finally {
      const holes = ids.map(() => '?').join(', ');
      db.prepare(`DELETE FROM book_page WHERE book_id IN (${holes})`).run(...ids);
      db.prepare(`DELETE FROM books WHERE id IN (${holes})`).run(...ids);
    }
  });
});
