import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import chalk from 'chalk';
import { iterateAuthors, loadShelfTagDirectory, streamRows, type ShelfTagDirectoryRow } from './storage.ts';
import { getDb } from './db.ts';
import { selectAuthors, type SelectedAuthor } from './authorTopStats.ts';
import { computePublisherCatalog, loadPublisherRows, type RankedPublisher } from './publisherCatalog.ts';
import { getYear, stripTitleSuffix } from './utils.ts';
import { extractFirstWord } from './titleFirstWordHistogram.ts';
import { buildRatingBuckets, loadCoverageCounts, type CoverageCounts, type RatingBucket } from './summaryHistogram.ts';
import { loadBooksAddedBuckets, type BooksAddedSummary } from './booksAddedHistogram.ts';
import { loadBookPagesAddedBuckets, type BookPagesAddedSummary } from './bookPagesAddedHistogram.ts';
import { loadAuthorArrivalBuckets, type AuthorArrivalSummary } from './authorArrivalHistogram.ts';
import { computeAuthorIdYearBoundaries } from './authorIdYearBoundaries.ts';
import { loadAuthorTopBookHistogram, type AuthorTopBookHistogramData } from './authorTopBookHistogram.ts';
import { loadTagFirstPagePicks, TAG_FIRST_PAGE_LIMIT, type TagFirstPagePickRow } from './tagFirstPagePicks.ts';
import {
  computeTagCoverage,
  loadTagCoverageRatings,
  streamTagBookRows,
  type TagCoverageRow,
} from './tagCoverage.ts';
import { rankPairings } from './genrePairings.ts';
import {
  aggregateGenreStats,
  aggregateGenreStatsByYear,
  countEnglishWorksByYear,
  loadWorksWithGenres,
  sortGenreStats,
  type GenreSortField,
  type GenreStatRow,
  type GenreYearRow,
} from './genreStats.ts';
import { loadAboutMarkdown, loadCreatorMarkdown, renderAboutPage } from './aboutPage.ts';
import { renderReportNote, reportNoteDescription } from './reportNotes.ts';
import {
  CREATOR_REPORTS,
  PERSONAL_UNREVIEWED_MOST_LISTS_REPORT,
  YEAR_IN_BOOKS_YEAR,
  creatorReportsAvailable,
  filterUnreviewedBooks,
  loadPersonalReviewFilter,
  renderLifeInBooksReport,
  renderPersonalListExclusionIntro,
  renderYearInBooksReport,
  type PersonalReviewFilter,
  type YearInBooksRunner,
} from './creatorReports.ts';

// Static HTML publishing: render DB reports to a local directory of plain
// files. See PLAN-static-publish.md for the full spec. Pages are built in
// memory first and then written one at a time via writeFileAtomic(), so a
// regeneration never takes the site down and never leaves a half-written file.

export type AuthorReportField =
  | 'numRatings'
  | 'numReviews'
  | 'numShelves'
  | 'catalogPages'
  | 'averageRating';

export interface AuthorReport {
  // Path id relative to the output root, e.g. 'author/top-authors-by-ratings'.
  id: string;
  title: string;
  sortBy: AuthorReportField;
  minRatings: number;
  // Defaults to 'desc'. Bottom reports sort ascending by the metric.
  direction?: 'asc' | 'desc';
}

export const AUTHOR_REPORTS: AuthorReport[] = [
  { id: 'author/top-authors-by-ratings', title: 'Top Authors by Ratings', sortBy: 'numRatings', minRatings: 0 },
  { id: 'author/top-authors-by-reviews', title: 'Top Authors by Reviews', sortBy: 'numReviews', minRatings: 0 },
  { id: 'author/top-authors-by-shelves', title: 'Top Authors by Shelves', sortBy: 'numShelves', minRatings: 0 },
  { id: 'author/top-authors-by-catalog-pages', title: 'Top Authors by Catalog Pages', sortBy: 'catalogPages', minRatings: 0 },
  { id: 'author/top-authors-by-avg-rating-min-100k', title: 'Top Authors by Avg Rating (min 100k ratings)', sortBy: 'averageRating', minRatings: 100000 },
  { id: 'author/top-authors-by-avg-rating-min-10k', title: 'Top Authors by Avg Rating (min 10k ratings)', sortBy: 'averageRating', minRatings: 10000 },
  { id: 'author/top-authors-by-avg-rating-min-1k', title: 'Top Authors by Avg Rating (min 1k ratings)', sortBy: 'averageRating', minRatings: 1000 },
  {
    id: 'author/bottom-authors-by-avg-rating-min-10k',
    title: 'Bottom Authors by Avg Rating (min 10k ratings)',
    sortBy: 'averageRating',
    minRatings: 10000,
    direction: 'asc',
  },
  {
    id: 'author/bottom-authors-by-avg-rating-min-1k',
    title: 'Bottom Authors by Avg Rating (min 1k ratings)',
    sortBy: 'averageRating',
    minRatings: 1000,
    direction: 'asc',
  },
];

export const AUTHOR_TOP_BOOK_HISTOGRAM_REPORT = {
  id: 'author/top-book-ratings-histogram',
  title: 'Author Top-Book Ratings Histogram',
  navLabel: 'Top-Book Ratings Histogram',
} as const;

export const PUBLISH_SECTIONS = [
  'meta',
  'creator',
  'authors',
  'core-books',
  'publishers',
  'genres',
  'lists',
  'list-books',
  'tags',
  'coverage',
  'added',
  'sitemap',
] as const;

export type PublishSection = (typeof PUBLISH_SECTIONS)[number];

export function parsePublishSections(value: string | string[] | undefined): PublishSection[] {
  if (value === undefined) return [];
  const raw = Array.isArray(value) ? value : value.split(',');
  const out: PublishSection[] = [];
  for (const part of raw) {
    const name = part.trim().toLowerCase();
    if (!name) continue;
    if (!(PUBLISH_SECTIONS as readonly string[]).includes(name)) {
      throw new Error(`Unknown publish section "${part}". Valid sections: ${PUBLISH_SECTIONS.join(', ')}`);
    }
    out.push(name as PublishSection);
  }
  return [...new Set(out)];
}

export function resolvePublishSections(options: Pick<PublishOptions, 'only' | 'skip'>): Set<PublishSection> {
  const only = parsePublishSections(options.only);
  const skip = parsePublishSections(options.skip);
  const enabled = new Set<PublishSection>(only.length > 0 ? only : PUBLISH_SECTIONS);
  for (const name of skip) enabled.delete(name);
  return enabled;
}

export interface PublishOptions {
  out?: string;
  limit?: string;
  // Absolute public URL of the published site root. Used for canonical tags and
  // sitemap.xml; may also be set via GOODREADS_SITE_BASE_URL.
  siteBaseUrl?: string;
  // Comma-separated section names to generate. Default: all sections.
  // Valid: meta,creator,authors,core-books,publishers,genres,lists,list-books,tags,coverage,added
  only?: string | string[];
  // Comma-separated section names to skip.
  skip?: string | string[];
  // Injectable in tests so publishing never needs a live Goodreads request.
  yearInBooksRunner?: YearInBooksRunner;
  // Injectable so the personal filtered report can be tested with a fixed set
  // of reviewed book ids instead of the local library cache.
  reviewedFilter?: PersonalReviewFilter;
}

export const DEFAULT_REPORT_LIMIT = 1_000;
export const DEFAULT_SITE_BASE_URL = 'https://philmcrew.com/goodreads_zeitgeist';

export function resolvePositiveLimit(value: string | undefined, fallback: number): number {
  const parsed = typeof value === 'string' ? parseInt(value, 10) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export const ABOUT_REPORT = {
  id: 'overall/about',
  title: 'About this project',
  navLabel: 'About this project',
  href: 'about.html',
} as const;

export const CREATOR_REPORT = {
  id: 'overall/creator',
  title: 'About the Creator',
  navLabel: 'About the Creator',
  href: 'creator.html',
} as const;

export interface NavItem {
  id: string;
  label: string;
  href: string;
  // Full label for compact links; shown on hover.
  title?: string;
}

export interface NavGroup {
  label?: string;
  items: NavItem[];
}

export interface NavSection {
  label: string;
  items: NavItem[];
  groups?: NavGroup[];
  // Renders an <hr> before the section; used to park the broad identity
  // scopes at the bottom of the sidebar.
  dividerBefore?: boolean;
  // Year sections render as wrapping inline links instead of a long <ul>.
  compact?: boolean;
}

const AUTHOR_FIELDS: { field: AuthorReportField; label: string }[] = [
  { field: 'numRatings', label: 'Ratings' },
  { field: 'numReviews', label: 'Reviews' },
  { field: 'numShelves', label: 'Shelves' },
  { field: 'catalogPages', label: 'Catalog pages' },
  { field: 'averageRating', label: 'Avg rating' },
];

// data-sort values are AuthorReportField names; row data-* attributes are
// lowercase so the client script can read them generically.
export const AUTHOR_SORT_ATTRIBUTES: Record<AuthorReportField, string> = {
  numRatings: 'num-ratings',
  numReviews: 'num-reviews',
  numShelves: 'num-shelves',
  catalogPages: 'catalog-pages',
  averageRating: 'avg-rating',
};

// ---------------------------------------------------------------------------
// Book sections: Book ID (all books), Work ID (books with a work_id), Works
// (one representative edition per work).
// ---------------------------------------------------------------------------

export type BookScopeId = 'book-id' | 'work-id' | 'works' | 'works-en';

export interface BookScope {
  id: BookScopeId;
  label: string;
}

export const BOOK_SCOPES: BookScope[] = [
  { id: 'book-id', label: 'Book ID' },
  { id: 'work-id', label: 'Work ID' },
  { id: 'works', label: 'Works' },
  { id: 'works-en', label: 'Works (English)' },
];

export type BookMetricId = 'ratings' | 'reviews' | 'currently-reading' | 'to-read' | 'edition-count';

export interface Bucket {
  label: string;
  min: number;
  max: number;
}

export interface BookMetric {
  id: BookMetricId;
  label: string;
  navLabel: string;
  source: 'books' | 'book_page';
  column: string;
  buckets: Bucket[];
}

const COUNT_BUCKETS: Bucket[] = [
  { label: '0', min: 0, max: 0 },
  { label: '1–9', min: 1, max: 9 },
  { label: '10–99', min: 10, max: 99 },
  { label: '100–999', min: 100, max: 999 },
  { label: '1,000–9,999', min: 1000, max: 9999 },
  { label: '10,000–99,999', min: 10000, max: 99999 },
  { label: '100,000–999,999', min: 100000, max: 999999 },
  { label: '1,000,000+', min: 1000000, max: Number.POSITIVE_INFINITY },
];

const EDITION_BUCKETS: Bucket[] = [
  { label: '0', min: 0, max: 0 },
  { label: '1', min: 1, max: 1 },
  { label: '2', min: 2, max: 2 },
  { label: '3–5', min: 3, max: 5 },
  { label: '6–10', min: 6, max: 10 },
  { label: '11–20', min: 11, max: 20 },
  { label: '21–50', min: 21, max: 50 },
  { label: '51+', min: 51, max: Number.POSITIVE_INFINITY },
];

export const BOOK_METRICS: BookMetric[] = [
  { id: 'ratings', label: 'Ratings', navLabel: 'Top by Ratings', source: 'books', column: 'ratings', buckets: COUNT_BUCKETS },
  { id: 'reviews', label: 'Reviews', navLabel: 'Top by Reviews', source: 'book_page', column: 'reviews_count', buckets: COUNT_BUCKETS },
  { id: 'currently-reading', label: 'Currently reading', navLabel: 'Top by Currently Reading', source: 'book_page', column: 'currently_reading', buckets: COUNT_BUCKETS },
  { id: 'to-read', label: 'To read', navLabel: 'Top by To Read', source: 'book_page', column: 'to_read', buckets: COUNT_BUCKETS },
  { id: 'edition-count', label: 'Editions', navLabel: 'Top by Edition Count', source: 'book_page', column: 'editions_count', buckets: EDITION_BUCKETS },
];

export type DerivedReportId =
  | 'highest-skewness-min-100k'
  | 'highest-skewness-min-10k'
  | 'lowest-skewness-min-100k'
  | 'lowest-skewness-min-10k'
  | 'highest-variance-min-100k'
  | 'highest-variance-min-10k'
  | 'lowest-variance-min-100k'
  | 'lowest-variance-min-10k'
  | 'highest-kurtosis-min-100k'
  | 'highest-kurtosis-min-10k'
  | 'lowest-kurtosis-min-100k'
  | 'lowest-kurtosis-min-10k'
  | 'highest-review-ratio-min-10k'
  | 'highest-review-ratio-min-1k'
  | 'highest-review-ratio-min-100'
  | 'highest-avg-rating-min-100k'
  | 'highest-avg-rating-min-10k'
  | 'highest-avg-rating-min-1k'
  | 'highest-avg-rating-min-100'
  | 'lowest-avg-rating-min-10k'
  | 'lowest-avg-rating-min-1k'
  | 'lowest-avg-rating-min-100';

export type DerivedReportKind = 'skewness' | 'variance' | 'kurtosis' | 'review-ratio' | 'avg-rating';

export interface DerivedReport {
  id: DerivedReportId;
  title: string;
  navLabel: string;
  kind: DerivedReportKind;
  dataLabel: string;
  valueLabel: string;
  minRatings: number;
  direction: 'asc' | 'desc';
}

// Top-N tables over the book_page.ratings_dist derived columns (plus the
// reviews/ratings ratio). These have no histogram: continuous stats do not fit
// the count-bucket scheme.
export const DERIVED_REPORTS: DerivedReport[] = [
  {
    id: 'highest-skewness-min-100k',
    title: 'Highest Skewness (min 100k ratings)',
    navLabel: 'Highest Skewness (min 100k)',
    kind: 'skewness',
    dataLabel: 'skewness',
    valueLabel: 'Skewness',
    minRatings: 100000,
    direction: 'desc',
  },
  {
    id: 'highest-skewness-min-10k',
    title: 'Highest Skewness (min 10k ratings)',
    navLabel: 'Highest Skewness (min 10k)',
    kind: 'skewness',
    dataLabel: 'skewness',
    valueLabel: 'Skewness',
    minRatings: 10000,
    direction: 'desc',
  },
  {
    id: 'lowest-skewness-min-100k',
    title: 'Lowest Skewness (min 100k ratings)',
    navLabel: 'Lowest Skewness (min 100k)',
    kind: 'skewness',
    dataLabel: 'skewness',
    valueLabel: 'Skewness',
    minRatings: 100000,
    direction: 'asc',
  },
  {
    id: 'lowest-skewness-min-10k',
    title: 'Lowest Skewness (min 10k ratings)',
    navLabel: 'Lowest Skewness (min 10k)',
    kind: 'skewness',
    dataLabel: 'skewness',
    valueLabel: 'Skewness',
    minRatings: 10000,
    direction: 'asc',
  },
  {
    id: 'highest-variance-min-100k',
    title: 'Highest Variance (min 100k ratings)',
    navLabel: 'Highest Variance (min 100k)',
    kind: 'variance',
    dataLabel: 'variance',
    valueLabel: 'Variance',
    minRatings: 100000,
    direction: 'desc',
  },
  {
    id: 'highest-variance-min-10k',
    title: 'Highest Variance (min 10k ratings)',
    navLabel: 'Highest Variance (min 10k)',
    kind: 'variance',
    dataLabel: 'variance',
    valueLabel: 'Variance',
    minRatings: 10000,
    direction: 'desc',
  },
  {
    id: 'lowest-variance-min-100k',
    title: 'Lowest Variance (min 100k ratings)',
    navLabel: 'Lowest Variance (min 100k)',
    kind: 'variance',
    dataLabel: 'variance',
    valueLabel: 'Variance',
    minRatings: 100000,
    direction: 'asc',
  },
  {
    id: 'lowest-variance-min-10k',
    title: 'Lowest Variance (min 10k ratings)',
    navLabel: 'Lowest Variance (min 10k)',
    kind: 'variance',
    dataLabel: 'variance',
    valueLabel: 'Variance',
    minRatings: 10000,
    direction: 'asc',
  },
  {
    id: 'highest-kurtosis-min-100k',
    title: 'Highest Kurtosis (min 100k ratings)',
    navLabel: 'Highest Kurtosis (min 100k)',
    kind: 'kurtosis',
    dataLabel: 'kurtosis',
    valueLabel: 'Kurtosis',
    minRatings: 100000,
    direction: 'desc',
  },
  {
    id: 'highest-kurtosis-min-10k',
    title: 'Highest Kurtosis (min 10k ratings)',
    navLabel: 'Highest Kurtosis (min 10k)',
    kind: 'kurtosis',
    dataLabel: 'kurtosis',
    valueLabel: 'Kurtosis',
    minRatings: 10000,
    direction: 'desc',
  },
  {
    id: 'lowest-kurtosis-min-100k',
    title: 'Lowest Kurtosis (min 100k ratings)',
    navLabel: 'Lowest Kurtosis (min 100k)',
    kind: 'kurtosis',
    dataLabel: 'kurtosis',
    valueLabel: 'Kurtosis',
    minRatings: 100000,
    direction: 'asc',
  },
  {
    id: 'lowest-kurtosis-min-10k',
    title: 'Lowest Kurtosis (min 10k ratings)',
    navLabel: 'Lowest Kurtosis (min 10k)',
    kind: 'kurtosis',
    dataLabel: 'kurtosis',
    valueLabel: 'Kurtosis',
    minRatings: 10000,
    direction: 'asc',
  },
  {
    id: 'highest-review-ratio-min-10k',
    title: 'Highest Review Ratio (min 10k ratings)',
    navLabel: 'Highest Review Ratio (min 10k)',
    kind: 'review-ratio',
    dataLabel: 'review ratio',
    valueLabel: 'Reviews / Ratings',
    minRatings: 10000,
    direction: 'desc',
  },
  {
    id: 'highest-review-ratio-min-1k',
    title: 'Highest Review Ratio (min 1k ratings)',
    navLabel: 'Highest Review Ratio (min 1k)',
    kind: 'review-ratio',
    dataLabel: 'review ratio',
    valueLabel: 'Reviews / Ratings',
    minRatings: 1000,
    direction: 'desc',
  },
  {
    id: 'highest-review-ratio-min-100',
    title: 'Highest Review Ratio (min 100 ratings)',
    navLabel: 'Highest Review Ratio (min 100)',
    kind: 'review-ratio',
    dataLabel: 'review ratio',
    valueLabel: 'Reviews / Ratings',
    minRatings: 100,
    direction: 'desc',
  },
  {
    id: 'highest-avg-rating-min-100k',
    title: 'Highest Avg Rating (min 100k ratings)',
    navLabel: 'Highest Avg Rating (min 100k)',
    kind: 'avg-rating',
    dataLabel: 'average rating',
    valueLabel: 'Avg rating',
    minRatings: 100000,
    direction: 'desc',
  },
  {
    id: 'highest-avg-rating-min-10k',
    title: 'Highest Avg Rating (min 10k ratings)',
    navLabel: 'Highest Avg Rating (min 10k)',
    kind: 'avg-rating',
    dataLabel: 'average rating',
    valueLabel: 'Avg rating',
    minRatings: 10000,
    direction: 'desc',
  },
  {
    id: 'highest-avg-rating-min-1k',
    title: 'Highest Avg Rating (min 1k ratings)',
    navLabel: 'Highest Avg Rating (min 1k)',
    kind: 'avg-rating',
    dataLabel: 'average rating',
    valueLabel: 'Avg rating',
    minRatings: 1000,
    direction: 'desc',
  },
  {
    id: 'highest-avg-rating-min-100',
    title: 'Highest Avg Rating (min 100 ratings)',
    navLabel: 'Highest Avg Rating (min 100)',
    kind: 'avg-rating',
    dataLabel: 'average rating',
    valueLabel: 'Avg rating',
    minRatings: 100,
    direction: 'desc',
  },
  {
    id: 'lowest-avg-rating-min-10k',
    title: 'Lowest Avg Rating (min 10k ratings)',
    navLabel: 'Lowest Avg Rating (min 10k)',
    kind: 'avg-rating',
    dataLabel: 'average rating',
    valueLabel: 'Avg rating',
    minRatings: 10000,
    direction: 'asc',
  },
  {
    id: 'lowest-avg-rating-min-1k',
    title: 'Lowest Avg Rating (min 1k ratings)',
    navLabel: 'Lowest Avg Rating (min 1k)',
    kind: 'avg-rating',
    dataLabel: 'average rating',
    valueLabel: 'Avg rating',
    minRatings: 1000,
    direction: 'asc',
  },
  {
    id: 'lowest-avg-rating-min-100',
    title: 'Lowest Avg Rating (min 100 ratings)',
    navLabel: 'Lowest Avg Rating (min 100)',
    kind: 'avg-rating',
    dataLabel: 'average rating',
    valueLabel: 'Avg rating',
    minRatings: 100,
    direction: 'asc',
  },
];

// HTML form of `avgHistogram.sh --hasDetails`: one page per ratings threshold,
// each showing the same distribution at three bucket widths.
export type AvgRatingHistogramStep = 0.5 | 0.2 | 0.1;

export const AVG_RATING_HISTOGRAM_STEPS: AvgRatingHistogramStep[] = [0.5, 0.2, 0.1];

export interface AvgRatingHistogramReport {
  id: string;
  title: string;
  navLabel: string;
  minRatings: number;
}

export const AVG_RATING_HISTOGRAM_REPORTS: AvgRatingHistogramReport[] = [
  {
    id: 'avg-ratings-histogram-min-100k',
    title: 'Avg Rating Histogram (min 100k ratings)',
    navLabel: 'Avg Rating Histogram (min 100k)',
    minRatings: 100000,
  },
  {
    id: 'avg-ratings-histogram-min-10k',
    title: 'Avg Rating Histogram (min 10k ratings)',
    navLabel: 'Avg Rating Histogram (min 10k)',
    minRatings: 10000,
  },
  {
    id: 'avg-ratings-histogram-min-1k',
    title: 'Avg Rating Histogram (min 1k ratings)',
    navLabel: 'Avg Rating Histogram (min 1k)',
    minRatings: 1000,
  },
  {
    id: 'avg-ratings-histogram-min-100',
    title: 'Avg Rating Histogram (min 100 ratings)',
    navLabel: 'Avg Rating Histogram (min 100)',
    minRatings: 100,
  },
];

export const RECENTLY_DISCOVERED_REPORT_ID = 'recently-discovered';
export const RECENTLY_DISCOVERED_REPORT_TITLE = 'Most Recently Discovered';
export const RECENTLY_DISCOVERED_NAV_LABEL = 'Recently discovered';
export const RECENTLY_DISCOVERED_LIMIT = 1000;
export const RECENTLY_DISCOVERED_MIN_RATINGS = 100;

export interface RecentlyDiscoveredReport {
  id: string;
  title: string;
  navLabel: string;
  minRatings: number;
  maxRatings: number | null;
}

export const RECENTLY_DISCOVERED_REPORTS: readonly RecentlyDiscoveredReport[] = [
  {
    id: 'recently-discovered-100',
    title: 'Most Recently Discovered (100–999 Ratings)',
    navLabel: '100',
    minRatings: 100,
    maxRatings: 999,
  },
  {
    id: 'recently-discovered-1k',
    title: 'Most Recently Discovered (1,000–9,999 Ratings)',
    navLabel: '1k',
    minRatings: 1000,
    maxRatings: 9999,
  },
  {
    id: 'recently-discovered-10k',
    title: 'Most Recently Discovered (10,000+ Ratings)',
    navLabel: '10k',
    minRatings: 10000,
    maxRatings: null,
  },
];

export const RECENTLY_DISCOVERED_AUTHORS_LIMIT = 1000;
export const RECENTLY_DISCOVERED_AUTHORS_MIN_RATINGS = 100;

export interface RecentlyDiscoveredAuthorsReport {
  id: string;
  title: string;
  navLabel: string;
  minRatings: number;
  maxRatings: number | null;
}

// The report is split by author size: long tail (100–999), mid (1,000–9,999),
// and popular (10,000+). One spec drives the nav links, page writes, and the
// loader/renderer bounds so the tiers cannot drift apart.
export const RECENTLY_DISCOVERED_AUTHORS_REPORTS: readonly RecentlyDiscoveredAuthorsReport[] = [
  {
    id: 'author/recently-discovered-authors-100',
    title: 'Most Recently Discovered Authors (100–999 Ratings)',
    navLabel: '100',
    minRatings: RECENTLY_DISCOVERED_AUTHORS_MIN_RATINGS,
    maxRatings: 999,
  },
  {
    id: 'author/recently-discovered-authors-1k',
    title: 'Most Recently Discovered Authors (1,000–9,999 Ratings)',
    navLabel: '1k',
    minRatings: 1000,
    maxRatings: 9999,
  },
  {
    id: 'author/recently-discovered-authors-10k',
    title: 'Most Recently Discovered Authors (10,000+ Ratings)',
    navLabel: '10k',
    minRatings: 10000,
    maxRatings: null,
  },
];

export interface BookDetailReport {
  id: string;
  title: string;
  navLabel: string;
  kind: 'language' | 'format' | 'page-count' | 'longest-works';
}

export const BOOK_DETAIL_REPORTS: BookDetailReport[] = [
  { id: 'book-detail/by-language', title: 'Book Detail — Books by Language', navLabel: 'Books by Language', kind: 'language' },
  { id: 'book-detail/by-format', title: 'Book Detail — Books by Format', navLabel: 'Books by Format', kind: 'format' },
  { id: 'book-detail/by-page-count', title: 'Book Detail — Books by Page Count', navLabel: 'Books by Page Count', kind: 'page-count' },
  { id: 'book-detail/longest-works-by-page-count', title: 'Book Detail — Longest Works by Page Count', navLabel: 'Longest Works by Page Count', kind: 'longest-works' },
];

// Publisher tables are fixed-size (not `--limit`) and reuse publisherCatalog's
// distinct-work semantics: editions collapse on the work key and each
// (publisher, work) is represented by its highest-rated edition.
export const PUBLISHER_REPORT_LIMIT = 1000;

export interface PublisherReport {
  id: string;
  title: string;
  navLabel: string;
  sortBy: 'books' | 'totalRatings';
}

export const PUBLISHER_REPORTS: PublisherReport[] = [
  {
    id: 'book-detail/publishers-most-books',
    title: 'Book Detail — Publishers with Most Books',
    navLabel: 'Publishers with Most Books',
    sortBy: 'books',
  },
  {
    id: 'book-detail/publishers-most-ratings',
    title: 'Book Detail — Publishers with Most Ratings',
    navLabel: 'Publishers with Most Ratings',
    sortBy: 'totalRatings',
  },
];

export interface FieldCoverageRow {
  table: string;
  field: string;
  populated: number;
  total: number;
  distinct?: number;
}

// ---------------------------------------------------------------------------
// Lists: top-N tables over list_meta (title from list_scrapes.list_name) plus
// a creator rollup.
// ---------------------------------------------------------------------------

export type ListSortField = 'numBooks' | 'numVoters' | 'numLikes' | 'likesPerVoter' | 'createdAt';

export interface ListReport {
  // Path id relative to the output root, e.g. 'lists/most-books'.
  id: string;
  title: string;
  navLabel: string;
  sortBy: ListSortField;
  direction: 'asc' | 'desc';
}

// List reports default to twice the general report limit. An explicit
// --limit still overrides this, as it does for the other report sections.
export const LIST_REPORT_LIMIT = 2_000;

export const LIST_REPORTS: ListReport[] = [
  { id: 'lists/most-books', title: 'Lists — Most Books', navLabel: 'Most Books', sortBy: 'numBooks', direction: 'desc' },
  { id: 'lists/most-voters', title: 'Lists — Most Voters', navLabel: 'Most Voters', sortBy: 'numVoters', direction: 'desc' },
  { id: 'lists/most-likes', title: 'Lists — Most Likes', navLabel: 'Most Likes', sortBy: 'numLikes', direction: 'desc' },
  { id: 'lists/likes-per-voter', title: 'Lists — Likes / Voters', navLabel: 'Likes / Voters', sortBy: 'likesPerVoter', direction: 'desc' },
  { id: 'lists/earliest-created', title: 'Lists — Earliest Created', navLabel: 'Earliest Created', sortBy: 'createdAt', direction: 'asc' },
  { id: 'lists/latest-created', title: 'Lists — Latest Created', navLabel: 'Latest Created', sortBy: 'createdAt', direction: 'desc' },
];

// ---------------------------------------------------------------------------
// Books: list-membership reports over list_books. Fixed at 1000 rows and
// independent of --limit, like the publisher/tag-book reports.
// ---------------------------------------------------------------------------

type BookListReportBaseKind = 'most-lists' | 'most-list-votes' | 'highest-list-rating-ratio' | 'highest-list-score' | 'highest-vote-share' | 'votes-vs-ratings' | 'high-rank-on-popular-lists';
type SplitBookListReportBaseKind = 'most-lists' | 'most-list-votes' | 'highest-list-rating-ratio';
export type BookListReportKind =
  | BookListReportBaseKind
  | `${SplitBookListReportBaseKind}-under-1000-ratings`
  | `${SplitBookListReportBaseKind}-1000-99999-ratings`
  | `${SplitBookListReportBaseKind}-100000-plus-ratings`
  // Old 1k+ URLs stay published for bookmarks with their original >=1000 scope.
  | `${SplitBookListReportBaseKind}-1000-plus-ratings`;

export interface BookListReport {
  id: string;
  title: string;
  navLabel: string;
  kind: BookListReportKind;
}

export const LIST_BOOK_REPORT_LIMIT = 1000;
export const LIST_BOOK_RATING_SPLIT = 1000;
export const LIST_BOOK_HIGH_RATING_SPLIT = 100_000;
export const LIST_BOOK_MIN_VOTERS = 50;
export const LIST_BOOK_MIN_VOTES = 1;
// Popular = a large list with substantial voter turnout; high = top 1% of the
// list's books. Requiring two lists keeps one lucky placement out of the report.
export const LIST_BOOK_POPULAR_MIN_BOOKS = 1000;
export const LIST_BOOK_POPULAR_MIN_VOTERS = 1000;
export const LIST_BOOK_TOP_RANK_PCT = 0.01;
export const LIST_BOOK_POPULAR_MIN_LISTS = 2;

// Row data attributes for the client-side sort on the book-list reports.
// lastSeen is ISO text; every other field is numeric (ratios keep full
// precision in the data attribute so sorting is not tied to display rounding).
export const BOOK_LIST_SORT_ATTRIBUTES = {
  lists: 'lists',
  votes: 'votes',
  ratings: 'ratings',
  listRatingRatio: 'list-rating-ratio',
  rank: 'rank',
  rankPct: 'rank-pct',
  ratio: 'ratio',
  voters: 'voters',
  lastSeen: 'last-seen',
};

type RatingBucketKey = 'under' | 'mid' | 'plus' | 'legacy-plus';

interface RatingBucketMeta {
  key: RatingBucketKey;
  suffix: string;
  navLabel: string;
  titleSuffix: string;
  note: string;
  ratioNote: string;
}

// NULL ratings are unknown, not "large": COALESCE puts them in the under bucket
// so every book lands in exactly one of the three canonical reports.
const RATING_BUCKETS: readonly RatingBucketMeta[] = [
  {
    key: 'under',
    suffix: 'under-1000-ratings',
    navLabel: '<1k',
    titleSuffix: 'under 1,000 ratings',
    note: `Only books with fewer than ${formatCount(LIST_BOOK_RATING_SPLIT)} cached Goodreads ratings are included (books with no cached rating count are treated as 0).`,
    ratioNote: `Only books with 1–${formatCount(LIST_BOOK_RATING_SPLIT - 1)} cached Goodreads ratings are included; books with a missing or zero rating count cannot have a ratio and are excluded.`,
  },
  {
    key: 'mid',
    suffix: '1000-99999-ratings',
    navLabel: '1k-100k',
    titleSuffix: '1,000–99,999 ratings',
    note: `Only books with ${formatCount(LIST_BOOK_RATING_SPLIT)}–${formatCount(LIST_BOOK_HIGH_RATING_SPLIT - 1)} cached Goodreads ratings are included.`,
    ratioNote: `Only books with ${formatCount(LIST_BOOK_RATING_SPLIT)}–${formatCount(LIST_BOOK_HIGH_RATING_SPLIT - 1)} cached Goodreads ratings are included.`,
  },
  {
    key: 'plus',
    suffix: '100000-plus-ratings',
    navLabel: '100k+',
    titleSuffix: '100,000+ ratings',
    note: `Only books with ${formatCount(LIST_BOOK_HIGH_RATING_SPLIT)} or more cached Goodreads ratings are included.`,
    ratioNote: `Only books with ${formatCount(LIST_BOOK_HIGH_RATING_SPLIT)} or more cached Goodreads ratings are included.`,
  },
];

// Published only for bookmarks/compat; not in the nav. Keeps the original
// >=1000 meaning of the old URLs even though the nav now splits at 100k.
const LEGACY_RATING_BUCKETS: readonly RatingBucketMeta[] = [
  {
    key: 'legacy-plus',
    suffix: '1000-plus-ratings',
    navLabel: '1k+ ratings',
    titleSuffix: '1,000+ ratings',
    note: `Only books with ${formatCount(LIST_BOOK_RATING_SPLIT)} or more cached Goodreads ratings are included.`,
    ratioNote: `Only books with ${formatCount(LIST_BOOK_RATING_SPLIT)} or more cached Goodreads ratings are included.`,
  },
];

const ALL_RATING_BUCKETS: readonly RatingBucketMeta[] = [...RATING_BUCKETS, ...LEGACY_RATING_BUCKETS];

const SPLIT_BASES: readonly {
  kind: SplitBookListReportBaseKind;
  title: string;
  navLabel: string;
  groupLabel: string;
}[] = [
  { kind: 'most-lists', title: 'Books — Most Lists', navLabel: 'Most Lists', groupLabel: 'Most Lists' },
  { kind: 'most-list-votes', title: 'Books — Most List Votes', navLabel: 'Most List Votes', groupLabel: 'Most List Votes' },
  { kind: 'highest-list-rating-ratio', title: 'Books — Highest List/Rating Ratio', navLabel: 'Highest List/Rating Ratio', groupLabel: 'Highest List/Rating' },
];

function resolveBookListReportKind(kind: BookListReportKind): {
  base: BookListReportBaseKind;
  bucket: RatingBucketKey | null;
} {
  for (const bucket of ALL_RATING_BUCKETS) {
    const suffix = `-${bucket.suffix}`;
    if (!kind.endsWith(suffix)) continue;
    const base = kind.slice(0, -suffix.length) as BookListReportBaseKind;
    if (SPLIT_BASES.some((entry) => entry.kind === base)) return { base, bucket: bucket.key };
  }
  return { base: kind as BookListReportBaseKind, bucket: null };
}

function ratingBucketSql(bucket: RatingBucketKey | null): string {
  const ratings = 'COALESCE(bk.ratings, 0)';
  switch (bucket) {
    case 'under':
      return `AND ${ratings} < ${LIST_BOOK_RATING_SPLIT}`;
    case 'mid':
      return `AND ${ratings} >= ${LIST_BOOK_RATING_SPLIT} AND ${ratings} < ${LIST_BOOK_HIGH_RATING_SPLIT}`;
    case 'plus':
      return `AND ${ratings} >= ${LIST_BOOK_HIGH_RATING_SPLIT}`;
    case 'legacy-plus':
      return `AND ${ratings} >= ${LIST_BOOK_RATING_SPLIT}`;
    default:
      return '';
  }
}

const SORTABLE_BOOK_LIST_REPORTS: ReadonlySet<BookListReportBaseKind> = new Set([
  'most-lists',
  'most-list-votes',
  'highest-list-rating-ratio',
  'votes-vs-ratings',
  'high-rank-on-popular-lists',
]);

const hasSortableBookListColumns = (kind: BookListReportKind): boolean =>
  SORTABLE_BOOK_LIST_REPORTS.has(resolveBookListReportKind(kind).base);

const SPLIT_BOOK_LIST_REPORTS: BookListReport[] = SPLIT_BASES.flatMap((base) =>
  RATING_BUCKETS.map((bucket) => ({
    id: `books/${base.kind}-${bucket.suffix}`,
    title: `${base.title} (${bucket.titleSuffix})`,
    navLabel: bucket.navLabel,
    kind: `${base.kind}-${bucket.suffix}` as BookListReportKind,
  })),
);

export const BOOK_LIST_REPORTS: BookListReport[] = [
  ...SPLIT_BOOK_LIST_REPORTS,
  { id: 'books/highest-list-score', title: 'Books — Highest List Score', navLabel: 'Highest List Score', kind: 'highest-list-score' },
  { id: 'books/highest-vote-share', title: 'Books — Highest Vote Share', navLabel: 'Highest Vote Share', kind: 'highest-vote-share' },
  { id: 'books/votes-vs-ratings', title: 'Books — Votes vs Ratings', navLabel: 'Votes vs Ratings', kind: 'votes-vs-ratings' },
  { id: 'books/high-rank-on-popular-lists', title: 'Books — High Rank on Popular Lists', navLabel: 'Popular-List Top Ranks', kind: 'high-rank-on-popular-lists' },
];

// The original combined URLs and the old 1k+ bucket URLs stay published for
// bookmarks; the old bucket keeps its original >=1000 meaning. The unsplit
// highest-list-score report is unchanged and stays in the nav.
export const LEGACY_BOOK_LIST_REPORTS: BookListReport[] = [
  { id: 'books/most-lists', title: 'Books — Most Lists (all ratings)', navLabel: 'Most Lists', kind: 'most-lists' },
  { id: 'books/most-list-votes', title: 'Books — Most List Votes (all ratings)', navLabel: 'Most List Votes', kind: 'most-list-votes' },
  ...SPLIT_BASES.flatMap((base) =>
    LEGACY_RATING_BUCKETS.map((bucket) => ({
      id: `books/${base.kind}-${bucket.suffix}`,
      title: `${base.title} (${bucket.titleSuffix})`,
      navLabel: bucket.navLabel,
      kind: `${base.kind}-${bucket.suffix}` as BookListReportKind,
    })),
  ),
];

export const ALL_BOOK_LIST_REPORTS: BookListReport[] = [
  ...BOOK_LIST_REPORTS,
  ...LEGACY_BOOK_LIST_REPORTS,
];

export interface ListBookReportRow {
  bookId: string;
  title: string;
  author: string;
  authorId: string;
  listCount: number | null;
  totalVotes: number | null;
  score: number | null;
  votes: number | null;
  voteShare: number | null;
  listId: string | null;
  listName: string | null;
  numVoters: number | null;
  ratings: number | null;
  votesOverRatings: number | null;
  bestRankPct: number | null;
  reportedRank: number | null;
  position: number | null;
  lastSeen: string | null;
}

export interface ListBookReportSummary {
  activeMemberships: number;
  cappedLists: number;
  // Lists with loaded metadata meeting the popular thresholds, versus the
  // subset that also has fresh metadata and a tracked top-rank membership.
  popularLists: number;
  trackedPopularLists: number;
}

// Fixed top-2000 report: unlike the other list tables this shows every stored
// list_meta field and only lists whose tracked header values have actually
// changed at least once.
export const LIST_UPDATED_REPORT = {
  id: 'lists/most-recently-updated',
  title: 'Lists — Most Recently Updated',
  navLabel: 'Most Recently Updated',
} as const;

export const LIST_UPDATED_REPORT_LIMIT = 2_000;

// Same source rows as the updated report, but ranked by number of observed
// metadata changes first, then by recency.
export const LIST_MOST_CHANGES_REPORT = {
  id: 'lists/most-changes',
  title: 'Lists — Most Changes',
  navLabel: 'Most Changes',
} as const;

export const LIST_DUPLICATE_WORKS_REPORT = {
  id: 'lists/duplicate-works',
  title: 'Lists — Duplicate Works',
  navLabel: 'Duplicate Works',
} as const;

export const LIST_DUPLICATE_WORKS_LIMIT = 1000;

export interface ListUpdatedRow {
  listId: string;
  title: string;
  numBooks: number | null;
  numVoters: number | null;
  numLikes: number | null;
  createdAt: string | null;
  creatorId: string | null;
  creatorName: string | null;
  numChanged: number;
  lastChanged: string;
}

export interface ListDuplicateWorksRow {
  listId: string;
  title: string | null;
  duplicates: number; // sum(count-1) over duplicated works
  duplicatedWorks: number;
  maxCopies: number;
  activeBooks: number;
}

// data-sort values are the ListUpdatedRow field names; the row data-* mapping
// is inlined into the client script so the two cannot drift apart.
export const LIST_UPDATED_SORT_ATTRIBUTES = {
  lastChanged: 'last-changed',
  numChanged: 'changes',
  numBooks: 'books',
  numVoters: 'voters',
  numLikes: 'likes',
} as const;

// Fixed top-2000 report of verified lists missing from the latest complete
// sitemap. Unlike the updated report, lists with no observed changes are kept.
export const LIST_SITEMAP_GAP_REPORT = {
  id: 'lists/missing-from-sitemap',
  title: 'Lists — Missing From Sitemap',
  navLabel: 'Missing From Sitemap',
} as const;

export const LIST_SITEMAP_GAP_REPORT_LIMIT = 2_000;
export const DEFAULT_RECENT_ERROR_WINDOW_DAYS = 30;
export const DEFAULT_MAX_RECENT_ERRORS = 3;

export interface ListSitemapGapRow {
  listId: string;
  title: string;
  numBooks: number | null;
  numVoters: number | null;
  numLikes: number | null;
  createdAt: string | null;
  creatorId: string | null;
  creatorName: string | null;
  numChanged: number;
  lastSitemapDate: string | null;
  lastVerifiedAt: string | null;
}

// data-sort values are ListSitemapGapRow field names; the row data-* mapping is
// inlined into the client script so the two cannot drift apart.
const LIST_SITEMAP_GAP_SORT_ATTRIBUTES = {
  lastSitemap: 'last-sitemap',
  lastVerified: 'last-verified',
  numChanged: 'changes',
  numBooks: 'books',
  numVoters: 'voters',
  numLikes: 'likes',
} as const;

export type ListCreatorSortField = 'lists' | 'books' | 'likes' | 'voters';

export interface ListCreatorReport {
  id: string;
  title: string;
  navLabel: string;
  sortBy: ListCreatorSortField;
}

export const LIST_CREATOR_BOOKS_REPORT: ListCreatorReport = {
  id: 'lists/creators-most-books',
  title: 'Lists — Creators with Most Books',
  navLabel: 'Creators with Most Books',
  sortBy: 'books',
};

export const LIST_CREATOR_LIKES_REPORT: ListCreatorReport = {
  id: 'lists/creators-most-likes',
  title: 'Lists — Creators with Most Likes',
  navLabel: 'Creators with Most Likes',
  sortBy: 'likes',
};

export const LIST_CREATOR_REPORT: ListCreatorReport = {
  id: 'lists/creators-most-lists',
  title: 'Lists — Creators with Most Lists',
  navLabel: 'Creators with Most Lists',
  sortBy: 'lists',
};

export const LIST_CREATOR_VOTERS_REPORT: ListCreatorReport = {
  id: 'lists/creators-most-voters',
  title: 'Lists — Creators with Most Voters',
  navLabel: 'Creators with Most Voters',
  sortBy: 'voters',
};

export const LIST_CREATOR_REPORTS: ListCreatorReport[] = [
  LIST_CREATOR_BOOKS_REPORT,
  LIST_CREATOR_LIKES_REPORT,
  LIST_CREATOR_REPORT,
  LIST_CREATOR_VOTERS_REPORT,
];

export const LIST_CREATOR_RANKING_LABELS: Record<ListCreatorSortField, string> = {
  books: 'total books across their lists',
  likes: 'total likes across their lists',
  lists: 'lists created',
  voters: 'total votes across their lists',
};

export const GENRE_STATS_REPORT = {
  id: 'genres/books-and-ratings',
  title: 'Genres — Books and Ratings',
  navLabel: 'Books and Ratings',
} as const;

export const GENRE_MIN_RATINGS = 1_000;
export const GENRE_REPORT_LIMIT = 2_000;

// One row per publication year, with the year's top genres by the same
// position-weighted points as the all-years report. Only years with at least
// this many deduped English works are included; the year range comes from the
// data, not a hardcoded start/end.
export const GENRE_BY_YEAR_REPORT = {
  id: 'genres/by-year',
  title: 'Genres — By Year',
  navLabel: 'By Year',
} as const;
export const GENRE_BY_YEAR_MIN_WORKS = 1_000;
export const GENRE_BY_YEAR_TOP_GENRES = 10;

// HTML form of `./tagPairings.sh --byGenre`: genres (alphabetical) with the
// similarity tags that roll into them, read from the committed xref.
export const GENRE_SIMILARITY_TAGS_REPORT = {
  id: 'genres/similarity-tags',
  title: 'Genres — Similarity Tags',
  navLabel: 'Similarity Tags',
} as const;

export const GENRE_SORT_FIELDS: { field: GenreSortField; label: string }[] = [
  { field: 'books', label: 'Books' },
  { field: 'points', label: 'Points' },
  { field: 'ratings', label: 'Ratings' },
  { field: 'weightedRatings', label: 'Weighted ratings' },
];

// data-sort values are the sort field names; data-* attributes are lowercase
// and hyphenated, so the client script maps between them explicitly.
export const GENRE_SORT_ATTRIBUTES: Record<GenreSortField, string> = {
  books: 'books',
  points: 'points',
  ratings: 'ratings',
  weightedRatings: 'weighted-ratings',
};

export const STATIC_LISTS_REPORT = {
  id: 'lists/static-lists',
  title: 'Lists — Static Lists',
  navLabel: 'Static Lists',
} as const;

export interface ListRow {
  listId: string;
  title: string;
  numBooks: number;
  numVoters: number;
  numLikes: number | null;
  createdAt: string | null;
  creatorId: string | null;
  creatorName: string | null;
  isStatic: boolean;
}

export interface ListCreatorRow {
  // Null for creator-less lists (deleted users): no lists-created URL exists.
  creatorId: string | null;
  creatorName: string;
  numLists: number;
  numBooks: number;
  numVoters: number;
  numLikes: number;
  hasLikes: boolean;
}

// ---------------------------------------------------------------------------
// Highest Rated by Year: one fixed top-1000 report per publication year.
// ---------------------------------------------------------------------------

export interface YearReport {
  year: number;
  // Path id relative to the output root, e.g. 'year/2026'.
  id: string;
  title: string;
  navLabel: string;
}

export const YEAR_REPORT_START = 1970;
export const YEAR_REPORT_END = 2027;
export const YEAR_REPORT_LIMIT = 1000;
export const YEAR_MIN_RATINGS = 1000;

export const YEAR_REPORTS: YearReport[] = Array.from(
  { length: YEAR_REPORT_END - YEAR_REPORT_START + 1 },
  (_, index) => {
    const year = YEAR_REPORT_END - index;
    return {
      year,
      id: `year/${year}`,
      title: `Highest Rated by Year — ${year}`,
      navLabel: String(year),
    };
  },
);

// Top Rated by Year: same year window and top-N, but English works ranked by
// rating count (most ratings first) with no minimum-ratings floor.
export const TOP_RATED_YEAR_REPORTS: YearReport[] = YEAR_REPORTS.map((report) => ({
  year: report.year,
  id: `top-rated-year/${report.year}`,
  title: `Top Rated by Year — ${report.year}`,
  navLabel: String(report.year),
}));

export interface YearBook {
  id: string;
  title: string;
  author: string;
  authorId: string;
  avgRating: number;
  ratings: number;
  year: number;
  // First genre from the books.genres JSON array; empty when none is recorded.
  genre?: string;
}

// `books.published` is usually 'Unknown' or a 4-digit year, but some rows carry
// 'YYYY.MM.DD' (and BCE dates as negative years). Only the leading 4-digit year
// is used, and only years inside the report range survive.
export function parsePublishedYear(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^(\d{4})/.exec(value);
  if (!match) return null;
  const year = parseInt(match[1], 10);
  return year >= YEAR_REPORT_START && year <= YEAR_REPORT_END ? year : null;
}

// ---------------------------------------------------------------------------
// Titles: first/last character and first word of every title. These run in a
// second, title-only pass so the main book scan stays narrow.
// ---------------------------------------------------------------------------

export interface TitleReport {
  id: string;
  title: string;
  navLabel: string;
}

export const TITLE_REPORTS: TitleReport[] = [
  { id: 'titles/first-char', title: 'Titles — Books by First Character', navLabel: 'First character' },
  { id: 'titles/last-char', title: 'Titles — Books by Last Character', navLabel: 'Last character' },
  { id: 'titles/first-word', title: 'Titles — Top First Words', navLabel: 'First word' },
];

// First/last character rows below this many books are omitted.
export const TITLE_MIN_BOOKS = 1000;

export interface TitleCharCount {
  char: string;
  count: number;
}

export interface TitleWordCount {
  word: string;
  count: number;
}

export interface TitleStats {
  total: number;
  firstChar: TitleCharCount[];
  lastChar: TitleCharCount[];
  firstWords: TitleWordCount[];
}

export const LIST_TAG_REPORT = {
  id: 'lists/top-list-tags',
  title: 'Top List Tags',
  navLabel: 'Top list tags',
} as const;

export const TAG_FIRST_PAGE_REPORT = {
  id: 'tags/first-page-books',
  title: 'Books on First Page of Tags',
  navLabel: 'Books on First Page of Tags',
} as const;

// Overview of the /shelf directory snapshot (tag, #books, rank, scrape date).
export const TAG_DIRECTORY_REPORT = {
  id: 'tags/top-tags',
  title: 'Top 1000 Tags',
  navLabel: 'Top Tags',
} as const;

export const TAG_DIRECTORY_REPORT_LIMIT = 1000;

// HTML form of `./tagCoverage.sh --limit 10000`: the same greedy set-cover,
// rendered as a static table with shelf-tag / genre links.
export const TAG_COVERAGE_REPORT = {
  id: 'tags/coverage',
  title: 'Tag Coverage',
  navLabel: 'Tag Coverage',
} as const;

export const TAG_COVERAGE_REPORT_LIMIT = 10_000;

// Two fixed top-1000 forms per shelf tag: by ratings (the original
// tags/<tag>.html pages) and by the tag's shelf count
// (tags/<tag>-by-tag-count.html).
export const TAG_BOOK_REPORT_LIMIT = 1000;

export type TagBookRanking = 'ratings' | 'tagCount';

export interface TagBookReport {
  tag: string;
  ranking: TagBookRanking;
  id: string;
  title: string;
  navLabel: string;
}

// Canonical alphabetical tag list; shared by both ranking forms.
export const TAG_BOOK_TAGS = [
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
] as const;

const TAG_BOOK_RANKINGS: { ranking: TagBookRanking; pathSuffix: string; titleSuffix: string }[] = [
  { ranking: 'ratings', pathSuffix: '', titleSuffix: '' },
  { ranking: 'tagCount', pathSuffix: '-by-tag-count', titleSuffix: ' by Shelf Count' },
];

// Friendly nav labels; also used in report titles.
const TAG_BOOK_NAV_LABELS: Record<(typeof TAG_BOOK_TAGS)[number], string> = {
  '2026': '2026',
  classics: 'Classics',
  fantasy: 'Fantasy',
  'graphic-novels': 'Graphic Novels',
  history: 'History',
  horror: 'Horror',
  manga: 'Manga',
  mystery: 'Mystery',
  'non-fiction': 'Non-Fiction',
  romance: 'Romance',
  'science-fiction': 'Science Fiction',
  'young-adult': 'Young Adult',
};

export const TAG_BOOK_REPORTS: TagBookReport[] = TAG_BOOK_TAGS.flatMap((tag) =>
  TAG_BOOK_RANKINGS.map(({ ranking, pathSuffix, titleSuffix }) => ({
    tag,
    ranking,
    id: `tags/${tag}${pathSuffix}`,
    title: `Top Books Tagged ${TAG_BOOK_NAV_LABELS[tag]}${titleSuffix}`,
    navLabel: TAG_BOOK_NAV_LABELS[tag],
  })),
);

export function tagBookReportsByRanking(ranking: TagBookRanking): TagBookReport[] {
  return TAG_BOOK_REPORTS.filter((report) => report.ranking === ranking);
}

const BOOK_METRIC_NAV_LABELS: Record<string, string> = {
  ratings: 'ratings',
  reviews: 'reviews',
  'currently-reading': 'currently reading',
  'to-read': 'to read',
  'edition-count': 'editions',
};

function thresholdNavLabel(minRatings: number): string {
  if (minRatings === 100000) return '100k';
  if (minRatings === 10000) return '10k';
  if (minRatings === 1000) return '1k';
  if (minRatings === 100) return '100';
  return String(minRatings);
}

function derivedDirectionNavLabel(report: DerivedReport): string {
  return `${report.direction === 'desc' ? 'high' : 'low'} ${thresholdNavLabel(report.minRatings)}`;
}

// The four book scopes share the same 30 reports. Keep the flat `items` list
// for active-section detection, but render them as labelled inline groups so
// each section takes about eight rows instead of thirty.
function bookScopeNavGroups(scope: BookScope, items: NavItem[]): NavGroup[] {
  const compactItem = (suffix: string, label: string): NavItem => {
    const found = items.find((candidate) => candidate.id === `${scope.id}/${suffix}`);
    if (!found) throw new Error(`Unknown ${scope.label} nav item: ${suffix}`);
    return { ...found, label, title: found.title ?? found.label };
  };
  const derivedItems = (
    kind: DerivedReportKind,
    labelFor: (report: DerivedReport) => string = derivedDirectionNavLabel,
  ): NavItem[] =>
    DERIVED_REPORTS.filter((report) => report.kind === kind).map((report) =>
      compactItem(report.id, labelFor(report)),
    );

  return [
    {
      label: 'top by:',
      items: BOOK_METRICS.map((metric) =>
        compactItem(metric.id, BOOK_METRIC_NAV_LABELS[metric.id] ?? metric.id),
      ),
    },
    { label: 'skewness:', items: derivedItems('skewness') },
    { label: 'variance:', items: derivedItems('variance') },
    { label: 'kurtosis:', items: derivedItems('kurtosis') },
    {
      label: 'review ratio:',
      items: derivedItems('review-ratio', (report) => thresholdNavLabel(report.minRatings)),
    },
    { label: 'avg rating:', items: derivedItems('avg-rating') },
    {
      label: 'avg rating hist:',
      items: AVG_RATING_HISTOGRAM_REPORTS.map((report) =>
        compactItem(report.id, thresholdNavLabel(report.minRatings)),
      ),
    },
    {
      label: 'recently discovered:',
      items: RECENTLY_DISCOVERED_REPORTS.map((report) => compactItem(report.id, report.navLabel)),
    },
  ];
}

// Sections with no items render a muted "soon" badge instead of dead links.
export function buildNav(): NavSection[] {
  const bookSections: NavSection[] = BOOK_SCOPES.map((scope) => {
    const items: NavItem[] = [
      ...BOOK_METRICS.map((metric) => ({
        id: `${scope.id}/${metric.id}`,
        label: metric.navLabel,
        href: `${scope.id}/${metric.id}.html`,
        title: `${scope.label} — ${metric.navLabel}`,
      })),
      ...DERIVED_REPORTS.map((report) => ({
        id: `${scope.id}/${report.id}`,
        label: report.navLabel,
        href: `${scope.id}/${report.id}.html`,
        title: `${scope.label} — ${report.title}`,
      })),
      ...AVG_RATING_HISTOGRAM_REPORTS.map((report) => ({
        id: `${scope.id}/${report.id}`,
        label: report.navLabel,
        href: `${scope.id}/${report.id}.html`,
        title: `${scope.label} — ${report.title}`,
      })),
      ...RECENTLY_DISCOVERED_REPORTS.map((report) => ({
        id: `${scope.id}/${report.id}`,
        label: report.navLabel,
        href: `${scope.id}/${report.id}.html`,
        title: `${scope.label} — ${report.title}`,
      })),
    ];
    return { label: scope.label, items, groups: bookScopeNavGroups(scope, items) };
  });
  const bottomBookSections = bookSections.slice(0, 3).map((section, index) => ({
    ...section,
    dividerBefore: index === 0,
  }));
  const remainingBookSections = bookSections.slice(3);
  const bookListNavItems: NavItem[] = BOOK_LIST_REPORTS.map((report) => ({
    id: report.id,
    label: report.navLabel,
    href: `${report.id}.html`,
    title: report.title,
  }));

  const authorItems: NavItem[] = [
    ...AUTHOR_REPORTS.map((report) => ({
      id: report.id,
      label: report.title,
      href: `${report.id}.html`,
    })),
    {
      id: AUTHOR_TOP_BOOK_HISTOGRAM_REPORT.id,
      label: AUTHOR_TOP_BOOK_HISTOGRAM_REPORT.navLabel,
      href: `${AUTHOR_TOP_BOOK_HISTOGRAM_REPORT.id}.html`,
    },
    ...RECENTLY_DISCOVERED_AUTHORS_REPORTS.map((report) => ({
      id: report.id,
      label: report.title,
      href: `${report.id}.html`,
    })),
  ];
  const authorNavItem = (id: string, label: string): NavItem => {
    const item = authorItems.find((candidate) => candidate.id === id);
    if (!item) throw new Error(`Unknown author nav item: ${id}`);
    return { ...item, label, title: item.label };
  };

  const listItems: NavItem[] = [
    ...LIST_REPORTS.map((report) => ({
      id: report.id,
      label: report.navLabel,
      href: `${report.id}.html`,
    })),
    {
      id: LIST_HISTOGRAMS_REPORT.id,
      label: LIST_HISTOGRAMS_REPORT.navLabel,
      href: `${LIST_HISTOGRAMS_REPORT.id}.html`,
    },
    {
      id: LIST_UPDATED_REPORT.id,
      label: LIST_UPDATED_REPORT.navLabel,
      href: `${LIST_UPDATED_REPORT.id}.html`,
    },
    {
      id: LIST_MOST_CHANGES_REPORT.id,
      label: LIST_MOST_CHANGES_REPORT.navLabel,
      href: `${LIST_MOST_CHANGES_REPORT.id}.html`,
    },
    {
      id: LIST_SITEMAP_GAP_REPORT.id,
      label: LIST_SITEMAP_GAP_REPORT.navLabel,
      href: `${LIST_SITEMAP_GAP_REPORT.id}.html`,
    },
    {
      id: STATIC_LISTS_REPORT.id,
      label: STATIC_LISTS_REPORT.navLabel,
      href: `${STATIC_LISTS_REPORT.id}.html`,
    },
    {
      id: LIST_TAG_REPORT.id,
      label: LIST_TAG_REPORT.navLabel,
      href: `${LIST_TAG_REPORT.id}.html`,
    },
  ];
  const listNavItem = (id: string, label: string): NavItem => {
    const item = listItems.find((candidate) => candidate.id === id);
    if (!item) throw new Error(`Unknown list nav item: ${id}`);
    return { ...item, label, title: item.label };
  };

  const creatorItems: NavItem[] = LIST_CREATOR_REPORTS.map((report) => ({
    id: report.id,
    label: report.navLabel,
    href: `${report.id}.html`,
  }));
  const creatorNavItem = (id: string, label: string): NavItem => {
    const item = creatorItems.find((candidate) => candidate.id === id);
    if (!item) throw new Error(`Unknown creator nav item: ${id}`);
    return { ...item, label, title: item.label };
  };

  return [
    {
      label: 'Overall',
      items: [
        { id: 'overall', label: 'Overview', href: 'index.html' },
        {
          id: ABOUT_REPORT.id,
          label: ABOUT_REPORT.navLabel,
          href: ABOUT_REPORT.href,
        },
        {
          id: CREATOR_REPORT.id,
          label: CREATOR_REPORT.navLabel,
          href: CREATOR_REPORT.href,
        },
        { id: 'overall/per-field', label: 'Per Field', href: 'per-field.html' },
        { id: 'overall/ratings-histogram', label: 'Ratings histogram', href: 'ratings-histogram.html' },
        { id: 'overall/publication-years', label: 'Publication years', href: 'publication-years.html' },
        { id: 'overall/books-added', label: 'Books added', href: 'books-added.html' },
        { id: 'overall/book-details-added', label: 'Book details added', href: 'book-details-added.html' },
        { id: 'overall/authors-added', label: 'Authors added', href: 'authors-added.html' },
        { id: 'overall/author-id-boundaries', label: 'Author ID boundaries', href: 'author-id-boundaries.html' },
      ],
    },
    {
      label: 'Author',
      items: authorItems,
      groups: [
        {
          items: [
            authorNavItem('author/top-authors-by-ratings', 'ratings'),
            authorNavItem('author/top-authors-by-reviews', 'reviews'),
            authorNavItem('author/top-authors-by-shelves', 'shelves'),
            authorNavItem('author/top-authors-by-catalog-pages', 'catalog'),
            authorNavItem(AUTHOR_TOP_BOOK_HISTOGRAM_REPORT.id, 'histogram'),
          ],
        },
        {
          label: 'recently discovered',
          items: RECENTLY_DISCOVERED_AUTHORS_REPORTS.map((report) =>
            authorNavItem(report.id, report.navLabel),
          ),
        },
        {
          label: 'top avg rating',
          items: [
            authorNavItem('author/top-authors-by-avg-rating-min-100k', '100k'),
            authorNavItem('author/top-authors-by-avg-rating-min-10k', '10k'),
            authorNavItem('author/top-authors-by-avg-rating-min-1k', '1k'),
          ],
        },
        {
          label: 'bottom avg rating',
          items: [
            authorNavItem('author/bottom-authors-by-avg-rating-min-10k', '10k'),
            authorNavItem('author/bottom-authors-by-avg-rating-min-1k', '1k'),
          ],
        },
      ],
    },
    ...remainingBookSections,
    {
      label: 'Book Detail',
      items: [
        ...BOOK_DETAIL_REPORTS.map((report) => ({
          id: report.id,
          label: report.navLabel,
          href: `${report.id}.html`,
        })),
        ...PUBLISHER_REPORTS.map((report) => ({
          id: report.id,
          label: report.navLabel,
          href: `${report.id}.html`,
        })),
      ],
    },
    {
      label: 'Books — by List',
      items: bookListNavItems,
      groups: [
        ...SPLIT_BASES.map((base) => ({
          label: `${base.groupLabel}:`,
          items: bookListNavItems.filter((item) => item.id.startsWith(`books/${base.kind}-`)),
        })),
        {
          label: 'other:',
          items: bookListNavItems.filter(
            (item) => !SPLIT_BOOK_LIST_REPORTS.some((report) => report.id === item.id),
          ),
        },
      ],
    },
    {
      label: 'Titles',
      items: TITLE_REPORTS.map((report) => ({
        id: report.id,
        label: report.navLabel,
        href: `${report.id}.html`,
      })),
    },
    {
      label: 'Highest Rated by Year',
      compact: true,
      items: YEAR_REPORTS.map((report) => ({
        id: report.id,
        label: report.navLabel,
        href: `${report.id}.html`,
      })),
    },
    {
      label: 'Top Rated by Year',
      compact: true,
      items: TOP_RATED_YEAR_REPORTS.map((report) => ({
        id: report.id,
        label: report.navLabel,
        href: `${report.id}.html`,
      })),
    },
    {
      label: 'Lists',
      items: [...listItems, ...creatorItems],
      groups: [
        {
          items: [
            listNavItem('lists/most-books', 'books'),
            listNavItem('lists/most-voters', 'voters'),
            listNavItem('lists/most-likes', 'likes'),
            listNavItem('lists/likes-per-voter', 'likes/voter'),
            listNavItem('lists/earliest-created', 'earliest'),
            listNavItem('lists/latest-created', 'latest'),
            listNavItem(LIST_HISTOGRAMS_REPORT.id, 'histograms'),
            listNavItem(LIST_UPDATED_REPORT.id, 'updated'),
            listNavItem(LIST_MOST_CHANGES_REPORT.id, 'changes'),
            listNavItem(STATIC_LISTS_REPORT.id, 'static'),
            listNavItem(LIST_TAG_REPORT.id, 'list tags'),
            listNavItem(LIST_SITEMAP_GAP_REPORT.id, 'missing'),
            { id: LIST_DUPLICATE_WORKS_REPORT.id, label: LIST_DUPLICATE_WORKS_REPORT.navLabel, href: `${LIST_DUPLICATE_WORKS_REPORT.id}.html` },
          ],
        },
        {
          label: 'creator:',
          items: [
            creatorNavItem(LIST_CREATOR_BOOKS_REPORT.id, 'books'),
            creatorNavItem(LIST_CREATOR_LIKES_REPORT.id, 'likes'),
            creatorNavItem(LIST_CREATOR_REPORT.id, 'lists'),
            creatorNavItem(LIST_CREATOR_VOTERS_REPORT.id, 'voters'),
          ],
        },
      ],
    },
    {
      label: 'Genres',
      items: [
        {
          id: GENRE_STATS_REPORT.id,
          label: GENRE_STATS_REPORT.navLabel,
          href: `${GENRE_STATS_REPORT.id}.html`,
        },
        {
          id: GENRE_BY_YEAR_REPORT.id,
          label: GENRE_BY_YEAR_REPORT.navLabel,
          href: `${GENRE_BY_YEAR_REPORT.id}.html`,
        },
        {
          id: GENRE_SIMILARITY_TAGS_REPORT.id,
          label: GENRE_SIMILARITY_TAGS_REPORT.navLabel,
          href: `${GENRE_SIMILARITY_TAGS_REPORT.id}.html`,
        },
      ],
    },
    {
      label: 'Tags',
      items: [
        {
          id: TAG_DIRECTORY_REPORT.id,
          label: TAG_DIRECTORY_REPORT.navLabel,
          href: `${TAG_DIRECTORY_REPORT.id}.html`,
        },
        {
          id: TAG_FIRST_PAGE_REPORT.id,
          label: TAG_FIRST_PAGE_REPORT.navLabel,
          href: `${TAG_FIRST_PAGE_REPORT.id}.html`,
        },
        {
          id: TAG_COVERAGE_REPORT.id,
          label: TAG_COVERAGE_REPORT.navLabel,
          href: `${TAG_COVERAGE_REPORT.id}.html`,
        },
      ],
    },
    {
      label: 'Tag Books — by Ratings',
      compact: true,
      items: tagBookReportsByRanking('ratings').map((report) => ({
        id: report.id,
        label: report.navLabel,
        href: `${report.id}.html`,
      })),
    },
    {
      label: 'Tag Books — by Shelf Count',
      compact: true,
      items: tagBookReportsByRanking('tagCount').map((report) => ({
        id: report.id,
        label: report.navLabel,
        href: `${report.id}.html`,
      })),
    },
    ...bottomBookSections,
  ];
}

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Absolute public root used by canonical tags and sitemap.xml. A trailing slash
// is removed so callers can pass either form; the home page canonical is the
// bare root ('/'), while every other page keeps its .html filename.
export function resolveSiteBaseUrl(value: string | undefined): string {
  const raw = value || process.env.GOODREADS_SITE_BASE_URL || DEFAULT_SITE_BASE_URL;
  return raw.trim().replace(/\/+$/, '');
}

export function canonicalUrlForFile(file: string, outDir: string, siteBaseUrl: string): string {
  const relative = path.relative(outDir, file).split(path.sep).join('/');
  if (relative === 'index.html') return `${resolveSiteBaseUrl(siteBaseUrl)}/`;
  return `${resolveSiteBaseUrl(siteBaseUrl)}/${relative}`;
}

export interface SitemapEntry {
  url: string;
  lastmod?: string;
}

function sitemapEntry(entry: string | SitemapEntry): string {
  const url = typeof entry === 'string' ? entry : entry.url;
  const lastmod = typeof entry === 'string' ? undefined : entry.lastmod;
  const lastmodTag = lastmod ? `<lastmod>${escapeHtml(lastmod)}</lastmod>` : '';
  return `  <url><loc>${escapeHtml(url)}</loc>${lastmodTag}</url>`;
}

export function renderSitemap(entries: readonly (string | SitemapEntry)[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries.map(sitemapEntry).join('\n')}\n</urlset>\n`;
}

export function collectSitemapEntriesFromDir(outDir: string, siteBaseUrl: string): SitemapEntry[] {
  const entries: SitemapEntry[] = [];
  const walk = (dir: string): void => {
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      const stat = fs.statSync(file);
      if (stat.isDirectory()) {
        walk(file);
        continue;
      }
      if (!name.endsWith('.html')) continue;
      const url = canonicalUrlForFile(file, outDir, siteBaseUrl);
      const html = fs.readFileSync(file, 'utf8');
      const dataset = html.match(/"dateModified":\s*"([^"]+)"/);
      const stamp = html.match(/<p class="generated">Last generated: ([^<]+)<\/p>/);
      const parsedStamp = stamp ? new Date(stamp[1]) : null;
      const raw = dataset?.[1] || (parsedStamp && !Number.isNaN(parsedStamp.getTime()) ? parsedStamp.toISOString() : stat.mtime.toISOString());
      entries.push({ url, lastmod: secondPrecision(raw) });
    }
  };
  if (fs.existsSync(outDir)) walk(outDir);
  entries.sort((a, b) => a.url.localeCompare(b.url));
  return entries;
}

// Every page carries a `Last generated` stamp and report pages also carry a
// JSON-LD dateModified. Both change on every publish, so ignore them when
// deciding whether a page's substantive content changed.
const GENERATED_STAMP_PATTERN = /(<p class="generated">Last generated: )[^<]*(<\/p>)/;
const DATE_MODIFIED_PATTERN = /("dateModified":\s*")[^"]*(")/;

export function pageContentSignature(html: string): string {
  return html
    .replace(GENERATED_STAMP_PATTERN, '$1<generated>$2')
    .replace(DATE_MODIFIED_PATTERN, '$1<generated>$2');
}

// Keep the previous lastmod when a page's content is unchanged, so sitemap.xml
// only advertises real updates. Return null when the page changed or its
// previous timestamp cannot be recovered.
export function unchangedPageLastmod(existingHtml: string, nextHtml: string): string | null {
  if (pageContentSignature(existingHtml) !== pageContentSignature(nextHtml)) return null;
  const dataset = existingHtml.match(/"dateModified":\s*"([^"]+)"/);
  if (dataset) return dataset[1];
  const stamp = existingHtml.match(/<p class="generated">Last generated: ([^<]+)<\/p>/);
  if (!stamp) return null;
  const parsed = new Date(stamp[1]);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

// `Last generated` only has second precision, so normalise sitemap lastmod to
// the same granularity; otherwise a stamp-only page would flip from .528Z to
// .000Z on the next unchanged publish.
function secondPrecision(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 19)}.000Z`;
}

export const DESCRIPTION_MAX_LENGTH = 180;

function collapseWhitespace(value: string): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function htmlToText(html: string): string {
  return collapseWhitespace(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/&#39;/gi, "'"),
  );
}

function firstParagraphText(content: string): string {
  // Scope toggles are navigation, not report text; skip them so derived
  // descriptions never collapse to "View: All languages · English only".
  const withoutToggles = content.replace(/<p class="scope-toggle">[\s\S]*?<\/p>/gi, ' ');
  const paragraph = withoutToggles.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
  return htmlToText(paragraph ? paragraph[1] : withoutToggles);
}

export function truncateDescription(value: string, maxLength = DESCRIPTION_MAX_LENGTH): string {
  const clean = collapseWhitespace(value);
  if (clean.length <= maxLength) return clean;
  const slice = clean.slice(0, maxLength);
  const boundary = slice.lastIndexOf(' ');
  const cut = boundary > maxLength * 0.6 ? boundary : maxLength;
  return `${slice.slice(0, cut).trimEnd()}…`;
}

// Default description: reuse the report's own intro paragraph, which is already
// written from the same rows as the table. Every page therefore gets a distinct
// snippet without maintaining 265 hand-written strings.
export function deriveDescription(content: string, fallback: string): string {
  return truncateDescription(firstParagraphText(content) || collapseWhitespace(fallback));
}

function joinLeaders(names: readonly string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
}

// Curated descriptions append the top-ranked names to a concise intro. The
// ranked rows are already in memory at each writePage() call, so this adds no
// queries and keeps the "Led by ..." style useful instead of generic.
export function describeWithLeaders(
  intro: string,
  names: readonly string[],
  fallback = intro,
): string {
  const cleanIntro = collapseWhitespace(intro);
  const leaders = names.map(collapseWhitespace).filter(Boolean).slice(0, 3);
  const combined = leaders.length ? `${cleanIntro} Led by ${joinLeaders(leaders)}.` : cleanIntro;
  return truncateDescription(combined || collapseWhitespace(fallback));
}

// Scope report pages share intro wording across scopes and across paired
// highest/lowest reports. Prefixing the scope and report title keeps every
// snippet specific even when the underlying counts happen to match.
export function describeScopeReport(scope: BookScope, reportTitle: string, detail: string): string {
  return truncateDescription(`${scope.label} — ${reportTitle}: ${collapseWhitespace(detail)}`);
}

export function compactRatings(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 ratings';
  if (value >= 1_000_000) return `${Number((value / 1_000_000).toFixed(1))}M ratings`;
  if (value >= 10_000) return `${Math.round(value / 1_000)}K ratings`;
  if (value >= 1_000) return `${Number((value / 1_000).toFixed(1))}K ratings`;
  return `${value} ratings`;
}

export function describeTopRatedYear(year: number, books: readonly YearBook[]): string {
  const ordered = [...books].sort((a, b) => compareTopRatedYearWorstFirst(b, a));
  const [first, ...rest] = ordered.slice(0, 3);
  const leaders = [
    ...(first ? [`${first.title || first.id} (${compactRatings(first.ratings)})`] : []),
    ...rest.map((book) => book.title || book.id),
  ];
  return describeWithLeaders(
    `English-language works published in ${year} on Goodreads, ranked by total ratings.`,
    leaders,
    `Top rated Goodreads books published in ${year}`,
  );
}

export function describeHighestRatedYear(year: number, books: readonly YearBook[]): string {
  const ordered = [...books].sort((a, b) => compareYearWorstFirst(b, a));
  const leaders = ordered.slice(0, 3).map(
    (book) => `${book.title || book.id} (${book.avgRating.toFixed(2)} avg)`,
  );
  return describeWithLeaders(
    `Books published in ${year} on Goodreads, ranked by average rating (at least ${formatCount(YEAR_MIN_RATINGS)} ratings).`,
    leaders,
    `Highest rated Goodreads books published in ${year}`,
  );
}

// ---------------------------------------------------------------------------
// Dataset JSON-LD
// ---------------------------------------------------------------------------

export interface DatasetVariable {
  name: string;
  unitText?: string;
  description?: string;
}

export interface DatasetJsonLdOptions {
  name: string;
  description: string;
  url: string;
  dateModified: string;
  variables: readonly DatasetVariable[];
  siteBaseUrl: string;
  isRoot?: boolean;
}

const ROOT_DATASET_VARIABLES: DatasetVariable[] = [
  { name: 'Goodreads total ratings', unitText: 'count' },
  { name: 'Average rating', unitText: 'stars' },
  { name: 'Publication year', unitText: 'year' },
  { name: 'Review count', unitText: 'count' },
  { name: 'Edition count', unitText: 'count' },
  { name: 'List voter count', unitText: 'count' },
  { name: 'Shelf tag book count', unitText: 'count' },
];

const AUTHOR_DATASET_VARIABLES: DatasetVariable[] = [
  { name: 'Author total ratings', unitText: 'count' },
  { name: 'Author average rating', unitText: 'stars' },
  { name: 'Author review count', unitText: 'count' },
  { name: 'Author shelf count', unitText: 'count' },
  { name: 'Author catalog page count', unitText: 'count' },
];

const LIST_DATASET_VARIABLES: DatasetVariable[] = [
  { name: 'List book count', unitText: 'count' },
  { name: 'List voter count', unitText: 'count' },
  { name: 'List like count', unitText: 'count' },
  { name: 'List created date' },
  { name: 'List last updated date' },
];

const LIST_CREATOR_DATASET_VARIABLES: Record<ListCreatorSortField, DatasetVariable[]> = {
  books: [
    { name: 'Creator total list books', unitText: 'count' },
    { name: 'Creator list count', unitText: 'count' },
  ],
  likes: [
    { name: 'Creator total list likes', unitText: 'count' },
    { name: 'Creator list count', unitText: 'count' },
  ],
  lists: [
    { name: 'Creator list count', unitText: 'count' },
    { name: 'Creator total list voters', unitText: 'count' },
  ],
  voters: [
    { name: 'Creator total list voters', unitText: 'count' },
    { name: 'Creator list count', unitText: 'count' },
  ],
};

const BOOK_LIST_DATASET_VARIABLES: DatasetVariable[] = [
  { name: 'Book total ratings', unitText: 'count' },
  { name: 'Tracked Goodreads list count', unitText: 'count' },
  { name: 'Summed list votes', unitText: 'count' },
  { name: 'Vote share', unitText: 'ratio' },
  { name: 'List rank', unitText: 'rank' },
];

const TAG_DATASET_VARIABLES: DatasetVariable[] = [
  { name: 'Shelf tag book count', unitText: 'count' },
  { name: 'Shelf position', unitText: 'rank' },
  { name: 'Tag coverage share', unitText: 'ratio' },
];

// Map a page's nav activeId to the variables its table actually measures. The
// map is intentionally coarse by report family: variableMeasured describes the
// dataset's columns, not the individual row values in the HTML table.
export function datasetVariablesFor(activeId: string | null): DatasetVariable[] {
  const id = activeId || '';
  if (id === ABOUT_REPORT.id || id === CREATOR_REPORT.id) return [];
  if (id === 'overall') return ROOT_DATASET_VARIABLES;

  if (id.startsWith('author/')) {
    if (id.includes('histogram')) {
      return [{ name: 'Author top-book average rating', unitText: 'stars' }];
    }
    return AUTHOR_DATASET_VARIABLES;
  }

  if (id.startsWith('year/') || id.startsWith('top-rated-year/')) {
    return [
      { name: 'Publication year', unitText: 'year' },
      { name: 'Goodreads total ratings', unitText: 'count' },
      { name: 'Average rating', unitText: 'stars' },
    ];
  }

  if (id === 'book-detail/by-language') return [{ name: 'Edition language' }, { name: 'Book count', unitText: 'count' }];
  if (id === 'book-detail/by-format') return [{ name: 'Edition format' }, { name: 'Book count', unitText: 'count' }];
  if (id === 'book-detail/by-page-count') return [{ name: 'Page count', unitText: 'pages' }, { name: 'Work count', unitText: 'count' }];
  if (id === 'book-detail/longest-works-by-page-count') {
    return [
      { name: 'Page count', unitText: 'pages' },
      { name: 'Goodreads total ratings', unitText: 'count' },
      { name: 'Average rating', unitText: 'stars' },
    ];
  }
  if (id.startsWith('book-detail/publishers')) {
    return [{ name: 'Publisher book count', unitText: 'count' }, { name: 'Publisher total ratings', unitText: 'count' }];
  }

  if (id.startsWith('lists/')) {
    if (id === LIST_DUPLICATE_WORKS_REPORT.id) {
      return [{ name: 'Duplicate work entries (lower bound)', unitText: 'count' }, { name: 'Duplicated works', unitText: 'count' }];
    }
    if (id === LIST_SITEMAP_GAP_REPORT.id) {
      return [{ name: 'List last seen sitemap date' }, { name: 'Sitemap gap verification count', unitText: 'count' }];
    }
    if (id === LIST_UPDATED_REPORT.id) {
      return [{ name: 'List last updated date' }, { name: 'List voter count', unitText: 'count' }];
    }
    const creatorReport = LIST_CREATOR_REPORTS.find((report) => report.id === id);
    if (creatorReport) return LIST_CREATOR_DATASET_VARIABLES[creatorReport.sortBy];
    if (id === LIST_HISTOGRAMS_REPORT.id) {
      return [{ name: 'List book count', unitText: 'count' }, { name: 'List voter count', unitText: 'count' }];
    }
    return LIST_DATASET_VARIABLES;
  }

  if (id.startsWith('books/')) return BOOK_LIST_DATASET_VARIABLES;

  if (id.startsWith('genres/')) {
    return [
      { name: 'Genre book count', unitText: 'count' },
      { name: 'Genre total ratings', unitText: 'count' },
      { name: 'Position-weighted genre points' },
    ];
  }

  if (id.startsWith('titles/')) {
    if (id.endsWith('first-char')) return [{ name: 'Title first character' }, { name: 'Book count', unitText: 'count' }];
    if (id.endsWith('last-char')) return [{ name: 'Title last character' }, { name: 'Book count', unitText: 'count' }];
    return [{ name: 'Title first word' }, { name: 'Book count', unitText: 'count' }];
  }

  if (id.startsWith('tags/')) return TAG_DATASET_VARIABLES;

  if (id === 'overall/per-field') return [{ name: 'Book detail field coverage count', unitText: 'count' }];
  if (id === 'overall/ratings-histogram') return [{ name: 'Goodreads total ratings bucket', unitText: 'count' }];
  if (id === 'overall/publication-years') return [{ name: 'Publication year', unitText: 'year' }, { name: 'Book count', unitText: 'count' }];
  if (id === 'overall/books-added') return [{ name: 'Books first seen', unitText: 'count' }];
  if (id === 'overall/book-details-added') return [{ name: 'Book details first scraped', unitText: 'count' }];
  if (id === 'overall/authors-added') return [{ name: 'Authors first seen', unitText: 'count' }];
  if (id === 'overall/author-id-boundaries') return [
    { name: 'Author ID', unitText: 'count' },
    { name: 'Possible IDs in period', unitText: 'count' },
    { name: 'Authors in DB in period', unitText: 'count' },
    { name: 'Readable (non-broken) authors in period', unitText: 'count' },
  ];

  if (id.includes('avg-ratings-histogram')) {
    return [{ name: 'Average rating', unitText: 'stars' }, { name: 'Book count', unitText: 'count' }];
  }
  if (id.includes('skewness')) return [{ name: 'Rating distribution skewness' }];
  if (id.includes('variance')) return [{ name: 'Rating distribution variance' }];
  if (id.includes('kurtosis')) return [{ name: 'Rating distribution kurtosis' }];
  if (id.includes('review-ratio')) return [{ name: 'Reviews-to-ratings ratio', unitText: 'ratio' }];
  if (id.includes('avg-rating')) return [{ name: 'Average rating', unitText: 'stars' }];

  if (id.endsWith('/ratings')) {
    return [
      { name: 'Goodreads total ratings', unitText: 'count' },
      { name: 'Average rating', unitText: 'stars' },
    ];
  }
  if (id.endsWith('/reviews')) return [{ name: 'Review count', unitText: 'count' }];
  if (id.endsWith('/currently-reading')) return [{ name: 'Currently reading count', unitText: 'count' }];
  if (id.endsWith('/to-read')) return [{ name: 'To-read count', unitText: 'count' }];
  if (id.endsWith('/edition-count')) return [{ name: 'Edition count', unitText: 'count' }];

  return [{ name: 'Goodreads statistic', unitText: 'count' }];
}

// Dataset descriptions must be 50–5000 characters for Google Dataset Search.
// The page's snippet is unique; the appended provenance boilerplate makes sure
// even short snippets clear the minimum without inventing a freshness claim.
export function datasetDescription(metaDescription: string): string {
  return truncateDescription(
    `${collapseWhitespace(metaDescription)} Generated from the Goodreads Zeitgeist local cache; scope and methodology are documented on the About page.`,
    5_000,
  );
}

const DATASET_CODE_REPOSITORY = 'https://github.com/mjfmjfmjf/goodreads-list-monitor';
const DATASET_LICENSE = 'https://creativecommons.org/licenses/by/4.0/';
const CREATOR_ENTITY_FRAGMENT = 'mitchell-j-friedman';
const CREATOR_SAME_AS = [
  'https://github.com/mjfmjfmjf',
  'https://www.goodreads.com/user/show/970632-mitchell-friedman',
  'https://www.linkedin.com/in/mitchelljfriedman/',
];

export function renderDatasetJsonLd(options: DatasetJsonLdOptions): string {
  const rootUrl = `${resolveSiteBaseUrl(options.siteBaseUrl)}/`;
  const payload = {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    // Each report is its own Dataset, so both @id and url identify that page;
    // isPartOf points to the root collection instead of duplicating url.
    '@id': `${options.url}#dataset`,
    name: options.name,
    description: datasetDescription(options.description),
    url: options.url,
    codeRepository: DATASET_CODE_REPOSITORY,
    creator: {
      '@type': 'Person',
      '@id': `${rootUrl}creator.html#${CREATOR_ENTITY_FRAGMENT}`,
      name: 'Mitchell J. Friedman',
      url: `${rootUrl}creator.html`,
      sameAs: CREATOR_SAME_AS,
    },
    dateModified: options.dateModified,
    isAccessibleForFree: true,
    license: DATASET_LICENSE,
    ...(options.isRoot
      ? {}
      : { isPartOf: { '@type': 'Dataset', '@id': `${rootUrl}#dataset`, name: 'Goodreads Zeitgeist', url: rootUrl } }),
    variableMeasured: options.variables.map((variable) => ({ '@type': 'PropertyValue', ...variable })),
  };
  // JSON.stringify does not escape '<', so a title containing '</script>' could
  // terminate the script element. Encode all angle brackets instead.
  const json = JSON.stringify(payload, null, 2).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  return `<script type="application/ld+json">\n${json}\n</script>`;
}

export function formatCount(value: number): string {
  return Number.isFinite(value) ? value.toLocaleString('en-US') : '0';
}

function renderAuthorLink(author: string, authorId: string): string {
  if (!authorId) return escapeHtml(author || '—');
  const href = `https://www.goodreads.com/author/show/${encodeURIComponent(authorId)}`;
  return `<a href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(author || authorId)}</a>`;
}

// Genre labels link the same way the genres/books-and-ratings report links its
// rows (Goodreads genre slug from the label, spaces → dashes).
function renderGenreLink(genre: string | undefined): string {
  if (!genre) return '';
  const slug = genre.toLowerCase().trim().replace(/\s+/g, '-');
  const href = `https://www.goodreads.com/genres/${encodeURIComponent(slug)}`;
  return `<a href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(genre)}</a>`;
}

export function formatGeneratedAt(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');
}

function parseCount(value: string | undefined): number {
  return parseInt((value || '0').replace(/,/g, ''), 10) || 0;
}

function parseAvg(value: string | undefined): number {
  return parseFloat(value || '0') || 0;
}

export function authorFieldValue(author: SelectedAuthor, field: AuthorReportField): number {
  switch (field) {
    case 'numRatings':
      return parseCount(author.entry.numRatings);
    case 'numReviews':
      return parseCount(author.entry.numReviews);
    case 'numShelves':
      return parseCount(author.entry.numShelves);
    case 'catalogPages':
      return author.entry.catalogPages ?? 0;
    case 'averageRating':
      return parseAvg(author.entry.averageRating);
  }
}

export interface NavStat {
  label: string;
  value: string;
}

function compactCount(value: number, suffix: 'M' | 'K'): string {
  const scaled = value / (suffix === 'M' ? 1_000_000 : 1_000);
  const text =
    suffix === 'M'
      ? scaled.toFixed(1)
      : scaled >= 100
        ? String(Math.round(scaled))
        : scaled.toFixed(1).replace(/\.0$/, '');
  return `${text}${suffix}`;
}

export function formatCompactCount(value: number): string {
  if (value >= 1_000_000) return compactCount(value, 'M');
  if (value >= 1_000) return compactCount(value, 'K');
  return formatCount(value);
}

export function navStatValue(stats: readonly NavStat[], label: string): string {
  return stats.find((stat) => stat.label === label)?.value ?? '';
}

// Scale labels for the sidebar. These follow the same identities the nav
// sections report: book_id = all editions, has a work id = editions with a
// non-empty work_id, works = representative editions, author_id = author cache rows, list_id =
// list metadata rows, list votes = active per-book list votes, distinct tags =
// distinct tag_books.tag_name values.
export function collectNavStats(): NavStat[] {
  const db = getDb();
  const count = (sql: string): number => {
    const row = db.prepare(sql).get() as { c: number | null };
    return Number(row.c ?? 0);
  };
  const values = {
    bookIds: count('SELECT COUNT(*) AS c FROM books'),
    workIdRows: count("SELECT COUNT(*) AS c FROM books WHERE work_id IS NOT NULL AND work_id != ''"),
    works: count('SELECT COUNT(*) AS c FROM books WHERE is_work_rep = 1'),
    bookDetails: count('SELECT COUNT(*) AS c FROM book_page'),
    authors: count('SELECT COUNT(*) AS c FROM authors'),
    lists: count('SELECT COUNT(*) AS c FROM list_meta'),
    listTags: count('SELECT COUNT(DISTINCT tag_name) AS c FROM list_tags'),
    listVotes: count(
      'SELECT COALESCE(SUM(votes), 0) AS c FROM list_books WHERE gone_at IS NULL AND votes IS NOT NULL',
    ),
    genres: count('SELECT COUNT(*) AS c FROM genres'),
    distinctTags: count('SELECT COUNT(DISTINCT tag_name) AS c FROM tag_books'),
  };
  return [
    { label: 'book_id', value: formatCompactCount(values.bookIds) },
    { label: 'has a work id', value: formatCompactCount(values.workIdRows) },
    { label: 'works', value: formatCompactCount(values.works) },
    { label: 'book details', value: formatCompactCount(values.bookDetails) },
    { label: 'author_id', value: formatCompactCount(values.authors) },
    { label: 'list_id', value: formatCompactCount(values.lists) },
    { label: 'list tags', value: formatCompactCount(values.listTags) },
    { label: 'list votes', value: formatCompactCount(values.listVotes) },
    { label: 'genres', value: formatCount(values.genres) },
    { label: 'distinct tags', value: formatCount(values.distinctTags) },
  ];
}

// Sidebar counters are rendered as empty placeholders and filled by the shared
// stats.js file at runtime. Keeping the values out of each page's HTML is what
// lets unchanged pages stay byte-identical (and be skipped) between publishes;
// only the counter values change, and they live in one cacheable file.
export const NAV_STAT_LABELS = [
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
] as const;

export function renderNavStatsScript(stats: readonly NavStat[]): string {
  const values: Record<string, string> = {};
  for (const stat of stats) values[stat.label] = stat.value;
  return (
    '(function () {\n' +
    `  var stats = ${JSON.stringify(values)};\n` +
    "  var nodes = document.querySelectorAll('[data-nav-stat]');\n" +
    '  for (var i = 0; i < nodes.length; i++) {\n' +
    "    var value = stats[nodes[i].getAttribute('data-nav-stat')];\n" +
    '    if (value) nodes[i].textContent = value;\n' +
    '  }\n' +
    "  var blocks = document.querySelectorAll('[data-nav-stats]');\n" +
    '  for (var j = 0; j < blocks.length; j++) blocks[j].hidden = false;\n' +
    '})();\n'
  );
}

export function renderNav(nav: NavSection[], activeId: string | null, rootPrefix = ''): string {
  const parts = ['<nav class="sidebar">', '<div class="brand">Goodreads data</div>'];
  parts.push('<div class="nav-stats" data-nav-stats aria-label="Local cache sizes" hidden>');
  for (const label of NAV_STAT_LABELS) {
    parts.push(
      `<div class="nav-stat"><span class="nav-stat-value" data-nav-stat="${escapeHtml(label)}"></span> <span class="nav-stat-label">${escapeHtml(label)}</span></div>`,
    );
  }
  parts.push('</div>');
  const renderLink = (item: NavItem): string => {
    const active = item.id === activeId ? ' class="active"' : '';
    const title = item.title ? ` title="${escapeHtml(item.title)}"` : '';
    return `<a${active}${title} href="${rootPrefix}${item.href}">${escapeHtml(item.label)}</a>`;
  };
  for (const section of nav) {
    if (section.dividerBefore) parts.push('<hr class="nav-divider">');
    // Empty sections have nothing to expand, so they stay a plain heading.
    if (section.items.length === 0) {
      parts.push('<div class="nav-section">');
      parts.push(`<div class="nav-heading">${escapeHtml(section.label)} <span class="soon">soon</span></div>`);
      parts.push('</div>');
      continue;
    }

    // No-JS expando: the section holding the active report starts open, every
    // other section starts collapsed so the sidebar stays short.
    const hasActive = activeId !== null && section.items.some((item) => item.id === activeId);
    parts.push(`<details class="nav-section"${hasActive ? ' open' : ''}>`);
    parts.push(`<summary class="nav-heading">${escapeHtml(section.label)}</summary>`);
    if (section.groups) {
      parts.push('<div class="nav-groups">');
      for (const group of section.groups) {
        parts.push('<div class="nav-group">');
        if (group.label) parts.push(`<span class="nav-group-label">${escapeHtml(group.label)}</span>`);
        for (const item of group.items) parts.push(renderLink(item));
        parts.push('</div>');
      }
      parts.push('</div>');
    } else if (section.compact) {
      parts.push('<div class="nav-inline">');
      for (const item of section.items) parts.push(renderLink(item));
      parts.push('</div>');
    } else {
      parts.push('<ul>');
      for (const item of section.items) parts.push(`<li>${renderLink(item)}</li>`);
      parts.push('</ul>');
    }
    parts.push('</details>');
  }
  parts.push('</nav>');
  return parts.join('\n');
}

export function renderAuthorTable(
  authors: SelectedAuthor[],
  sortBy: AuthorReportField,
  direction: 'asc' | 'desc' = 'desc',
): string {
  if (authors.length === 0) return '<p>No authors matched this report.</p>';

  const ordered: AuthorReportField[] = [
    sortBy,
    ...AUTHOR_FIELDS.map((field) => field.field).filter((field) => field !== sortBy),
  ];
  const labelOf = (field: AuthorReportField): string =>
    AUTHOR_FIELDS.find((candidate) => candidate.field === field)!.label;
  const rankClass = (field: AuthorReportField): string => (field === sortBy ? ' rank-metric' : '');
  const sortableHead = (field: AuthorReportField): string =>
    `<th class="num${rankClass(field)}"><button type="button" class="sort-btn" data-sort="${field}">${escapeHtml(
      labelOf(field),
    )} <span class="sort-arrow" aria-hidden="true"></span></button></th>`;

  const rows = authors.map((author, index) => {
    const values = ordered.map((field) => {
      const value = authorFieldValue(author, field);
      const text = field === 'averageRating' ? value.toFixed(2) : formatCount(value);
      return {
        value,
        cell: `<td class="num${rankClass(field)}">${text}</td>`,
        attr: `data-${AUTHOR_SORT_ATTRIBUTES[field]}="${value}"`,
      };
    });
    const cells = values.map((entry) => entry.cell).join('');
    const dataAttrs = values.map((entry) => entry.attr).join(' ');
    const name = escapeHtml(author.name || author.id);
    const href = `https://www.goodreads.com/author/show/${encodeURIComponent(author.id)}`;
    return `<tr data-author-id="${escapeHtml(author.id)}" ${dataAttrs}><td class="num">${index + 1}</td><td><a href="${href}" target="_blank" rel="noopener noreferrer">${name}</a></td>${cells}</tr>`;
  });

  const head = ordered.map(sortableHead).join('');
  return [
    `<table id="author-table" data-default-sort="${sortBy}" data-default-direction="${direction}">`,
    `<thead><tr><th class="num">#</th><th>Author</th>${head}</tr></thead>`,
    '<tbody>',
    rows.join('\n'),
    '</tbody>',
    '</table>',
  ].join('\n');
}

export const AUTHOR_SORT_SCRIPT = `
(function () {
  var table = document.querySelector('#author-table');
  if (!table) return;
  var tbody = table.querySelector('tbody');
  if (!tbody) return;
  var rows = Array.prototype.slice.call(tbody.rows);
  var key = table.getAttribute('data-default-sort') || 'numRatings';
  var dir = table.getAttribute('data-default-direction') === 'asc' ? 'asc' : 'desc';
  var dataAttrs = ${JSON.stringify(AUTHOR_SORT_ATTRIBUTES)};
  function value(row, field) {
    return Number(row.getAttribute('data-' + dataAttrs[field]) || 0);
  }
  function authorId(row) { return row.getAttribute('data-author-id') || ''; }
  function refresh() {
    Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
      var field = button.getAttribute('data-sort');
      var arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = field === key ? (dir === 'asc' ? '\\u2191' : '\\u2193') : '';
    });
  }
  function apply(field, direction) {
    key = field;
    dir = direction;
    rows.sort(function (a, b) {
      var av = value(a, field);
      var bv = value(b, field);
      if (av !== bv) return (av < bv ? -1 : 1) * (direction === 'asc' ? 1 : -1);
      return authorId(a).localeCompare(authorId(b));
    });
    rows.forEach(function (row) { tbody.appendChild(row); });
    refresh();
  }
  Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
    button.addEventListener('click', function () {
      var field = button.getAttribute('data-sort');
      apply(field, field === key && dir === 'desc' ? 'asc' : 'desc');
    });
  });
  refresh();
})();
`.trim();

export function renderOverview(nav: NavSection[], limit: number, listLimit = limit, stats: readonly NavStat[] = []): string {
  const capNote =
    listLimit === limit
      ? `Up to ${formatCount(limit)} rows per report.`
      : `Up to ${formatCount(limit)} rows per report, or ${formatCount(listLimit)} for list reports.`;
  const bookCount = navStatValue(stats, 'book_id');
  const coverage = bookCount
    ? `covering ${bookCount} books, ${navStatValue(stats, 'has a work id')} editions with a work ID, ${navStatValue(stats, 'works')} works, ${navStatValue(stats, 'author_id')} authors, and ${navStatValue(stats, 'list votes')} list votes`
    : 'from a local Goodreads database';
  const parts = [
    `<p>Goodreads Zeitgeist is a collection of site-wide Goodreads statistics ${coverage}. Reports span ratings, skewness, variance, genres, publication years, lists, and tags. ${capNote} <a href="${ABOUT_REPORT.href}">About this project</a> documents the scope and methodology.</p>`,
  ];
  for (const section of nav) {
    if (section.label === 'Overall' || section.items.length === 0) continue;
    parts.push(`<h2>${escapeHtml(section.label)}</h2>`, '<ul>');
    for (const item of section.items) {
      parts.push(`<li><a href="${item.href}">${escapeHtml(item.label)}</a></li>`);
    }
    parts.push('</ul>');
  }
  return parts.join('\n');
}

// ---------------------------------------------------------------------------
// Book aggregation
// ---------------------------------------------------------------------------

export interface TopBook {
  id: string;
  title: string;
  author: string;
  authorId: string;
  workId: string;
  // Rank metric (e.g. reviews, to-read count) plus context columns shown on
  // every top-N table, regardless of which metric was ranked.
  value: number;
  ratings: number;
  avgRating: number | null;
  // All five metric values for this edition, so every top-N table can show the
  // same sortable columns regardless of which metric produced the ranking.
  // Optional because some callers construct lightweight fixtures inline.
  metrics?: Partial<Record<BookMetricId, number | null>>;
}

export interface MetricAccumulator {
  buckets: Bucket[];
  counts: number[];
  heap: TopBook[];
  // Number of rows that actually carried a value (the histogram denominator).
  count: number;
}

export interface DerivedBook {
  id: string;
  title: string;
  author: string;
  authorId: string;
  workId: string;
  value: number;
  ratings: number;
  reviews: number;
  // Average rating from the same edition, for the skewness/variance/kurtosis
  // tables. Null when the source avg rating is missing or unparseable.
  avgRating: number | null;
}

export interface DerivedAccumulator {
  heap: DerivedBook[];
  // Rows that passed the min-ratings filter and carried a non-null stat.
  count: number;
}

export interface AvgRatingHistogramAccumulator {
  minRatings: number;
  // Books counted at this threshold (the denominator for each table's share).
  count: number;
  buckets: Record<AvgRatingHistogramStep, number[]>;
}

export interface ScopeAccumulator {
  // Total books in the scope (from `books`), used as the ratings denominator.
  total: number;
  metrics: Record<BookMetricId, MetricAccumulator>;
  derived: Record<DerivedReportId, DerivedAccumulator>;
  avgRatingHistograms: Record<string, AvgRatingHistogramAccumulator>;
}

export type Accumulators = Record<BookScopeId, ScopeAccumulator>;

interface BooksRow {
  id: string;
  title: string | null;
  author: string | null;
  author_id: string | null;
  ratings: number | null;
  avg_rating: number | null;
  published: string | null;
  is_bad: number | null;
  work_id: string | null;
  is_work_rep: number | null;
  genres: string | null;
}

export interface BookPageRow {
  id: string;
  title: string | null;
  author: string | null;
  author_id: string | null;
  work_id: string | null;
  published: string | null;
  genres: string | null;
  pages: number | null;
  is_work_rep: number | null;
  reviews_count: string | null;
  currently_reading: number | null;
  to_read: number | null;
  editions_count: number | null;
  ratings: string | number | null;
  avg_rating: number | null;
  first_seen: string | null;
  ratings_skewness: number | null;
  ratings_variance: number | null;
  ratings_kurtosis: number | null;
}

function toInt(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : parseInt(String(value).replace(/,/g, ''), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

// books.genres is a JSON array string (e.g. ["Fiction","Young Adult"]). Return
// its first non-blank entry, or '' when the column is empty/unparseable.
export function firstGenre(raw: string | null | undefined): string {
  if (!raw) return '';
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      for (const entry of parsed) {
        if (typeof entry === 'string' && entry.trim()) return entry.trim();
      }
      return '';
    }
    if (typeof parsed === 'string') return parsed.trim();
  } catch {
    // Not JSON (older/partial rows): ignore rather than surfacing a broken label.
  }
  return '';
}

type BookMetricValues = Partial<Record<BookMetricId, number | null>>;

function bookMetricValues(row: {
  ratings: unknown;
  reviews_count: unknown;
  currently_reading: unknown;
  to_read: unknown;
  editions_count: unknown;
}): BookMetricValues {
  return {
    ratings: toInt(row.ratings),
    reviews: toInt(row.reviews_count),
    'currently-reading': toInt(row.currently_reading),
    'to-read': toInt(row.to_read),
    'edition-count': toInt(row.editions_count),
  };
}

// Fall back to the ranked metric's `value` for inline fixtures that predate
// `metrics`, so the table always shows a value in its own ranked column.
function bookMetricValue(book: TopBook, id: BookMetricId, rankedId: BookMetricId): number | null {
  if (id === 'ratings') return book.ratings;
  const stored = book.metrics?.[id];
  if (stored !== undefined) return stored;
  return id === rankedId ? book.value : null;
}

function bucketIndex(value: number, buckets: Bucket[]): number {
  for (let index = 0; index < buckets.length; index++) {
    if (value <= buckets[index].max) return index;
  }
  return buckets.length - 1;
}

// Min-heap ordered worst-first (lower value, then larger id), so the root is
// always the entry most worth evicting. At render time the heap is copied and
// sorted best-first.
function compareWorstFirst(a: TopBook, b: TopBook): number {
  if (a.value !== b.value) return a.value - b.value;
  if (a.id === b.id) return 0;
  return a.id > b.id ? -1 : 1;
}

// Year reports rank by average rating, then by number of ratings, then id.
function compareYearWorstFirst(a: YearBook, b: YearBook): number {
  if (a.avgRating !== b.avgRating) return a.avgRating - b.avgRating;
  if (a.ratings !== b.ratings) return a.ratings - b.ratings;
  if (a.id === b.id) return 0;
  return a.id > b.id ? -1 : 1;
}

// Top Rated by Year ranks by number of ratings (most first), then average
// rating as a tie-break, then id.
function compareTopRatedYearWorstFirst(a: YearBook, b: YearBook): number {
  if (a.ratings !== b.ratings) return a.ratings - b.ratings;
  if (a.avgRating !== b.avgRating) return a.avgRating - b.avgRating;
  if (a.id === b.id) return 0;
  return a.id > b.id ? -1 : 1;
}

// One edition per year/work: keep the highest-ratings edition, lowest id on tie
// (the same rule as recomputeWorkReps).
function isBetterYearEdition(candidate: YearBook, current: YearBook): boolean {
  if (candidate.ratings !== current.ratings) return candidate.ratings > current.ratings;
  return Number(candidate.id) < Number(current.id);
}

// Derived reports rank by the stat in the report's direction, then by number
// of ratings (more is better), then id (smaller is better).
function compareDerivedWorstFirst(a: DerivedBook, b: DerivedBook, direction: 'asc' | 'desc'): number {
  if (a.value !== b.value) return direction === 'desc' ? a.value - b.value : b.value - a.value;
  if (a.ratings !== b.ratings) return a.ratings - b.ratings;
  if (a.id === b.id) return 0;
  return a.id > b.id ? -1 : 1;
}

function formatDerivedValue(kind: DerivedReportKind, value: number): string {
  if (kind === 'review-ratio') return value.toFixed(3);
  if (kind === 'avg-rating') return value.toFixed(2);
  return value.toFixed(4);
}

function siftUp<T>(heap: T[], index: number, compare: (a: T, b: T) => number): void {
  while (index > 0) {
    const parent = (index - 1) >> 1;
    if (compare(heap[index], heap[parent]) >= 0) break;
    [heap[index], heap[parent]] = [heap[parent], heap[index]];
    index = parent;
  }
}

function siftDown<T>(heap: T[], index: number, compare: (a: T, b: T) => number): void {
  const length = heap.length;
  for (;;) {
    const left = index * 2 + 1;
    const right = left + 1;
    let smallest = index;
    if (left < length && compare(heap[left], heap[smallest]) < 0) smallest = left;
    if (right < length && compare(heap[right], heap[smallest]) < 0) smallest = right;
    if (smallest === index) break;
    [heap[index], heap[smallest]] = [heap[smallest], heap[index]];
    index = smallest;
  }
}

function pushTop<T>(heap: T[], item: T, limit: number, compare: (a: T, b: T) => number): void {
  if (heap.length < limit) {
    heap.push(item);
    siftUp(heap, heap.length - 1, compare);
    return;
  }
  if (compare(item, heap[0]) > 0) {
    heap[0] = item;
    siftDown(heap, 0, compare);
  }
}

function addValue(acc: MetricAccumulator, value: number, book: TopBook, limit: number): void {
  acc.count++;
  acc.counts[bucketIndex(value, acc.buckets)]++;
  pushTop(acc.heap, book, limit, compareWorstFirst);
}

function derivedValue(row: BookPageRow, report: DerivedReport, ratings: number): number | null {
  switch (report.kind) {
    case 'skewness':
      return row.ratings_skewness;
    case 'variance':
      return row.ratings_variance;
    case 'kurtosis':
      return row.ratings_kurtosis;
    case 'review-ratio':
      return ratings > 0 ? (toInt(row.reviews_count) ?? 0) / ratings : null;
    case 'avg-rating': {
      const avg = row.avg_rating === null || row.avg_rating === undefined ? null : Number(row.avg_rating);
      return avg !== null && Number.isFinite(avg) && avg > 0 ? avg : null;
    }
  }
}

// Missing/non-numeric avg ratings (e.g. "Unknown") are shown as "—" and never
// counted in the histogram, matching the CLI's avg-histogram filter.
function parseAvgRating(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(String(value).replace(/,/g, ''));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function avgRatingHundredths(value: unknown): number | null {
  const avg = parseAvgRating(value);
  if (avg === null) return null;
  const hundredths = Math.round(avg * 100);
  return hundredths <= 500 ? hundredths : null;
}

function addAvgRatingHistograms(acc: ScopeAccumulator, row: BookPageRow): void {
  const ratings = toInt(row.ratings) ?? 0;
  const hundredths = avgRatingHundredths(row.avg_rating);
  if (hundredths === null) return;
  for (const report of AVG_RATING_HISTOGRAM_REPORTS) {
    if (ratings < report.minRatings) continue;
    const histogram = acc.avgRatingHistograms[report.id];
    histogram.count++;
    for (const step of AVG_RATING_HISTOGRAM_STEPS) {
      const index = Math.floor(hundredths / Math.round(step * 100));
      if (index >= 0 && index < histogram.buckets[step].length) histogram.buckets[step][index]++;
    }
  }
}

function addDerivedReports(acc: ScopeAccumulator, row: BookPageRow, limit: number): void {
  const ratings = toInt(row.ratings) ?? 0;
  for (const report of DERIVED_REPORTS) {
    if (ratings < report.minRatings) continue;
    const value = derivedValue(row, report, ratings);
    if (value === null || value === undefined || !Number.isFinite(value)) continue;
    const accumulator = acc.derived[report.id];
    accumulator.count++;
    pushTop(
      accumulator.heap,
      {
        id: String(row.id),
        title: row.title ?? '',
        author: row.author ?? '',
        authorId: row.author_id ?? '',
        workId: row.work_id ?? '',
        value,
        ratings,
        reviews: toInt(row.reviews_count) ?? 0,
        avgRating: parseAvgRating(row.avg_rating),
      },
      limit,
      (a, b) => compareDerivedWorstFirst(a, b, report.direction),
    );
  }
}

export function createAccumulators(): Accumulators {
  const makeMetrics = (): Record<BookMetricId, MetricAccumulator> => {
    const metrics = {} as Record<BookMetricId, MetricAccumulator>;
    for (const metric of BOOK_METRICS) {
      metrics[metric.id] = {
        buckets: metric.buckets,
        counts: metric.buckets.map(() => 0),
        heap: [],
        count: 0,
      };
    }
    return metrics;
  };
  const makeDerived = (): Record<DerivedReportId, DerivedAccumulator> => {
    const derived = {} as Record<DerivedReportId, DerivedAccumulator>;
    for (const report of DERIVED_REPORTS) derived[report.id] = { heap: [], count: 0 };
    return derived;
  };
  const makeAvgRatingHistograms = (): Record<string, AvgRatingHistogramAccumulator> => {
    const histograms: Record<string, AvgRatingHistogramAccumulator> = {};
    for (const report of AVG_RATING_HISTOGRAM_REPORTS) {
      const buckets = {} as Record<AvgRatingHistogramStep, number[]>;
      for (const step of AVG_RATING_HISTOGRAM_STEPS) {
        buckets[step] = new Array(Math.floor(500 / Math.round(step * 100)) + 1).fill(0);
      }
      histograms[report.id] = { minRatings: report.minRatings, count: 0, buckets };
    }
    return histograms;
  };
  return {
    'book-id': {
      total: 0,
      metrics: makeMetrics(),
      derived: makeDerived(),
      avgRatingHistograms: makeAvgRatingHistograms(),
    },
    'work-id': {
      total: 0,
      metrics: makeMetrics(),
      derived: makeDerived(),
      avgRatingHistograms: makeAvgRatingHistograms(),
    },
    works: {
      total: 0,
      metrics: makeMetrics(),
      derived: makeDerived(),
      avgRatingHistograms: makeAvgRatingHistograms(),
    },
    'works-en': {
      total: 0,
      metrics: makeMetrics(),
      derived: makeDerived(),
      avgRatingHistograms: makeAvgRatingHistograms(),
    },
  };
}

function bookPageValue(row: BookPageRow, metric: BookMetric): number | null {
  switch (metric.id) {
    case 'reviews':
      return toInt(row.reviews_count);
    case 'currently-reading':
      return toInt(row.currently_reading);
    case 'to-read':
      return toInt(row.to_read);
    case 'edition-count':
      return toInt(row.editions_count);
    default:
      return null;
  }
}

function addBookPageMetrics(acc: ScopeAccumulator, row: BookPageRow, metrics: BookMetric[], limit: number): void {
  for (const metric of metrics) {
    const value = bookPageValue(row, metric);
    if (value === null) continue;
    addValue(
      acc.metrics[metric.id],
      value,
      {
        id: String(row.id),
        title: row.title ?? '',
        author: row.author ?? '',
        authorId: row.author_id ?? '',
        workId: row.work_id ?? '',
        value,
        ratings: toInt(row.ratings) ?? 0,
        avgRating: parseAvgRating(row.avg_rating),
        metrics: bookMetricValues(row),
      },
      limit,
    );
  }
}

// `books` is huge (~18.6M rows), so the scan selects only the columns needed to
// build the histograms and pick the top-N ids. Titles/authors are resolved for
// just the surviving ids afterwards (see resolveBookTitles).
export function scanBooks(
  accumulators: Accumulators,
  limit: number,
  yearHeaps: Map<number, YearBook[]> = new Map(),
  highestRatedYearCounts: Map<number, number> = new Map(),
  publicationYearTallies: Map<string, BookPublicationYearTally> = new Map(),
): void {
  const sql =
    'SELECT id, title, author, author_id, ratings, avg_rating, published, is_bad, work_id, is_work_rep, genres FROM books';
  const yearCandidates = new Map<number, Map<string, YearBook>>();
  for (const row of streamRows<BooksRow>(sql)) {
    const value = toInt(row.ratings) ?? 0;
    const book: TopBook = {
      id: String(row.id),
      title: '',
      author: '',
      authorId: '',
      workId: row.work_id ?? '',
      value,
      ratings: value,
      avgRating: parseAvgRating(row.avg_rating),
      // `books` has no book_page fields; resolveBookMetricColumns fills the rest.
      metrics: { ratings: value },
    };

    accumulators['book-id'].total++;
    addValue(accumulators['book-id'].metrics.ratings, value, book, limit);

    const hasWorkId = row.work_id !== null && row.work_id !== '';
    if (hasWorkId) {
      accumulators['work-id'].total++;
      addValue(accumulators['work-id'].metrics.ratings, value, book, limit);
    }
    const isWorkRep = Number(row.is_work_rep) === 1;
    if (isWorkRep) {
      accumulators.works.total++;
      addValue(accumulators.works.metrics.ratings, value, book, limit);
    }

    const publishedKey = row.published ?? '';
    const publicationTally = publicationYearTallies.get(publishedKey) ?? {
      bookId: 0,
      hasWorkId: 0,
      works: 0,
    };
    publicationTally.bookId++;
    if (hasWorkId) publicationTally.hasWorkId++;
    if (isWorkRep) publicationTally.works++;
    publicationYearTallies.set(publishedKey, publicationTally);

    // Highest Rated by Year: drop flagged books, require >= 1,000 ratings, and
    // collapse editions of one work before filling the top-N heap.
    const year = parsePublishedYear(row.published);
    if (year !== null && Number(row.is_bad) !== 1 && value >= YEAR_MIN_RATINGS) {
      const avgRating = row.avg_rating === null || row.avg_rating === undefined ? null : Number(row.avg_rating);
      if (avgRating !== null && Number.isFinite(avgRating) && avgRating > 0) {
        const id = String(row.id);
        const title = row.title ?? '';
        const author = row.author ?? '';
        const authorId = row.author_id ?? '';
        const authorKey =
          row.author_id !== null && row.author_id !== '' ? row.author_id : author.trim().toLowerCase();
        const normalizedTitle = normalizeWorkTitle(title);
        const groupKey = hasWorkId
          ? `w:${row.work_id}`
          : normalizedTitle === '' || authorKey === ''
            ? `id:${id}`
            : `t:${normalizedTitle}|a:${authorKey}`;

        let candidates = yearCandidates.get(year);
        if (!candidates) {
          candidates = new Map();
          yearCandidates.set(year, candidates);
        }
        const candidate: YearBook = { id, title, author, authorId, avgRating, ratings: value, year, genre: firstGenre(row.genres) };
        const current = candidates.get(groupKey);
        if (!current || isBetterYearEdition(candidate, current)) candidates.set(groupKey, candidate);
      }
    }
  }

  for (const [year, candidates] of yearCandidates) {
    highestRatedYearCounts.set(year, candidates.size);
    const heap: YearBook[] = [];
    for (const candidate of candidates.values()) {
      pushTop(heap, candidate, YEAR_REPORT_LIMIT, compareYearWorstFirst);
    }
    yearHeaps.set(year, heap);
  }
}

// Fill in title/author for the ratings and year top-N ids collected by scanBooks.
export function resolveBookTitles(
  accumulators: Accumulators,
  yearHeaps: Map<number, YearBook[]> = new Map(),
): void {
  const ids = new Set<string>();
  for (const scope of BOOK_SCOPES) {
    for (const book of accumulators[scope.id].metrics.ratings.heap) ids.add(book.id);
  }
  for (const heap of yearHeaps.values()) {
    for (const book of heap) ids.add(book.id);
  }
  if (ids.size === 0) return;

  const idList = [...ids];
  const metadata = new Map<string, { title: string; author: string; authorId: string }>();
  const db = getDb();
  for (let offset = 0; offset < idList.length; offset += 500) {
    const chunk = idList.slice(offset, offset + 500);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT id, title, author, author_id FROM books WHERE id IN (${placeholders})`)
      .all(...chunk) as { id: string; title: string | null; author: string | null; author_id: string | null }[];
    for (const row of rows) {
      metadata.set(String(row.id), {
        title: row.title ?? '',
        author: row.author ?? '',
        authorId: row.author_id ?? '',
      });
    }
  }

  for (const scope of BOOK_SCOPES) {
    for (const book of accumulators[scope.id].metrics.ratings.heap) {
      const found = metadata.get(book.id);
      if (found) {
        book.title = found.title;
        book.author = found.author;
        book.authorId = found.authorId;
      }
    }
  }
  for (const heap of yearHeaps.values()) {
    for (const book of heap) {
      const found = metadata.get(book.id);
      if (found) {
        book.title = found.title;
        book.author = found.author;
        book.authorId = found.authorId;
      }
    }
  }
}

// Ratings heaps come from `books`, which has no book_page metrics. After both
// scans finish, fill every surviving top book from book_page with bounded
// id-chunk queries (never a full-table load, and never inside a read iterator).
export function resolveBookMetricColumns(accumulators: Accumulators): void {
  const books = new Map<string, TopBook>();
  for (const scope of BOOK_SCOPES) {
    for (const acc of Object.values(accumulators[scope.id].metrics)) {
      for (const book of acc.heap) books.set(book.id, book);
    }
  }
  if (books.size === 0) return;

  const db = getDb();
  const ids = [...books.keys()];
  for (let offset = 0; offset < ids.length; offset += 500) {
    const chunk = ids.slice(offset, offset + 500);
    const placeholders = chunk.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT bp.book_id, b.ratings, bp.reviews_count, bp.currently_reading, bp.to_read, bp.editions_count
         FROM book_page bp
         LEFT JOIN books b ON b.id = bp.book_id
         WHERE bp.book_id IN (${placeholders})`,
      )
      .all(...chunk) as Array<{
        book_id: string;
        ratings: string | number | null;
        reviews_count: string | null;
        currently_reading: number | null;
        to_read: number | null;
        editions_count: number | null;
      }>;
    for (const row of rows) {
      const book = books.get(String(row.book_id));
      if (book) book.metrics = { ...book.metrics, ...bookMetricValues(row) };
    }
  }
}

export function scanBookPages(accumulators: Accumulators, limit: number): void {
  const sql = `
    SELECT bp.book_id AS id, bp.reviews_count, bp.currently_reading, bp.to_read, bp.editions_count,
           bp.ratings_skewness, bp.ratings_variance, bp.ratings_kurtosis,
           b.title, b.author, b.author_id, b.work_id, b.is_work_rep, b.ratings, b.avg_rating
    FROM book_page bp
    JOIN books b ON b.id = bp.book_id
  `;
  const bookPageMetrics = BOOK_METRICS.filter((metric) => metric.source === 'book_page');
  for (const row of streamRows<BookPageRow>(sql)) {
    addBookPageMetrics(accumulators['book-id'], row, bookPageMetrics, limit);
    addDerivedReports(accumulators['book-id'], row, limit);
    addAvgRatingHistograms(accumulators['book-id'], row);
    const hasWorkId = row.work_id !== null && row.work_id !== '';
    if (hasWorkId) {
      addBookPageMetrics(accumulators['work-id'], row, bookPageMetrics, limit);
      addDerivedReports(accumulators['work-id'], row, limit);
      addAvgRatingHistograms(accumulators['work-id'], row);
    }
    if (Number(row.is_work_rep) === 1) {
      addBookPageMetrics(accumulators.works, row, bookPageMetrics, limit);
      addDerivedReports(accumulators.works, row, limit);
      addAvgRatingHistograms(accumulators.works, row);
    }
  }
}

// Works (English): one row per work_id, choosing the highest-ratings edition
// whose book_page.language is exactly 'English'. Works with no known English
// edition are excluded (language coverage is partial; the top of the report is
// reliable, the long tail is not). The window function picks the edition; the
// title+author dedupe then collapses Goodreads' occasional duplicate work_ids
// (e.g. Harry Potter #3).
const ENGLISH_WORKS_SQL = `
  WITH english AS (
    SELECT b.id, b.title, b.author, b.author_id, b.work_id, b.published, b.ratings, b.avg_rating,
            b.genres, b.pages, b.first_seen,
           0 AS is_work_rep,
           bp.reviews_count, bp.currently_reading, bp.to_read, bp.editions_count,
           bp.ratings_skewness, bp.ratings_variance, bp.ratings_kurtosis,
           ROW_NUMBER() OVER (
             PARTITION BY b.work_id
             ORDER BY b.ratings DESC, CAST(b.id AS INTEGER) ASC
           ) AS rn
    FROM book_page bp
    JOIN books b ON b.id = bp.book_id
    WHERE bp.language = 'English'
      AND b.work_id IS NOT NULL AND b.work_id != ''
  )
  SELECT id, title, author, author_id, work_id, published, ratings, avg_rating, is_work_rep, genres, pages, first_seen,
         reviews_count, currently_reading, to_read, editions_count,
         ratings_skewness, ratings_variance, ratings_kurtosis
  FROM english
  WHERE rn = 1
`;

export function normalizeWorkTitle(title: string): string {
  return stripTitleSuffix(title)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isBetterWorkRow(candidate: BookPageRow, current: BookPageRow): boolean {
  const candidateRatings = toInt(candidate.ratings) ?? 0;
  const currentRatings = toInt(current.ratings) ?? 0;
  if (candidateRatings !== currentRatings) return candidateRatings > currentRatings;
  return Number(candidate.id) < Number(current.id);
}

// Collapse duplicate work_ids that share a normalized title and author. The
// best (most ratings, then lowest id) edition survives. Rows without a usable
// title keep their own work_id key so unrelated untitled rows never collapse.
function englishWorkKey(row: BookPageRow): string {
  const title = normalizeWorkTitle(row.title ?? '');
  const authorKey = row.author_id || (row.author ?? '').trim().toLowerCase();
  return title ? `${title}|${authorKey}` : `work:${row.work_id ?? row.id}`;
}

export function dedupeEnglishWorks(rows: BookPageRow[]): BookPageRow[] {
  const best = new Map<string, BookPageRow>();
  for (const row of rows) {
    const key = englishWorkKey(row);
    const current = best.get(key);
    if (!current || isBetterWorkRow(row, current)) best.set(key, row);
  }
  return [...best.values()];
}

export const LONGEST_WORKS_REPORT_LIMIT = 1000;

export interface LongestWorkRow {
  id: string;
  title: string;
  author: string;
  authorId: string;
  workId: string;
  genre: string;
  pages: number;
  ratings: number;
  avgRating: number | null;
}

export interface LongestWorksCollector {
  works: LongestWorkRow[];
  total: number;
}

export interface RecentlyDiscoveredRow {
  id: string;
  workId: string;
  title: string;
  author: string;
  authorId: string;
  firstSeen: string;
  ratings: number;
  avgRating: number | null;
  bookRows?: number;
}

export interface RecentlyDiscoveredCollector {
  rowsByReportId: Record<string, RecentlyDiscoveredRow[]>;
}

// Worst-first ordering for the bounded top-N heap: fewer pages is worse, then
// fewer ratings, then a larger id.
function compareLongestWorkWorstFirst(a: LongestWorkRow, b: LongestWorkRow): number {
  if (a.pages !== b.pages) return a.pages - b.pages;
  if (a.ratings !== b.ratings) return a.ratings - b.ratings;
  if (a.id === b.id) return 0;
  return a.id > b.id ? -1 : 1;
}

// Rank the same representative editions the Works (English) reports use — one
// row per English work after dedupeEnglishWorks — by that edition's page count.
// Works without a positive page count are skipped.
function compareRecentlyDiscoveredWorstFirst(a: RecentlyDiscoveredRow, b: RecentlyDiscoveredRow): number {
  if (a.firstSeen !== b.firstSeen) return a.firstSeen < b.firstSeen ? -1 : 1;
  if (a.id === b.id) return 0;
  return Number(a.id) < Number(b.id) ? -1 : 1;
}

export function collectRecentlyDiscoveredEnglishWorks(
  works: BookPageRow[],
  limit: number = RECENTLY_DISCOVERED_LIMIT,
  minRatings: number = RECENTLY_DISCOVERED_MIN_RATINGS,
  maxRatings: number | null = null,
): RecentlyDiscoveredRow[] {
  const heap: RecentlyDiscoveredRow[] = [];
  for (const row of works) {
    const firstSeen = row.first_seen;
    if (!firstSeen) continue;
    const ratings = toInt(row.ratings) ?? 0;
    if (ratings < minRatings) continue;
    if (maxRatings !== null && ratings > maxRatings) continue;
    pushTop(
      heap,
      {
        id: String(row.id),
        workId: row.work_id ?? '',
        title: row.title ?? '',
        author: row.author ?? '',
        authorId: row.author_id ?? '',
        firstSeen,
        ratings,
        avgRating: parseAvgRating(row.avg_rating),
      },
      limit,
      compareRecentlyDiscoveredWorstFirst,
    );
  }
  return [...heap].sort((a, b) => compareRecentlyDiscoveredWorstFirst(b, a));
}

export function collectLongestWorks(
  works: BookPageRow[],
  limit: number = LONGEST_WORKS_REPORT_LIMIT,
): LongestWorksCollector {
  const heap: LongestWorkRow[] = [];
  let total = 0;
  for (const row of works) {
    const pages = toInt(row.pages);
    if (pages === null || pages <= 0) continue;
    total++;
    pushTop(
      heap,
      {
        id: String(row.id),
        title: row.title ?? '',
        author: row.author ?? '',
        authorId: row.author_id ?? '',
        workId: row.work_id ?? '',
        genre: firstGenre(row.genres),
        pages,
        ratings: toInt(row.ratings) ?? 0,
        avgRating: parseAvgRating(row.avg_rating),
      },
      limit,
      compareLongestWorkWorstFirst,
    );
  }
  const ordered = [...heap].sort((a, b) => compareLongestWorkWorstFirst(b, a));
  return { works: ordered, total };
}

export function scanEnglishWorks(
  accumulators: Accumulators,
  limit: number,
  topRatedYearHeaps: Map<number, YearBook[]> = new Map(),
  topRatedYearCounts: Map<number, number> = new Map(),
  englishPublicationYearCounts: Map<string, number> = new Map(),
  longestWorks: LongestWorksCollector | null = null,
  pageFrequency: Map<number, number> | null = null,
  recentlyDiscovered: RecentlyDiscoveredCollector | null = null,
): void {
  const acc = accumulators['works-en'];
  const bookPageMetrics = BOOK_METRICS.filter((metric) => metric.source === 'book_page');
  const yearCandidates = new Map<number, Map<string, YearBook>>();
  const works = dedupeEnglishWorks([...streamRows<BookPageRow>(ENGLISH_WORKS_SQL)]);
  if (pageFrequency) {
    // Keep the page-count histogram on exactly the same pool as the
    // longest-works report: one deduped representative English edition per work.
    for (const row of works) {
      const pages = toInt(row.pages);
      if (pages !== null && pages > 0) pageFrequency.set(pages, (pageFrequency.get(pages) ?? 0) + 1);
    }
  }
  if (recentlyDiscovered) {
    recentlyDiscovered.rowsByReportId = Object.fromEntries(
      RECENTLY_DISCOVERED_REPORTS.map((report) => [
        report.id,
        collectRecentlyDiscoveredEnglishWorks(works, RECENTLY_DISCOVERED_LIMIT, report.minRatings, report.maxRatings),
      ]),
    ) as Record<string, RecentlyDiscoveredRow[]>;
  }
  if (longestWorks) {
    const collected = collectLongestWorks(works);
    longestWorks.works = collected.works;
    longestWorks.total = collected.total;
  }
  for (const row of works) {
    const value = toInt(row.ratings) ?? 0;
    acc.total++;
    const publishedKey = row.published ?? '';
    englishPublicationYearCounts.set(
      publishedKey,
      (englishPublicationYearCounts.get(publishedKey) ?? 0) + 1,
    );
    addValue(
      acc.metrics.ratings,
      value,
      {
        id: String(row.id),
        title: row.title ?? '',
        author: row.author ?? '',
        authorId: row.author_id ?? '',
        workId: row.work_id ?? '',
        value,
        ratings: value,
        avgRating: parseAvgRating(row.avg_rating),
        metrics: bookMetricValues(row),
      },
      limit,
    );
    addBookPageMetrics(acc, row, bookPageMetrics, limit);
    addDerivedReports(acc, row, limit);
    addAvgRatingHistograms(acc, row);

    // Top Rated by Year: same one-work-per-page rule as the English works
    // report, but bucketed by the selected edition's publication year and
    // ranked by ratings count (no minimum floor).
    const year = parsePublishedYear(row.published);
    if (year !== null) {
      const candidate: YearBook = {
        id: String(row.id),
        title: row.title ?? '',
        author: row.author ?? '',
        authorId: row.author_id ?? '',
        avgRating: parseAvgRating(row.avg_rating) ?? 0,
        ratings: value,
        year,
        genre: firstGenre(row.genres),
      };
      let candidates = yearCandidates.get(year);
      if (!candidates) {
        candidates = new Map();
        yearCandidates.set(year, candidates);
      }
      const key = englishWorkKey(row);
      if (!candidates.has(key)) candidates.set(key, candidate);
    }
  }

  for (const [year, candidates] of yearCandidates) {
    topRatedYearCounts.set(year, candidates.size);
    const heap: YearBook[] = [];
    for (const candidate of candidates.values()) {
      pushTop(heap, candidate, YEAR_REPORT_LIMIT, compareTopRatedYearWorstFirst);
    }
    topRatedYearHeaps.set(year, heap);
  }
}

// ---------------------------------------------------------------------------
// Book rendering
// ---------------------------------------------------------------------------

function scopeUnitLabel(scopeId: BookScopeId): string {
  if (scopeId === 'book-id') return 'Book IDs';
  if (scopeId === 'work-id') return 'Work IDs';
  return 'works';
}

export function renderHistogram(acc: MetricAccumulator, total: number): string {
  const rows = acc.buckets.map((bucket, index) => {
    const count = acc.counts[index];
    const share = total > 0 ? ((count / total) * 100).toFixed(1) : '0.0';
    return `<tr><td>${escapeHtml(bucket.label)}</td><td class="num">${formatCount(count)}</td><td class="num">${share}%</td></tr>`;
  });
  return [
    '<table>',
    '<thead><tr><th>Range</th><th class="num">Books</th><th class="num">Share</th></tr></thead>',
    '<tbody>',
    rows.join('\n'),
    '</tbody>',
    '</table>',
  ].join('\n');
}

// Row data attributes for the client-side sort script. Kebab-case ids match
// the metric ids used by the CLI and the nav/url paths.
export const BOOK_METRIC_SORT_ATTRIBUTES: Record<BookMetricId | 'avgRating', string> = {
  ratings: 'ratings',
  reviews: 'reviews',
  'currently-reading': 'currently-reading',
  'to-read': 'to-read',
  'edition-count': 'edition-count',
  avgRating: 'avg-rating',
};

export function renderTopBooks(heap: TopBook[], metric: BookMetric, showWorkId: boolean): string {
  if (heap.length === 0) return '<p>No books with this metric.</p>';

  const books = [...heap].sort((a, b) => compareWorstFirst(b, a));
  const sortableHead = (id: BookMetricId | 'avgRating', label: string, ranked = false): string =>
    `<th class="num${ranked ? ' rank-metric' : ''}"><button type="button" class="sort-btn" data-sort="${id}">${escapeHtml(
      label,
    )} <span class="sort-arrow" aria-hidden="true"></span></button></th>`;

  const rows = books.map((book, index) => {
    const title = escapeHtml(book.title || book.id);
    const href = `https://www.goodreads.com/book/show/${encodeURIComponent(book.id)}`;
    const author = renderAuthorLink(book.author, book.authorId);
    const workCell = showWorkId
      ? `<td>${
          book.workId
            ? `<a href="https://www.goodreads.com/work/editions/${encodeURIComponent(book.workId)}" target="_blank" rel="noopener noreferrer">${escapeHtml(book.workId)}</a>`
            : '—'
        }</td>`
      : '';
    const values = BOOK_METRICS.map((candidate) => {
      const value = bookMetricValue(book, candidate.id, metric.id);
      return {
        value,
        cell: `<td class="num${candidate.id === metric.id ? ' rank-metric' : ''}">${
          value === null ? '—' : formatCount(value)
        }</td>`,
      };
    });
    const metricCells = values.map((entry) => entry.cell).join('');
    const dataAttrs = values
      .map(
        (entry, i) =>
          `data-${BOOK_METRIC_SORT_ATTRIBUTES[BOOK_METRICS[i].id]}="${entry.value === null ? '' : entry.value}"`,
      )
      .join(' ');
    const avgRating = book.avgRating === null ? '—' : book.avgRating.toFixed(2);
    return `<tr data-book-id="${escapeHtml(book.id)}" ${dataAttrs} data-avg-rating="${
      book.avgRating === null ? '' : book.avgRating.toFixed(2)
    }"><td class="num">${index + 1}</td><td><a href="${href}" target="_blank" rel="noopener noreferrer">${title}</a></td><td>${author}</td>${workCell}${metricCells}<td class="num">${avgRating}</td></tr>`;
  });
  const workHead = showWorkId ? '<th>Work ID</th>' : '';
  const metricHeads = BOOK_METRICS.map((candidate) =>
    sortableHead(candidate.id, candidate.label, candidate.id === metric.id),
  ).join('');
  return [
    `<table id="top-books-table" data-default-sort="${metric.id}">`,
    `<thead><tr><th class="num">#</th><th>Title</th><th>Author</th>${workHead}${metricHeads}${sortableHead(
      'avgRating',
      'Avg rating',
    )}</tr></thead>`,
    '<tbody>',
    rows.join('\n'),
    '</tbody>',
    '</table>',
  ].join('\n');
}

export const BOOK_METRIC_SORT_SCRIPT = `
(function () {
  var table = document.querySelector('#top-books-table');
  if (!table) return;
  var tbody = table.querySelector('tbody');
  if (!tbody) return;
  var rows = Array.prototype.slice.call(tbody.rows);
  var key = table.getAttribute('data-default-sort') || 'ratings';
  var dir = 'desc';
  var dataAttrs = ${JSON.stringify(BOOK_METRIC_SORT_ATTRIBUTES)};
  function value(row, field) {
    var raw = row.getAttribute('data-' + dataAttrs[field]);
    return raw === null || raw === '' ? null : Number(raw);
  }
  function bookId(row) { return row.getAttribute('data-book-id') || ''; }
  function refresh() {
    Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
      var field = button.getAttribute('data-sort');
      var arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = field === key ? (dir === 'asc' ? '\\u2191' : '\\u2193') : '';
    });
  }
  function apply(field, direction) {
    key = field;
    dir = direction;
    rows.sort(function (a, b) {
      var av = value(a, field);
      var bv = value(b, field);
      if (av === null && bv !== null) return 1;
      if (bv === null && av !== null) return -1;
      if (av !== null && bv !== null && av !== bv) {
        return (av < bv ? -1 : 1) * (direction === 'asc' ? 1 : -1);
      }
      return bookId(a).localeCompare(bookId(b));
    });
    rows.forEach(function (row) { tbody.appendChild(row); });
    refresh();
  }
  Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
    button.addEventListener('click', function () {
      var field = button.getAttribute('data-sort');
      apply(field, field === key && dir === 'desc' ? 'asc' : 'desc');
    });
  });
  refresh();
})();
`.trim();

export function renderBookMetricPage(scope: BookScope, metric: BookMetric, acc: ScopeAccumulator, limit: number): string {
  const metricAcc = acc.metrics[metric.id];
  const showWorkId = scope.id !== 'book-id';
  const denominator = metric.source === 'books' ? acc.total : metricAcc.count;
  const parts: string[] = [];

  const unit = scopeUnitLabel(scope.id);
  if (metric.source === 'books') {
    parts.push(`<p>${formatCount(acc.total)} ${unit} in scope.</p>`);
  } else {
    parts.push(
      `<p>Based on ${formatCount(metricAcc.count)} books with ${escapeHtml(metric.label.toLowerCase())} data (of ${formatCount(acc.total)} ${unit} in scope).</p>`,
    );
  }

  parts.push('<h2>Distribution</h2>');
  parts.push(renderHistogram(metricAcc, denominator));
  parts.push(`<h2>Top ${formatCount(Math.min(limit, metricAcc.heap.length))}</h2>`);
  parts.push(renderTopBooks(metricAcc.heap, metric, showWorkId));
  return parts.join('\n');
}

// Row data attributes for the client-side sort on the highest review ratio
// reports. The ratio keeps full precision in the attribute so sorting is not
// tied to the three-decimal display value.
export type DerivedSortField = 'ratio' | 'reviews' | 'ratings';

export const DERIVED_SORT_ATTRIBUTES: Record<DerivedSortField, string> = {
  ratio: 'ratio',
  reviews: 'reviews',
  ratings: 'ratings',
};

export const DERIVED_SORT_SCRIPT = `
(function () {
  var table = document.querySelector('#derived-table');
  if (!table) return;
  var tbody = table.querySelector('tbody');
  if (!tbody) return;
  var rows = Array.prototype.slice.call(tbody.rows);
  var key = table.getAttribute('data-default-sort') || 'ratio';
  var dir = table.getAttribute('data-default-direction') === 'asc' ? 'asc' : 'desc';
  var dataAttrs = ${JSON.stringify(DERIVED_SORT_ATTRIBUTES)};
  function value(row, field) {
    var raw = row.getAttribute('data-' + dataAttrs[field]);
    return raw === null || raw === '' ? null : Number(raw);
  }
  function bookId(row) { return row.getAttribute('data-book-id') || ''; }
  function refresh() {
    Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
      var field = button.getAttribute('data-sort');
      var arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = field === key ? (dir === 'asc' ? '\\u2191' : '\\u2193') : '';
    });
  }
  function apply(field, direction) {
    key = field;
    dir = direction;
    rows.sort(function (a, b) {
      var av = value(a, field);
      var bv = value(b, field);
      if (av === null && bv !== null) return 1;
      if (bv === null && av !== null) return -1;
      if (av !== null && bv !== null && av !== bv) {
        return (av < bv ? -1 : 1) * (direction === 'asc' ? 1 : -1);
      }
      return bookId(a).localeCompare(bookId(b));
    });
    rows.forEach(function (row) { tbody.appendChild(row); });
    refresh();
  }
  Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
    button.addEventListener('click', function () {
      var field = button.getAttribute('data-sort');
      apply(field, field === key && dir === 'desc' ? 'asc' : 'desc');
    });
  });
  refresh();
})();
`.trim();

export function renderDerivedTable(heap: DerivedBook[], report: DerivedReport, showWorkId: boolean): string {
  if (heap.length === 0) return '<p>No books matched this report.</p>';

  // The distribution-stat reports (skewness/variance/kurtosis) show the source
  // edition's average rating instead of its Work ID. Other derived reports keep
  // the scope-driven Work ID column.
  const isRatioReport = report.kind === 'review-ratio';
  const isDistributionStat =
    report.kind === 'skewness' || report.kind === 'variance' || report.kind === 'kurtosis';
  const showWorkIdColumn = showWorkId && !isDistributionStat;
  const sortableHead = (field: DerivedSortField, label: string): string =>
    `<th class="num${field === 'ratio' ? ' rank-metric' : ''}"><button type="button" class="sort-btn" data-sort="${field}">${escapeHtml(
      label,
    )} <span class="sort-arrow" aria-hidden="true"></span></button></th>`;

  const books = [...heap].sort((a, b) => compareDerivedWorstFirst(b, a, report.direction));
  const rows = books.map((book, index) => {
    const title = escapeHtml(book.title || book.id);
    const href = `https://www.goodreads.com/book/show/${encodeURIComponent(book.id)}`;
    const author = renderAuthorLink(book.author, book.authorId);
    const workCell = showWorkIdColumn
      ? `<td>${
          book.workId
            ? `<a href="https://www.goodreads.com/work/editions/${encodeURIComponent(book.workId)}" target="_blank" rel="noopener noreferrer">${escapeHtml(book.workId)}</a>`
            : '—'
        }</td>`
      : '';
    const sortDataAttrs = isRatioReport
      ? ` data-book-id="${escapeHtml(book.id)}" data-ratio="${book.value}" data-reviews="${book.reviews}" data-ratings="${book.ratings}"`
      : '';
    const valueCell = `<td class="num${isRatioReport ? ' rank-metric' : ''}">${formatDerivedValue(
      report.kind,
      book.value,
    )}</td>`;
    const avgRatingCell = isDistributionStat
      ? `<td class="num">${book.avgRating === null || book.avgRating === undefined ? '—' : book.avgRating.toFixed(2)}</td>`
      : '';
    const reviewsCell = isRatioReport ? `<td class="num">${formatCount(book.reviews)}</td>` : '';
    return `<tr${sortDataAttrs}><td class="num">${index + 1}</td><td><a href="${href}" target="_blank" rel="noopener noreferrer">${title}</a></td><td>${author}</td>${workCell}${valueCell}${avgRatingCell}${reviewsCell}<td class="num">${formatCount(book.ratings)}</td></tr>`;
  });
  const workHead = showWorkIdColumn ? '<th>Work ID</th>' : '';
  const avgRatingHead = isDistributionStat ? '<th class="num">Avg rating</th>' : '';
  const valueHead = isRatioReport
    ? sortableHead('ratio', report.valueLabel)
    : `<th class="num">${escapeHtml(report.valueLabel)}</th>`;
  const reviewsHead = isRatioReport ? sortableHead('reviews', 'Reviews') : '';
  const ratingsHead = isRatioReport
    ? sortableHead('ratings', '# ratings')
    : '<th class="num"># ratings</th>';
  const tableAttrs = isRatioReport
    ? ` id="derived-table" data-default-sort="ratio" data-default-direction="${report.direction}"`
    : '';
  return [
    `<table${tableAttrs}>`,
    `<thead><tr><th class="num">#</th><th>Title</th><th>Author</th>${workHead}${valueHead}${avgRatingHead}${reviewsHead}${ratingsHead}</tr></thead>`,
    '<tbody>',
    rows.join('\n'),
    '</tbody>',
    '</table>',
  ].join('\n');
}

export function renderDerivedPage(scope: BookScope, report: DerivedReport, acc: ScopeAccumulator, limit: number): string {
  const derived = acc.derived[report.id];
  const intro = `Based on ${formatCount(derived.count)} books with ${report.dataLabel} data and at least ${formatCount(report.minRatings)} ratings (of ${formatCount(acc.total)} ${scopeUnitLabel(scope.id)} in scope).`;
  return [
    `<p>${escapeHtml(intro)}</p>`,
    `<h2>Top ${formatCount(Math.min(limit, derived.heap.length))}</h2>`,
    renderDerivedTable(derived.heap, report, scope.id !== 'book-id'),
  ].join('\n');
}

// Static "toggle" between the all-language and English-only works views. Both
// scopes live one directory under the output root, so the sibling path is
// always `../<other-scope>/<same-report>.html`.
export function renderScopeToggle(scope: BookScope, reportId: string): string {
  if (scope.id !== 'works' && scope.id !== 'works-en') return '';
  const allLanguages =
    scope.id === 'works'
      ? '<strong>All languages</strong>'
      : `<a href="../works/${reportId}.html">All languages</a>`;
  const english =
    scope.id === 'works-en'
      ? '<strong>English only</strong>'
      : `<a href="../works-en/${reportId}.html">English only</a>`;
  return `<p class="scope-toggle">View: ${allLanguages} · ${english}</p>`;
}

// Title labels (first character, first word) and publisher names link to their
// Listopia tag page only when the normalized label is a known list_tags.tag_name.
// Tag names/slugs are lowercased with spaces collapsed to dashes.
function renderTagLabel(label: string, tagNames?: ReadonlySet<string>): string {
  const text = escapeHtml(label);
  if (!tagNames) return text;
  const tag = label.toLowerCase().trim().replace(/\s+/g, '-');
  if (!tagNames.has(tag)) return text;
  const href = `https://www.goodreads.com/list/tag/${encodeURIComponent(tag)}`;
  return `<a href="${href}" target="_blank" rel="noopener noreferrer">${text}</a>`;
}

export function renderFrequencyPage(
  intro: string,
  values: { label: string; count: number }[],
  total: number,
  heading: string,
  tagNames?: ReadonlySet<string>,
): string {
  const rows = values.map((value) => {
    const share = total > 0 ? ((value.count / total) * 100).toFixed(1) : '0.0';
    return `<tr><td>${renderTagLabel(value.label, tagNames)}</td><td class="num">${formatCount(value.count)}</td><td class="num">${share}%</td></tr>`;
  });
  return [
    `<p>${escapeHtml(intro)}</p>`,
    '<table>',
    `<thead><tr><th>${escapeHtml(heading)}</th><th class="num">Books</th><th class="num">Share</th></tr></thead>`,
    '<tbody>',
    rows.join('\n'),
    '</tbody>',
    '</table>',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Lists aggregation / rendering
// ---------------------------------------------------------------------------

interface ListMetaDbRow {
  list_id: string;
  title: string | null;
  num_books: number | null;
  num_voters: number | null;
  num_likes: number | null;
  created_at: string | null;
  creator_id: string | null;
  creator_name: string | null;
  is_static: number | null;
}

interface ListUpdatedDbRow {
  list_id: string;
  title: string | null;
  num_books: number | null;
  num_voters: number | null;
  num_likes: number | null;
  created_at: string | null;
  creator_id: string | null;
  creator_name: string | null;
  num_changed: number | null;
  last_changed: string;
}

// `list_meta` holds the sidebar header of every list read (~26k rows), while
// `list_scrapes.list_name` is the only reliable title source (`lists` only has
// a few hundred rows). Both are small enough to load whole.
export function loadListRows(): ListRow[] {
  const rows = getDb()
    .prepare(
      `SELECT m.list_id, s.list_name AS title, m.num_books, m.num_voters, m.num_likes,
              m.created_at, m.creator_id, m.creator_name, m.is_static
       FROM list_meta m
       LEFT JOIN list_scrapes s ON s.list_id = m.list_id`,
    )
    .all() as ListMetaDbRow[];
  return rows.map((row) => ({
    listId: String(row.list_id),
    title: row.title || String(row.list_id),
    numBooks: toInt(row.num_books) ?? 0,
    numVoters: toInt(row.num_voters) ?? 0,
    numLikes: toInt(row.num_likes),
    createdAt: row.created_at || null,
    creatorId: row.creator_id || null,
    creatorName: row.creator_name || null,
    isStatic: Number(row.is_static) === 1,
  }));
}

// ---------------------------------------------------------------------------
// List histograms: one page for the size/popularity/creator distributions.
// ---------------------------------------------------------------------------

export const LIST_HISTOGRAMS_REPORT = {
  id: 'lists/histograms',
  title: 'Lists — Histograms',
  navLabel: 'Histograms',
} as const;

export interface ListHistogramSourceRow {
  numBooks: number | null;
  numVoters: number | null;
  numLikes: number | null;
  createdAt: string | null;
  creatorId: string | null;
}

// Read raw values: loadListRows() coerces NULL book/voter counts to 0, which
// would silently fold "unknown" into the lowest bucket.
export function loadListHistogramSourceRows(): ListHistogramSourceRow[] {
  const rows = getDb()
    .prepare('SELECT num_books, num_voters, num_likes, created_at, creator_id FROM list_meta')
    .all() as any[];
  return rows.map((row) => ({
    numBooks: toInt(row.num_books),
    numVoters: toInt(row.num_voters),
    numLikes: toInt(row.num_likes),
    createdAt: typeof row.created_at === 'string' ? row.created_at : null,
    creatorId: row.creator_id ? String(row.creator_id) : null,
  }));
}

export type ListHistogramBound = number | { max: number; label: string };

export interface ListHistogramBucket {
  label: string;
  min: number;      // inclusive
  max: number | null; // exclusive; null = no upper bound
  count: number;
}

export interface ListHistogramSummary {
  buckets: ListHistogramBucket[];
  total: number; // observations with a usable value
  missing: number; // source rows without a value (or lists without a creator)
  minObserved: number | null;
  maxObserved: number | null;
}

export interface ListYearHistogramRow {
  year: number;
  count: number;
}

export interface ListHistograms {
  totalLists: number;
  books: ListHistogramSummary;
  voters: ListHistogramSummary;
  likes: ListHistogramSummary;
  creators: ListHistogramSummary;
  years: ListYearHistogramRow[];
  unknownYears: number;
}

const hundredsUpTo = (max: number): number[] =>
  Array.from({ length: max / 100 }, (_, i) => (i + 1) * 100);
const thousandsFromTo = (from: number, to: number): number[] =>
  Array.from({ length: (to - from) / 1000 + 1 }, (_, i) => from + i * 1000);

// Most lists are small (77% have <100 books, 92% <100 voters), so the low end
// gets finer bands; above 100 the original requested boundaries apply. A bound
// may carry an explicit label where an upper-exclusive range would read oddly.
export const LIST_BOOK_HISTOGRAM_BOUNDS: ListHistogramBound[] = [
  10, 25, 50, 100, ...hundredsUpTo(1000).filter((n) => n >= 200),
  ...thousandsFromTo(2000, 10000), 20000, 30000, 50000, Infinity,
];
export const LIST_VOTER_HISTOGRAM_BOUNDS: ListHistogramBound[] = [
  10, 25, 50, 100, ...hundredsUpTo(1000).filter((n) => n >= 200),
  ...thousandsFromTo(2000, 10000), 20000, 50000, 100000, Infinity,
];
export const LIST_LIKE_HISTOGRAM_BOUNDS: ListHistogramBound[] = [
  { max: 1, label: '0' }, { max: 10, label: '1-9' }, 25, 50, 100,
  ...hundredsUpTo(1000).filter((n) => n >= 200),
  ...thousandsFromTo(2000, 10000), 20000, Infinity,
];
export const LIST_CREATOR_HISTOGRAM_BOUNDS: ListHistogramBound[] = [
  { max: 2, label: '1' }, { max: 10, label: '2-9' }, 20, 30, 40, 50, 60, 70, 80, 90, 100,
  ...hundredsUpTo(1000).filter((n) => n > 100), Infinity,
];

const formatListBound = (value: number): string =>
  value >= 1000 && value % 1000 === 0 ? `${value / 1000}k` : String(value);

// Buckets are returned largest-first, matching the report's top-down layout.
export function buildListHistogramBuckets(bounds: ListHistogramBound[]): ListHistogramBucket[] {
  const normalized = bounds.map((bound) =>
    typeof bound === 'number' ? { max: bound, label: undefined } : bound);
  return normalized.map((bound, i) => {
    const max = bound.max;
    const min = i === 0 ? 0 : normalized[i - 1].max;
    const label = bound.label ?? (i === 0
      ? `<${formatListBound(max)}`
      : max === Infinity
        ? `>${formatListBound(min)}`
        : `${formatListBound(min)}-${formatListBound(max)}`);
    return { label, min, max: max === Infinity ? null : max, count: 0 };
  }).reverse();
}

export function buildListHistogram(
  values: number[],
  bounds: ListHistogramBound[],
  missing = 0,
): ListHistogramSummary {
  const buckets = buildListHistogramBuckets(bounds);
  const usable = values.filter((v) => Number.isFinite(v) && v >= 0);
  let minObserved: number | null = null;
  let maxObserved: number | null = null;
  for (const value of usable) {
    // Incremental min/max: spreading 100k+ values into Math.min overflows the
    // stack on the real list_meta table.
    if (minObserved === null || value < minObserved) minObserved = value;
    if (maxObserved === null || value > maxObserved) maxObserved = value;
    for (const bucket of buckets) {
      if (value >= bucket.min && (bucket.max === null || value < bucket.max)) {
        bucket.count++;
        break;
      }
    }
  }
  return {
    buckets,
    total: usable.length,
    missing: values.length - usable.length + missing,
    minObserved,
    maxObserved,
  };
}

// Counts lists per year from the normalized `created_at` (YYYY-MM-DD). Raw-only
// dates without a year cannot be placed and are reported as unknown.
export function buildListYearHistogram(rows: ListHistogramSourceRow[]): {
  years: ListYearHistogramRow[];
  unknownYears: number;
} {
  const counts = new Map<number, number>();
  let unknownYears = 0;
  for (const row of rows) {
    const match = row.createdAt?.match(/^(\d{4})(?:-|$)/);
    const year = match ? Number(match[1]) : NaN;
    if (!Number.isFinite(year)) {
      unknownYears++;
      continue;
    }
    counts.set(year, (counts.get(year) ?? 0) + 1);
  }
  return {
    years: [...counts.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([year, count]) => ({ year, count })),
    unknownYears,
  };
}

export function buildListHistograms(rows: ListHistogramSourceRow[]): ListHistograms {
  const values = (field: 'numBooks' | 'numVoters' | 'numLikes'): number[] =>
    rows.map((row) => row[field]).filter((v): v is number => v !== null);
  const booksValues = values('numBooks');
  const voterValues = values('numVoters');
  const likeValues = values('numLikes');

  const creatorCounts = new Map<string, number>();
  let creatorlessLists = 0;
  for (const row of rows) {
    if (!row.creatorId) {
      creatorlessLists++;
      continue;
    }
    creatorCounts.set(row.creatorId, (creatorCounts.get(row.creatorId) ?? 0) + 1);
  }

  const { years, unknownYears } = buildListYearHistogram(rows);
  return {
    totalLists: rows.length,
    books: buildListHistogram(booksValues, LIST_BOOK_HISTOGRAM_BOUNDS, rows.length - booksValues.length),
    voters: buildListHistogram(voterValues, LIST_VOTER_HISTOGRAM_BOUNDS, rows.length - voterValues.length),
    likes: buildListHistogram(likeValues, LIST_LIKE_HISTOGRAM_BOUNDS, rows.length - likeValues.length),
    creators: buildListHistogram(
      [...creatorCounts.values()], LIST_CREATOR_HISTOGRAM_BOUNDS, creatorlessLists,
    ),
    years,
    unknownYears,
  };
}

function renderListHistogramTable(
  tableId: string,
  heading: string,
  columnLabel: string,
  summary: ListHistogramSummary,
): string {
  const rows = summary.buckets.map((bucket) => {
    const share = summary.total > 0 ? ((bucket.count / summary.total) * 100).toFixed(1) : '0.0';
    return `<tr><td>${escapeHtml(bucket.label)}</td><td class="num">${formatCount(bucket.count)}</td><td class="num">${share}%</td></tr>`;
  });
  const min = summary.minObserved === null ? '—' : formatCount(summary.minObserved);
  const max = summary.maxObserved === null ? '—' : formatCount(summary.maxObserved);
  return [
    `<table id="${tableId}">`,
    `<thead><tr><th>${escapeHtml(heading)}</th><th class="num">Lists</th><th class="num">Share</th></tr></thead>`,
    '<tbody>',
    rows.join('\n'),
    `<tr class="total"><td>Total with ${escapeHtml(columnLabel.toLowerCase())} data</td><td class="num">${formatCount(summary.total)}</td><td class="num">100.0%</td></tr>`,
    '</tbody>',
    '</table>',
    `<p class="note">Observed range: ${min} to ${max}. ${formatCount(summary.missing)} row(s) excluded (no ${escapeHtml(columnLabel.toLowerCase())} value).</p>`,
  ].join('\n');
}

export function renderListHistogramsPage(data: ListHistograms): string {
  const yearRows = data.years.map(
    (row) => `<tr><td class="num">${row.year}</td><td class="num">${formatCount(row.count)}</td></tr>`,
  );
  if (data.unknownYears > 0) {
    yearRows.push(`<tr class="muted"><td>Unknown year</td><td class="num">${formatCount(data.unknownYears)}</td></tr>`);
  }
  return [
    `<p>Distribution of ${formatCount(data.totalLists)} lists with metadata. Each table counts a different population: lists with a recorded value for that metric, or (for creators) distinct creators. Shares are within that table; rows without a value are excluded and counted below it. Buckets run largest first; each range is upper-exclusive (100-200 means 100 through 199).</p>`,
    '<h2>Books</h2>',
    renderListHistogramTable('list-books-histogram', 'Books per list', 'books', data.books),
    '<h2>Voters</h2>',
    renderListHistogramTable('list-voters-histogram', 'Voters per list', 'voters', data.voters),
    '<h2>Likes</h2>',
    renderListHistogramTable('list-likes-histogram', 'Likes per list', 'likes', data.likes),
    '<h2>Creators</h2>',
    renderListHistogramTable('list-creators-histogram', 'Lists per creator', 'creator', data.creators),
    '<h2>Created year</h2>',
    '<table id="list-created-year-histogram">',
    '<thead><tr><th class="num">Year</th><th class="num">Lists</th></tr></thead>',
    '<tbody>',
    yearRows.join('\n'),
    `<tr class="total"><td>Total lists in cache</td><td class="num">${formatCount(data.totalLists)}</td></tr>`,
    '</tbody>',
    '</table>',
  ].join('\n');
}

function mapListUpdatedRow(row: ListUpdatedDbRow): ListUpdatedRow {
  return {
    listId: String(row.list_id),
    title: row.title || String(row.list_id),
    numBooks: toInt(row.num_books),
    numVoters: toInt(row.num_voters),
    numLikes: toInt(row.num_likes),
    createdAt: row.created_at || null,
    creatorId: row.creator_id || null,
    creatorName: row.creator_name || null,
    numChanged: toInt(row.num_changed) ?? 0,
    lastChanged: row.last_changed,
  };
}

// Changes are only recorded once a list has been observed twice with different
// tracked header values. Rows with NULL last_changed (new/never-changed lists)
// are excluded so the report is about updates, not discovery. The cap is
// deliberately fixed: --limit controls the other reports, not this top-2000.
export function loadListUpdatedRows(limit = LIST_UPDATED_REPORT_LIMIT): ListUpdatedRow[] {
  const rows = getDb()
    .prepare(
      `SELECT m.list_id, s.list_name AS title, m.num_books, m.num_voters, m.num_likes,
              m.created_at, m.creator_id, m.creator_name, m.num_changed, m.last_changed
       FROM list_meta m
       LEFT JOIN list_scrapes s ON s.list_id = m.list_id
       WHERE m.last_changed IS NOT NULL AND COALESCE(m.num_changed, 0) > 0
       ORDER BY m.last_changed DESC, m.list_id ASC
       LIMIT ?`,
    )
    .all(limit) as ListUpdatedDbRow[];
  return rows.map(mapListUpdatedRow);
}

export function loadListMostChangesRows(limit = LIST_UPDATED_REPORT_LIMIT): ListUpdatedRow[] {
  const rows = getDb()
    .prepare(
      `SELECT m.list_id, s.list_name AS title, m.num_books, m.num_voters, m.num_likes,
              m.created_at, m.creator_id, m.creator_name, m.num_changed, m.last_changed
       FROM list_meta m
       LEFT JOIN list_scrapes s ON s.list_id = m.list_id
       WHERE m.last_changed IS NOT NULL AND COALESCE(m.num_changed, 0) > 0
       ORDER BY m.num_changed DESC, m.last_changed DESC, m.list_id ASC
       LIMIT ?`,
    )
    .all(limit) as ListUpdatedDbRow[];
  return rows.map(mapListUpdatedRow);
}

export function loadListDuplicateWorksRows(limit = LIST_DUPLICATE_WORKS_LIMIT): ListDuplicateWorksRow[] {
  const db = getDb();
  const stmt = db.prepare(`
    SELECT lb.list_id, b.work_id
    FROM list_books lb
    JOIN books b ON b.id = lb.book_id
    WHERE lb.gone_at IS NULL AND b.work_id IS NOT NULL AND b.work_id != ''
    ORDER BY lb.list_id
  `);

  const top: ListDuplicateWorksRow[] = [];
  let currentList: string | null = null;
  let workCounts: Map<string, number> = new Map();
  let knownWorkIdBooks = 0;

  const flush = () => {
    if (!currentList) return;
    let duplicates = 0;
    let duplicatedWorks = 0;
    let maxCopies = 0;
    for (const c of workCounts.values()) {
      if (c > 1) { duplicates += c - 1; duplicatedWorks++; if (c > maxCopies) maxCopies = c; }
    }
    if (duplicates > 0) {
      top.push({ listId: currentList, title: null, duplicates, duplicatedWorks, maxCopies, activeBooks: knownWorkIdBooks });
    }
  };

  for (const row of stmt.iterate() as Iterable<{ list_id: string; work_id: string }>) {
    if (row.list_id !== currentList) {
      flush();
      currentList = row.list_id;
      workCounts = new Map();
      knownWorkIdBooks = 0;
    }
    knownWorkIdBooks++;
    workCounts.set(row.work_id, (workCounts.get(row.work_id) || 0) + 1);
  }
  flush();

  top.sort((a, b) => b.duplicates - a.duplicates || b.duplicatedWorks - a.duplicatedWorks || a.listId.localeCompare(b.listId));
  const limited = top.slice(0, limit);

  if (limited.length > 0) {
    const ids = limited.map(r => r.listId);
    const placeholders = ids.map(() => '?').join(',');
    const titleRows = db.prepare(`SELECT list_id, list_name as title FROM list_scrapes WHERE list_id IN (${placeholders})`).all(...ids) as Array<{list_id:string; title:string | null}>;
    const titleMap = new Map(titleRows.map(t => [t.list_id, t.title]));
    const titleRows2 = db.prepare(`SELECT list_id, title FROM lists WHERE list_id IN (${placeholders})`).all(...ids) as Array<{list_id:string; title:string | null}>;
    for (const t of titleRows2) if (!titleMap.get(t.list_id) && t.title) titleMap.set(t.list_id, t.title);
    const totals = db.prepare(`
      SELECT list_id, COUNT(*) AS n
      FROM list_books
      WHERE gone_at IS NULL AND list_id IN (${placeholders})
      GROUP BY list_id
    `).all(...ids) as Array<{list_id:string; n:number}>;
    const totalMap = new Map(totals.map(t => [t.list_id, t.n]));
    for (const r of limited) {
      r.title = titleMap.get(r.listId) || null;
      r.activeBooks = totalMap.get(r.listId) ?? r.activeBooks;
    }
  }
  return limited;
}

interface ListSitemapGapDbRow {
  list_id: string;
  title: string | null;
  num_books: number | null;
  num_voters: number | null;
  num_likes: number | null;
  created_at: string | null;
  creator_id: string | null;
  creator_name: string | null;
  num_changed: number | null;
  last_sitemap_date: string | null;
  last_verified_at: string | null;
}

interface ListSitemapGapSettings {
  snapshotDate: string | null;
  errorCutoff: string;
  recentErrorWindowDays: number;
  maxRecentErrors: number;
  limit: number;
}

// Group failures once and LEFT JOIN them onto the candidate rows: a correlated
// per-row COUNT would be slow once the check ledger grows.
const LIST_SITEMAP_GAP_CANDIDATES_SQL = `
WITH failure_counts AS (
  SELECT e.list_id, COUNT(*) AS num_failures
  FROM list_check_events e
  WHERE e.checked_at >= ? AND e.outcome IN ('error', 'throttled', 'gone')
  GROUP BY e.list_id
),
candidates AS (
  SELECT m.list_id, s.list_name AS title, m.num_books, m.num_voters, m.num_likes,
         m.created_at, m.creator_id, m.creator_name, m.num_changed,
         sm.last_sitemap_date, c.last_verified_at,
         COALESCE(f.num_failures, 0) AS num_recent_errors
  FROM list_meta m
  JOIN list_checks c ON c.list_id = m.list_id
  LEFT JOIN list_scrapes s ON s.list_id = m.list_id
  LEFT JOIN list_sitemap_lists sm ON sm.list_id = m.list_id
  LEFT JOIN failure_counts f ON f.list_id = m.list_id
  WHERE (sm.list_id IS NULL OR sm.last_sitemap_date < ?)
    AND c.last_verified_at IS NOT NULL
    AND c.outcome != 'gone'
)
`;

function resolveListSitemapGapSettings(options: {
  limit?: number;
  snapshotDate?: string;
  recentErrorWindowDays?: number;
  maxRecentErrors?: number;
  now?: Date;
} = {}): ListSitemapGapSettings {
  let snapshotDate: string | null | undefined = options.snapshotDate;
  if (snapshotDate === undefined) {
    const snapshot = getDb()
      .prepare(
        `SELECT snapshot_date FROM list_sitemap_snapshots WHERE status='done' AND COALESCE(entries,0)>0 ORDER BY snapshot_date DESC LIMIT 1`,
      )
      .get() as { snapshot_date: string | null } | undefined;
    snapshotDate = snapshot?.snapshot_date ?? null;
  }
  const recentErrorWindowDays = Math.max(
    0,
    Math.floor(options.recentErrorWindowDays ?? DEFAULT_RECENT_ERROR_WINDOW_DAYS),
  );
  const maxRecentErrors = Math.max(0, Math.floor(options.maxRecentErrors ?? DEFAULT_MAX_RECENT_ERRORS));
  const errorCutoff = new Date(
    (options.now ?? new Date()).getTime() - recentErrorWindowDays * 86_400_000,
  ).toISOString();
  return {
    snapshotDate: snapshotDate ?? null,
    errorCutoff,
    recentErrorWindowDays,
    maxRecentErrors,
    limit: Math.min(
      LIST_SITEMAP_GAP_REPORT_LIMIT,
      Math.max(0, Math.floor(options.limit ?? LIST_SITEMAP_GAP_REPORT_LIMIT)),
    ),
  };
}

function mapListSitemapGapRow(row: ListSitemapGapDbRow): ListSitemapGapRow {
  return {
    listId: String(row.list_id),
    title: row.title || String(row.list_id),
    numBooks: toInt(row.num_books),
    numVoters: toInt(row.num_voters),
    numLikes: toInt(row.num_likes),
    createdAt: row.created_at || null,
    creatorId: row.creator_id || null,
    creatorName: row.creator_name || null,
    numChanged: toInt(row.num_changed) ?? 0,
    lastSitemapDate: row.last_sitemap_date || null,
    lastVerifiedAt: row.last_verified_at || null,
  };
}

function queryListSitemapGapRows(settings: ListSitemapGapSettings): ListSitemapGapRow[] {
  if (!settings.snapshotDate || settings.limit === 0) return [];
  const rows = getDb()
    .prepare(
      `${LIST_SITEMAP_GAP_CANDIDATES_SQL}
       SELECT list_id, title, num_books, num_voters, num_likes, created_at,
              creator_id, creator_name, num_changed, last_sitemap_date, last_verified_at
       FROM candidates
       WHERE num_recent_errors <= ?
       ORDER BY (last_sitemap_date IS NULL) ASC, last_sitemap_date DESC, list_id ASC
       LIMIT ?`,
    )
    .all(settings.errorCutoff, settings.snapshotDate, settings.maxRecentErrors, settings.limit) as ListSitemapGapDbRow[];
  return rows.map(mapListSitemapGapRow);
}

// Used only for the report intro; the published rows stay bounded by the fixed
// 2000 cap and are loaded by the single query above.
function countAllListSitemapGaps(settings: ListSitemapGapSettings): number {
  if (!settings.snapshotDate) return 0;
  const result = getDb()
    .prepare(`${LIST_SITEMAP_GAP_CANDIDATES_SQL} SELECT COUNT(*) AS c FROM candidates`)
    .get(settings.errorCutoff, settings.snapshotDate) as { c: number };
  return Number(result.c);
}

function countWithheldListSitemapGaps(settings: ListSitemapGapSettings): number {
  if (!settings.snapshotDate) return 0;
  const result = getDb()
    .prepare(`${LIST_SITEMAP_GAP_CANDIDATES_SQL} SELECT COUNT(*) AS c FROM candidates WHERE num_recent_errors > ?`)
    .get(settings.errorCutoff, settings.snapshotDate, settings.maxRecentErrors) as { c: number };
  return Number(result.c);
}

// Gaps with no sitemap row at all are included (blank Last sitemap). Only
// verified, non-gone lists with at most maxRecentErrors failures in the
// trailing window are publishable; num_changed=0 gaps are deliberately kept.
export function loadListSitemapGapRows(options: {
  limit?: number;
  snapshotDate?: string;
  recentErrorWindowDays?: number;
  maxRecentErrors?: number;
  now?: Date;
} = {}): ListSitemapGapRow[] {
  return queryListSitemapGapRows(resolveListSitemapGapSettings(options));
}

function listLikesPerVoter(row: ListRow): number | null {
  if (row.numLikes === null || row.numVoters <= 0) return null;
  return row.numLikes / row.numVoters;
}

function listSortValue(row: ListRow, field: ListSortField): number | string | null {
  switch (field) {
    case 'numBooks':
      return row.numBooks;
    case 'numVoters':
      return row.numVoters;
    case 'numLikes':
      return row.numLikes;
    case 'likesPerVoter':
      return listLikesPerVoter(row);
    case 'createdAt':
      return row.createdAt;
  }
}

function compareListIds(a: ListRow, b: ListRow): number {
  if (a.listId === b.listId) return 0;
  return a.listId < b.listId ? -1 : 1;
}

export function sortListRows(rows: ListRow[], report: ListReport): ListRow[] {
  const direction = report.direction === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = listSortValue(a, report.sortBy);
    const bv = listSortValue(b, report.sortBy);
    // Unknown values (NULL likes / creation dates) always sort last.
    if (av === null && bv === null) return compareListIds(a, b);
    if (av === null) return 1;
    if (bv === null) return -1;
    if (av !== bv) return (av < bv ? -1 : 1) * direction;
    return compareListIds(a, b);
  });
}

export function aggregateListCreators(rows: ListRow[]): ListCreatorRow[] {
  const creators = new Map<string, ListCreatorRow>();
  for (const row of rows) {
    // Deleted users have no creator_id; group those rows by the plain-text
    // name from the list meta line so they still get a single ranked row.
    // Older scrapes left the name NULL on some of those lists; Goodreads still
    // labels them "deleted user", so fold them into the same row.
    const name = row.creatorName || (row.creatorId ? '' : 'deleted user');
    const key = row.creatorId || `name:${name}`;
    let creator = creators.get(key);
    if (!creator) {
      creator = {
        creatorId: row.creatorId,
        creatorName: name,
        numLists: 0,
        numBooks: 0,
        numVoters: 0,
        numLikes: 0,
        hasLikes: false,
      };
      creators.set(key, creator);
    }
    creator.numLists++;
    creator.numBooks += row.numBooks;
    creator.numVoters += row.numVoters;
    if (row.numLikes !== null) {
      creator.numLikes += row.numLikes;
      creator.hasLikes = true;
    }
    if (!creator.creatorName && row.creatorName) creator.creatorName = row.creatorName;
  }
  return [...creators.values()];
}

function listCreatorSortValue(
  creator: ListCreatorRow,
  sortBy: ListCreatorSortField,
): number | null {
  if (sortBy === 'books') return creator.numBooks;
  // Creators with no recorded likes are sorted behind everyone with a value,
  // matching the blank data-likes cells and the client-side sort script.
  if (sortBy === 'likes') return creator.hasLikes ? creator.numLikes : null;
  if (sortBy === 'voters') return creator.numVoters;
  return creator.numLists;
}

export function sortListCreators(
  creators: ListCreatorRow[],
  sortBy: ListCreatorSortField = 'lists',
): ListCreatorRow[] {
  return [...creators].sort((a, b) => {
    const av = listCreatorSortValue(a, sortBy);
    const bv = listCreatorSortValue(b, sortBy);
    if (av === null && bv !== null) return 1;
    if (bv === null && av !== null) return -1;
    if (av !== null && bv !== null && av !== bv) return bv - av;
    if (a.creatorId !== b.creatorId) {
      if (a.creatorId === null) return 1;
      if (b.creatorId === null) return -1;
      return a.creatorId < b.creatorId ? -1 : 1;
    }
    if (a.creatorName === b.creatorName) return 0;
    return a.creatorName < b.creatorName ? -1 : 1;
  });
}

const LIST_FIELDS: { field: ListSortField; label: string }[] = [
  { field: 'numBooks', label: 'Books' },
  { field: 'numVoters', label: 'Voters' },
  { field: 'numLikes', label: 'Likes' },
  { field: 'likesPerVoter', label: 'Likes/Voter' },
  { field: 'createdAt', label: 'Created' },
];

// Sort buttons use the ListSortField names; rows use shorter data-* attributes.
// The mapping is inlined into the client script so the two cannot drift apart.
export const LIST_SORT_ATTRIBUTES: Record<ListSortField, string> = {
  numBooks: 'books',
  numVoters: 'voters',
  numLikes: 'likes',
  likesPerVoter: 'likes-per-voter',
  createdAt: 'created',
};

export function renderAvgRatingHistogram(
  histogram: AvgRatingHistogramAccumulator,
  step: AvgRatingHistogramStep,
): string {
  const stepH = Math.round(step * 100);
  const rows = histogram.buckets[step].flatMap((count, index) => {
    if (count === 0) return [];
    const startH = index * stepH;
    const endH = Math.min((index + 1) * stepH, 501) - 1;
    const label =
      startH === endH
        ? (startH / 100).toFixed(2)
        : `${(startH / 100).toFixed(2)} to ${(endH / 100).toFixed(2)}`;
    const share = histogram.count > 0 ? ((count / histogram.count) * 100).toFixed(1) : '0.0';
    return [`<tr><td>${label}</td><td class="num">${formatCount(count)}</td><td class="num">${share}%</td></tr>`];
  });
  return [
    `<h2>${step.toFixed(1)} star buckets</h2>`,
    '<table>',
    '<thead><tr><th>Range</th><th class="num">Books</th><th class="num">Share</th></tr></thead>',
    '<tbody>',
    rows.length > 0 ? rows.join('\n') : '<tr><td colspan="3">No books matched this report.</td></tr>',
    '</tbody>',
    '</table>',
  ].join('\n');
}

export function renderAvgRatingHistogramPage(
  scope: BookScope,
  report: AvgRatingHistogramReport,
  acc: ScopeAccumulator,
): string {
  const histogram = acc.avgRatingHistograms[report.id];
  const intro = `Based on ${formatCount(histogram.count)} books with an average rating and at least ${formatCount(report.minRatings)} ratings (of ${formatCount(acc.total)} ${scopeUnitLabel(scope.id)} in scope). Only books with a scraped details page (book_page row) are included, matching <code>avgHistogram.sh --hasDetails</code>.`;
  return [`<p>${intro}</p>`, ...AVG_RATING_HISTOGRAM_STEPS.map((step) => renderAvgRatingHistogram(histogram, step))].join(
    '\n',
  );
}

export function renderListTable(rows: ListRow[], sortBy: ListSortField): string {
  if (rows.length === 0) return '<p>No lists matched this report.</p>';

  const labelOf = (field: ListSortField): string =>
    LIST_FIELDS.find((candidate) => candidate.field === field)!.label;
  const sortableHead = (field: ListSortField): string => {
    const cls = field === 'createdAt' ? ' class="date"' : ' class="num"';
    return `<th${cls}><button type="button" class="sort-btn" data-sort="${field}">${escapeHtml(labelOf(field))} <span class="sort-arrow" aria-hidden="true"></span></button></th>`;
  };

  const body = rows
    .map((row, index) => {
      const title = escapeHtml(row.title || row.listId);
      const href = `https://www.goodreads.com/list/show/${encodeURIComponent(row.listId)}`;
      const creator = row.creatorId
        ? `<a href="https://www.goodreads.com/list/created/${encodeURIComponent(row.creatorId)}" target="_blank" rel="noopener noreferrer">${escapeHtml(row.creatorName || row.creatorId)}</a>`
        : escapeHtml(row.creatorName || '—');
      const likes = row.numLikes === null ? '—' : formatCount(row.numLikes);
      const likesValue = row.numLikes === null ? '' : String(row.numLikes);
      const likesPerVoter = listLikesPerVoter(row);
      const likesPerVoterText = likesPerVoter === null ? '—' : likesPerVoter.toFixed(2);
      const likesPerVoterValue = likesPerVoter === null ? '' : String(likesPerVoter);
      const created = row.createdAt ? escapeHtml(row.createdAt) : '—';
      const createdValue = row.createdAt ? escapeHtml(row.createdAt) : '';
      return `<tr data-list-id="${escapeHtml(row.listId)}" data-books="${row.numBooks}" data-voters="${row.numVoters}" data-likes="${likesValue}" data-likes-per-voter="${likesPerVoterValue}" data-created="${createdValue}"><td class="num">${index + 1}</td><td><a href="${href}" target="_blank" rel="noopener noreferrer">${title}</a></td><td class="num">${formatCount(row.numBooks)}</td><td class="num">${formatCount(row.numVoters)}</td><td class="num">${likes}</td><td class="num">${likesPerVoterText}</td><td class="date">${created}</td><td>${creator}</td></tr>`;
    })
    .join('\n');

  const head = LIST_FIELDS.map((field) => sortableHead(field.field)).join('');
  return [
    `<table id="lists-table" data-default-sort="${sortBy}">`,
    `<thead><tr><th class="num">#</th><th>List</th>${head}<th>Creator</th></tr></thead>`,
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

export function loadRecentlyDiscoveredBooks(
  limit: number = RECENTLY_DISCOVERED_LIMIT,
  minRatings: number = RECENTLY_DISCOVERED_MIN_RATINGS,
  maxRatings: number | null = null,
): RecentlyDiscoveredRow[] {
  const db = getDb();
  const maxClause = maxRatings === null ? '' : 'AND ratings <= ?';
  const params: number[] = maxRatings === null ? [minRatings, limit] : [minRatings, maxRatings, limit];
  const rows = db.prepare(`
    SELECT id, work_id, title, author, author_id, first_seen, ratings, avg_rating
      FROM books
     WHERE first_seen IS NOT NULL AND first_seen != ''
       AND ratings >= ?
       ${maxClause}
     ORDER BY first_seen DESC, CAST(id AS INTEGER) DESC
     LIMIT ?
  `).all(...params) as any[];
  return rows.map((row) => ({
    id: String(row.id),
    workId: row.work_id ?? '',
    title: row.title ?? '',
    author: row.author ?? '',
    authorId: row.author_id ?? '',
    firstSeen: String(row.first_seen),
    ratings: toInt(row.ratings) ?? 0,
    avgRating: parseAvgRating(row.avg_rating),
  }));
}

export function loadRecentlyDiscoveredWorkReps(
  limit: number = RECENTLY_DISCOVERED_LIMIT,
  minRatings: number = RECENTLY_DISCOVERED_MIN_RATINGS,
  maxRatings: number | null = null,
): RecentlyDiscoveredRow[] {
  const db = getDb();
  const maxClause = maxRatings === null ? '' : 'AND ratings <= ?';
  const params: number[] = maxRatings === null ? [minRatings, limit] : [minRatings, maxRatings, limit];
  const rows = db.prepare(`
    SELECT id, work_id, title, author, author_id, first_seen, ratings, avg_rating
      FROM books
     WHERE is_work_rep = 1 AND first_seen IS NOT NULL AND first_seen != ''
       AND ratings >= ?
       ${maxClause}
     ORDER BY first_seen DESC, CAST(id AS INTEGER) DESC
     LIMIT ?
  `).all(...params) as any[];
  return rows.map((row) => ({
    id: String(row.id),
    workId: row.work_id ?? '',
    title: row.title ?? '',
    author: row.author ?? '',
    authorId: row.author_id ?? '',
    firstSeen: String(row.first_seen),
    ratings: toInt(row.ratings) ?? 0,
    avgRating: parseAvgRating(row.avg_rating),
  }));
}

export function loadRecentlyDiscoveredWorkIds(
  limit: number = RECENTLY_DISCOVERED_LIMIT,
  minRatings: number = RECENTLY_DISCOVERED_MIN_RATINGS,
  maxRatings: number | null = null,
): RecentlyDiscoveredRow[] {
  const db = getDb();
  const maxClause = maxRatings === null ? '' : 'AND ratings <= ?';
  const params: number[] = maxRatings === null ? [minRatings, limit] : [minRatings, maxRatings, limit];
  const rows = db.prepare(`
    WITH reps AS (
      SELECT id, work_id, title, author, author_id, ratings, avg_rating,
             ROW_NUMBER() OVER (
               PARTITION BY work_id
               ORDER BY CASE WHEN is_work_rep = 1 THEN 0 ELSE 1 END, ratings DESC, CAST(id AS INTEGER) ASC
             ) AS rn
        FROM books
       WHERE work_id IS NOT NULL AND work_id != ''
         AND ratings >= ?
         ${maxClause}
    )
    SELECT reps.id, reps.work_id, reps.title, reps.author, reps.author_id, reps.ratings, reps.avg_rating,
           MIN(b.first_seen) AS discovered, COUNT(*) AS book_rows
      FROM books b
      JOIN reps ON reps.work_id = b.work_id AND reps.rn = 1
     WHERE b.work_id IS NOT NULL AND b.work_id != ''
       AND b.first_seen IS NOT NULL AND b.first_seen != ''
     GROUP BY b.work_id
     ORDER BY discovered DESC, CAST(reps.id AS INTEGER) DESC
     LIMIT ?
  `).all(...params) as any[];
  return rows.map((row) => ({
    id: String(row.id),
    workId: row.work_id ?? '',
    title: row.title ?? '',
    author: row.author ?? '',
    authorId: row.author_id ?? '',
    firstSeen: String(row.discovered),
    ratings: toInt(row.ratings) ?? 0,
    avgRating: parseAvgRating(row.avg_rating),
    bookRows: Number(row.book_rows) || 0,
  }));
}

export interface RecentlyDiscoveredAuthorRow {
  id: string;
  name: string;
  firstSeen: string;
  numRatings: number;
  numReviews: number;
  numShelves: number;
  avgRating: number | null;
}

// Mirrors the books "recently discovered" report, but keyed on authors.first_seen
// and filtered by authors.num_ratings. first_seen is stamped on insert and never
// re-stamped, so this is a true discovery order for authors added after live
// stamping began (older rows are backfilled; see the page caveat).
export function loadRecentlyDiscoveredAuthors(
  limit: number = RECENTLY_DISCOVERED_AUTHORS_LIMIT,
  minRatings: number = RECENTLY_DISCOVERED_AUTHORS_MIN_RATINGS,
  maxRatings: number | null = null,
): RecentlyDiscoveredAuthorRow[] {
  const db = getDb();
  const maxClause = maxRatings === null ? '' : 'AND num_ratings <= ?';
  const params: number[] = maxRatings === null ? [minRatings, limit] : [minRatings, maxRatings, limit];
  const rows = db.prepare(`
    SELECT id, name, first_seen, num_ratings, num_reviews, num_shelves, average_rating
      FROM authors
     WHERE first_seen IS NOT NULL AND first_seen != ''
       AND num_ratings >= ?
       ${maxClause}
     ORDER BY first_seen DESC, CAST(id AS INTEGER) DESC
     LIMIT ?
  `).all(...params) as any[];
  return rows.map((row) => ({
    id: String(row.id),
    name: row.name ?? String(row.id),
    firstSeen: String(row.first_seen),
    numRatings: toInt(row.num_ratings) ?? 0,
    numReviews: toInt(row.num_reviews) ?? 0,
    numShelves: toInt(row.num_shelves) ?? 0,
    avgRating: parseAvgRating(row.average_rating),
  }));
}

// Active memberships are pairs still on their lists. The cap count is repeated
// in every intro so readers know deeper entries of capped lists are absent.
export function loadListBookReportSummary(): ListBookReportSummary {
  const db = getDb();
  const active = db.prepare('SELECT COUNT(*) AS n FROM list_books WHERE gone_at IS NULL').get() as { n: number };
  const capped = db.prepare('SELECT COUNT(*) AS n FROM list_scrapes WHERE reachable_capped = 1').get() as { n: number };
  const popularParams = {
    minBooks: LIST_BOOK_POPULAR_MIN_BOOKS,
    minVoters: LIST_BOOK_POPULAR_MIN_VOTERS,
    topRankPct: LIST_BOOK_TOP_RANK_PCT,
  };
  const popular = db.prepare(`
    SELECT COUNT(*) AS n
      FROM list_meta
     WHERE num_books >= @minBooks
       AND num_voters >= @minVoters
  `).get(popularParams) as { n: number };
  const trackedPopular = db.prepare(`
    SELECT COUNT(DISTINCT lb.list_id) AS n
      FROM list_books lb
      JOIN list_meta m ON m.list_id = lb.list_id
     WHERE lb.gone_at IS NULL
       AND lb.reported_rank IS NOT NULL
       AND m.num_books >= @minBooks
       AND m.num_voters >= @minVoters
       AND m.last_seen >= lb.last_seen
       AND 1.0 * lb.reported_rank / m.num_books <= @topRankPct
  `).get(popularParams) as { n: number };
  return {
    activeMemberships: Number(active.n) || 0,
    cappedLists: Number(capped.n) || 0,
    popularLists: Number(popular.n) || 0,
    trackedPopularLists: Number(trackedPopular.n) || 0,
  };
}

function listBookNumber(value: unknown): number | null {
  return value === null || value === undefined ? null : Number(value);
}

function listBookText(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

function mapListBookReportRow(raw: Record<string, unknown>): ListBookReportRow {
  return {
    bookId: String(raw.bookId),
    title: listBookText(raw.title) || String(raw.bookId),
    author: listBookText(raw.author) || '',
    authorId: listBookText(raw.authorId) || '',
    listCount: listBookNumber(raw.listCount),
    totalVotes: listBookNumber(raw.totalVotes),
    score: listBookNumber(raw.score),
    votes: listBookNumber(raw.votes),
    voteShare: listBookNumber(raw.voteShare),
    listId: listBookText(raw.listId),
    listName: listBookText(raw.listName),
    numVoters: listBookNumber(raw.numVoters),
    ratings: listBookNumber(raw.ratings),
    votesOverRatings: listBookNumber(raw.votesOverRatings),
    bestRankPct: listBookNumber(raw.bestRankPct),
    reportedRank: listBookNumber(raw.reportedRank),
    position: listBookNumber(raw.position),
    lastSeen: listBookText(raw.lastSeen),
  };
}

let lbBookAggKeep = false;
let lbBookAggBuilt = false;
export function setLbBookAggKeep(v: boolean): void { lbBookAggKeep = v; lbBookAggBuilt = false; }
function ensureLbBookAgg(db: ReturnType<typeof getDb>): void {
  if (lbBookAggKeep && lbBookAggBuilt) return;
  db.exec(`DROP TABLE IF EXISTS temp.lb_book_agg`);
  db.exec(`
    CREATE TEMP TABLE lb_book_agg AS
    SELECT lb.book_id,
           COUNT(*) AS listCount,
           SUM(CASE WHEN lb.votes IS NOT NULL THEN lb.votes ELSE 0 END) AS totalVotes,
           SUM(CASE WHEN lb.votes IS NOT NULL THEN 1 ELSE 0 END) AS votedListCount
    FROM list_books lb
    WHERE lb.gone_at IS NULL
    GROUP BY lb.book_id
  `);
  lbBookAggBuilt = true;
}

// String ids are numeric on Goodreads; numeric order first keeps '10' before
// '2' while the text fallback keeps any non-numeric id deterministic.
export function loadBookListReportRows(
  kind: BookListReportKind,
  limit: number = LIST_BOOK_REPORT_LIMIT,
): ListBookReportRow[] {
  const db = getDb();
  const { base, bucket } = resolveBookListReportKind(kind);
  const bucketFilter = ratingBucketSql(bucket);
  let sql: string;
  let params: Record<string, number> = { limit };
  switch (base) {
    case 'most-lists':
      ensureLbBookAgg(db);
      sql = `
        SELECT a.book_id AS bookId,
               COALESCE(bk.title, a.book_id) AS title,
               COALESCE(bk.author, '') AS author,
               COALESCE(bk.author_id, '') AS authorId,
               a.listCount AS listCount,
               NULL AS totalVotes, NULL AS score, NULL AS votes, NULL AS voteShare,
               bk.ratings AS ratings,
               NULL AS listId, NULL AS listName, NULL AS numVoters,
               NULL AS reportedRank, NULL AS position, NULL AS lastSeen
          FROM lb_book_agg a
          LEFT JOIN books bk ON bk.id = a.book_id
         WHERE 1=1
           ${bucketFilter}
         ORDER BY a.listCount DESC, CAST(a.book_id AS INTEGER), a.book_id
         LIMIT @limit`;
      break;
    case 'most-list-votes':
      ensureLbBookAgg(db);
      sql = `
        SELECT a.book_id AS bookId,
               COALESCE(bk.title, a.book_id) AS title,
               COALESCE(bk.author, '') AS author,
               COALESCE(bk.author_id, '') AS authorId,
               a.listCount AS listCount,
               a.totalVotes AS totalVotes,
               NULL AS score, NULL AS votes, NULL AS voteShare,
               bk.ratings AS ratings,
               NULL AS listId, NULL AS listName, NULL AS numVoters,
               NULL AS reportedRank, NULL AS position, NULL AS lastSeen
          FROM lb_book_agg a
          LEFT JOIN books bk ON bk.id = a.book_id
         WHERE a.votedListCount > 0
           ${bucketFilter}
         ORDER BY a.totalVotes DESC, CAST(a.book_id AS INTEGER), a.book_id
         LIMIT @limit`;
      break;
    case 'highest-list-rating-ratio':
      ensureLbBookAgg(db);
      // Lists per 100 cached Goodreads ratings. Zero/missing ratings cannot
      // produce a ratio, so they are excluded before bucketing.
      sql = `
        SELECT a.book_id AS bookId,
               COALESCE(bk.title, a.book_id) AS title,
               COALESCE(bk.author, '') AS author,
               COALESCE(bk.author_id, '') AS authorId,
               a.listCount AS listCount,
               NULL AS totalVotes, NULL AS score, NULL AS votes, NULL AS voteShare,
               bk.ratings AS ratings,
               NULL AS listId, NULL AS listName, NULL AS numVoters,
               NULL AS reportedRank, NULL AS position, NULL AS lastSeen
          FROM lb_book_agg a
          LEFT JOIN books bk ON bk.id = a.book_id
         WHERE bk.ratings > 0
           ${bucketFilter}
         ORDER BY (100.0 * a.listCount / bk.ratings) DESC, a.listCount DESC,
                  CAST(a.book_id AS INTEGER), a.book_id
         LIMIT @limit`;
      break;
    case 'highest-list-score':
      // Goodreads' displayed rank is not a row position, so the best row for a
      // book is chosen by raw score, then vote count, then list id.
      sql = `
        WITH ranked AS (
          SELECT lb.*,
                 ROW_NUMBER() OVER (
                   PARTITION BY lb.book_id
                   ORDER BY lb.score DESC, COALESCE(lb.votes, -1) DESC,
                            CAST(lb.list_id AS INTEGER), lb.list_id
                 ) AS rn
            FROM list_books lb
           WHERE lb.gone_at IS NULL AND lb.score IS NOT NULL
        )
        SELECT r.book_id AS bookId,
               COALESCE(bk.title, r.book_id) AS title,
               COALESCE(bk.author, '') AS author,
               COALESCE(bk.author_id, '') AS authorId,
               NULL AS listCount, NULL AS totalVotes,
               r.score AS score, r.votes AS votes,
               CASE WHEN r.votes >= @minVotes AND m.num_voters >= @minVoters
                         AND r.votes <= m.num_voters AND m.last_seen >= r.last_seen
                    THEN 1.0 * r.votes / NULLIF(m.num_voters, 0) END AS voteShare,
               r.list_id AS listId,
               COALESCE(s.list_name, r.list_id) AS listName,
               m.num_voters AS numVoters,
               r.reported_rank AS reportedRank,
               r.position AS position,
               r.last_seen AS lastSeen
          FROM ranked r
          LEFT JOIN books bk ON bk.id = r.book_id
          LEFT JOIN list_meta m ON m.list_id = r.list_id
          LEFT JOIN list_scrapes s ON s.list_id = r.list_id
         WHERE r.rn = 1
         ORDER BY r.score DESC, COALESCE(r.votes, -1) DESC,
                  CAST(r.list_id AS INTEGER), r.list_id,
                  CAST(r.book_id AS INTEGER), r.book_id
         LIMIT @limit`;
      params = { limit, minVotes: LIST_BOOK_MIN_VOTES, minVoters: LIST_BOOK_MIN_VOTERS };
      break;
    case 'highest-vote-share':
      sql = `
        SELECT lb.book_id AS bookId,
               COALESCE(bk.title, lb.book_id) AS title,
               COALESCE(bk.author, '') AS author,
               COALESCE(bk.author_id, '') AS authorId,
               NULL AS listCount, NULL AS totalVotes, NULL AS score,
               lb.votes AS votes,
               1.0 * lb.votes / NULLIF(m.num_voters, 0) AS voteShare,
               lb.list_id AS listId,
               COALESCE(s.list_name, lb.list_id) AS listName,
               m.num_voters AS numVoters,
               lb.reported_rank AS reportedRank,
               lb.position AS position,
               lb.last_seen AS lastSeen
          FROM list_books lb
          LEFT JOIN books bk ON bk.id = lb.book_id
          JOIN list_meta m ON m.list_id = lb.list_id
          LEFT JOIN list_scrapes s ON s.list_id = lb.list_id
         WHERE lb.gone_at IS NULL
           AND lb.votes >= @minVotes
           AND m.num_voters >= @minVoters
           AND lb.votes <= m.num_voters
           AND m.last_seen >= lb.last_seen
         ORDER BY voteShare DESC, lb.votes DESC,
                  CAST(lb.book_id AS INTEGER), lb.book_id,
                  CAST(lb.list_id AS INTEGER), lb.list_id
         LIMIT @limit`;
      params = { limit, minVotes: LIST_BOOK_MIN_VOTES, minVoters: LIST_BOOK_MIN_VOTERS };
      break;
    case 'votes-vs-ratings':
      // Cross-list rollup: count and sum only the lists where the book has more
      // votes than its cached rating count. One row per book, no list detail.
      sql = `
        SELECT lb.book_id AS bookId,
               COALESCE(bk.title, lb.book_id) AS title,
               COALESCE(bk.author, '') AS author,
               COALESCE(bk.author_id, '') AS authorId,
               COUNT(*) AS listCount,
               SUM(lb.votes) AS totalVotes,
               NULL AS score, NULL AS votes, NULL AS voteShare,
               bk.ratings AS ratings, NULL AS votesOverRatings,
               NULL AS listId, NULL AS listName, NULL AS numVoters,
               NULL AS reportedRank, NULL AS position, NULL AS lastSeen
          FROM list_books lb
          LEFT JOIN books bk ON bk.id = lb.book_id
         WHERE lb.gone_at IS NULL
           AND lb.votes >= @minVotes
           AND bk.ratings > 0
           AND lb.votes > bk.ratings
         GROUP BY lb.book_id
         ORDER BY listCount DESC, totalVotes DESC,
                  CAST(lb.book_id AS INTEGER), lb.book_id
         LIMIT @limit`;
      params = { limit, minVotes: LIST_BOOK_MIN_VOTES };
      break;
    case 'high-rank-on-popular-lists':
      // Group by book, counting lists where it sits in the top 1% of a large,
      // well-voted list. The best row supplies one concrete example list.
      sql = `
        WITH qualifying AS (
          SELECT lb.book_id, lb.list_id, lb.reported_rank, lb.votes, lb.last_seen,
                 COALESCE(s.list_name, lb.list_id) AS list_name,
                 m.num_voters,
                 1.0 * lb.reported_rank / m.num_books AS rank_pct
            FROM list_books lb
            JOIN list_meta m ON m.list_id = lb.list_id
            LEFT JOIN list_scrapes s ON s.list_id = lb.list_id
           WHERE lb.gone_at IS NULL
             AND lb.reported_rank IS NOT NULL
             AND m.num_books >= @minBooks
             AND m.num_voters >= @minVoters
             AND m.last_seen >= lb.last_seen
             AND 1.0 * lb.reported_rank / m.num_books <= @topRankPct
        ),
        ranked AS (
          SELECT q.*,
                 ROW_NUMBER() OVER (
                   PARTITION BY q.book_id
                   ORDER BY q.rank_pct, q.reported_rank,
                            CAST(q.list_id AS INTEGER), q.list_id
                 ) AS rn
            FROM qualifying q
        ),
        agg AS (
          SELECT book_id,
                 COUNT(*) AS listCount,
                 SUM(COALESCE(votes, 0)) AS totalVotes,
                 MIN(rank_pct) AS bestRankPct
            FROM qualifying
           GROUP BY book_id
          HAVING COUNT(*) >= @minLists
        )
        SELECT a.book_id AS bookId,
               COALESCE(bk.title, a.book_id) AS title,
               COALESCE(bk.author, '') AS author,
               COALESCE(bk.author_id, '') AS authorId,
               a.listCount, a.totalVotes,
               NULL AS score, NULL AS votes, NULL AS voteShare,
               bk.ratings AS ratings, NULL AS votesOverRatings,
               a.bestRankPct, r.reported_rank AS reportedRank, NULL AS position,
               r.list_id AS listId, r.list_name AS listName,
               r.num_voters AS numVoters, r.last_seen AS lastSeen
          FROM agg a
          JOIN ranked r ON r.book_id = a.book_id AND r.rn = 1
          LEFT JOIN books bk ON bk.id = a.book_id
         ORDER BY a.listCount DESC, a.bestRankPct ASC, a.totalVotes DESC,
                  CAST(a.book_id AS INTEGER), a.book_id
         LIMIT @limit`;
      params = {
        limit,
        minBooks: LIST_BOOK_POPULAR_MIN_BOOKS,
        minVoters: LIST_BOOK_POPULAR_MIN_VOTERS,
        topRankPct: LIST_BOOK_TOP_RANK_PCT,
        minLists: LIST_BOOK_POPULAR_MIN_LISTS,
      };
      break;
  }
  const rows = db.prepare(sql).all(params) as Record<string, unknown>[];
  return rows.map(mapListBookReportRow);
}

export function renderBookListReportIntro(
  kind: BookListReportKind,
  summary: ListBookReportSummary,
): string {
  const population = `Based on ${formatCount(summary.activeMemberships)} active list-book memberships (pairs still on their lists). Titles come from the local book cache when available.`;
  const capNote = summary.cappedLists > 0
    ? ` ${formatCount(summary.cappedLists)} source list(s) were read only through Goodreads' reachable 100-page cap, so entries beyond that span are absent.`
    : '';
  const { base, bucket } = resolveBookListReportKind(kind);
  const bucketNote = bucket
    ? ` ${ALL_RATING_BUCKETS.find((entry) => entry.key === bucket)![base === 'highest-list-rating-ratio' ? 'ratioNote' : 'note']}`
    : '';
  let caveat: string;
  switch (base) {
    case 'most-lists':
      caveat = 'Each active membership counts once, so a book on two lists is counted twice.';
      break;
    case 'most-list-votes':
      caveat = 'Votes are summed per list: the same voter on two lists counts twice, so this is votes cast across lists, not unique voters.';
      break;
    case 'highest-list-rating-ratio':
      caveat = 'Ratio = active list memberships ÷ cached Goodreads ratings × 100 (lists per 100 ratings). Cached ratings may be stale, and each membership counts once, so a book on two lists is counted twice.';
      break;
    case 'highest-list-score':
      caveat = "Goodreads scores are list-relative (they depend on list size and voters), so this is the highest raw observed score, not a cross-list normalized ranking; highest-vote-share is the comparable alternative.";
      break;
    case 'highest-vote-share':
      caveat = `Share = this book's votes on the list ÷ the list's total voters (at least ${LIST_BOOK_MIN_VOTES} vote and ${LIST_BOOK_MIN_VOTERS} voters required, with votes ≤ voters and list metadata at least as fresh as the sighting). Voters can back multiple books, so shares do not sum to 100%, and the same book may appear on several rows.`;
      break;
    case 'votes-vs-ratings':
      caveat = `One row per book, counting only active lists where its votes exceed its cached Goodreads rating count (at least ${LIST_BOOK_MIN_VOTES} vote). Votes are summed across those lists, so the same voter on two lists counts twice; this is votes cast across lists, not unique voters. A book appearing on several such lists is a candidate flag for coordinated voting, not proof. Cached ratings may be stale.`;
      break;
    case 'high-rank-on-popular-lists':
      caveat = `${formatCount(summary.popularLists)} list(s) have metadata loaded with at least ${formatCount(LIST_BOOK_POPULAR_MIN_BOOKS)} books and ${formatCount(LIST_BOOK_POPULAR_MIN_VOTERS)} voters; ${formatCount(summary.trackedPopularLists)} of those have fresh metadata and a tracked membership in the top ${(LIST_BOOK_TOP_RANK_PCT * 100).toFixed(0)}%, so they actually feed this report. A book needs at least ${LIST_BOOK_POPULAR_MIN_LISTS} qualifying lists. Membership rows exist only for lists re-read since tracking began, so older scrapes cannot be reconstructed. Votes are summed per list, and cached ratings may be stale; this is a candidate flag, not proof.`;
      break;
  }
  const sortHint = hasSortableBookListColumns(kind)
    ? ' Click a column heading to sort.'
    : '';
  return `<p>${population}${capNote}${bucketNote} ${caveat}${sortHint}</p>`;
}

export interface BookListReportTableOptions {
  // The creator-only unreviewed page reuses the 1k+ kind but intentionally keeps
  // the published split report's original columns.
  showListRatingRatio?: boolean;
}

export function renderBookListReportTable(
  rows: ListBookReportRow[],
  kind: BookListReportKind,
  options: BookListReportTableOptions = {},
): string {
  if (rows.length === 0) return '<p>No books matched this report.</p>';

  const { base, bucket } = resolveBookListReportKind(kind);
  const showListRatingRatio = options.showListRatingRatio ?? (bucket !== null || base === 'highest-list-rating-ratio');
  const numOrDash = (value: number | null): string => value === null ? '—' : formatCount(value);
  const plainOrDash = (value: number | null): string => value === null ? '—' : String(value);
  const shareOrDash = (value: number | null): string => value === null ? '—' : `${(value * 100).toFixed(1)}%`;
  // Three significant digits keeps small but meaningful ratios visible instead
  // of collapsing everything under 0.005 to "0.00×".
  const ratioOrDash = (value: number | null): string =>
    value === null ? '—' : `${Number(value.toPrecision(3))}×`;
  const pctOrDash = (value: number | null): string => value === null ? '—' : `${(value * 100).toFixed(2)}%`;
  // Lists per 100 cached Goodreads ratings. Full precision stays in the sort
  // attribute; the cell is rounded to two decimals, e.g. 0.36 or 14.38.
  const listRatingRatioValue = (row: ListBookReportRow): number | null =>
    row.listCount !== null && row.ratings !== null && row.ratings > 0
      ? (100 * row.listCount) / row.ratings
      : null;
  const listRatingRatioOrDash = (value: number | null): string =>
    value === null ? '—' : value.toFixed(2);
  const ratioValue = (row: ListBookReportRow): number | null =>
    row.totalVotes !== null && row.ratings !== null && row.ratings > 0
      ? row.totalVotes / row.ratings
      : null;
  const summedVotesOverRatings = (row: ListBookReportRow): string => ratioOrDash(ratioValue(row));
  const sortableHead = (
    field: keyof typeof BOOK_LIST_SORT_ATTRIBUTES,
    label: string,
    cls = 'num',
  ): string =>
    `<th class="${cls}"><button type="button" class="sort-btn" data-sort="${field}">${escapeHtml(
      label,
    )} <span class="sort-arrow" aria-hidden="true"></span></button></th>`;
  type SortField = keyof typeof BOOK_LIST_SORT_ATTRIBUTES;
  const sortAttrs = (row: ListBookReportRow): string => {
    if (!hasSortableBookListColumns(kind)) return '';
    const values: Record<SortField, number | string | null> = {
      lists: row.listCount,
      votes: base === 'most-lists' ? null : row.totalVotes,
      ratings: row.ratings,
      listRatingRatio: listRatingRatioValue(row),
      rank: row.reportedRank,
      rankPct: row.bestRankPct,
      ratio: ratioValue(row),
      voters: row.numVoters,
      lastSeen: row.lastSeen,
    };
    return (Object.keys(BOOK_LIST_SORT_ATTRIBUTES) as SortField[])
      .map((field) => ` data-${BOOK_LIST_SORT_ATTRIBUTES[field]}="${escapeHtml(values[field] ?? '')}"`)
      .join('');
  };
  const body = rows.map((row, index) => {
    const bookHref = `https://www.goodreads.com/book/show/${encodeURIComponent(row.bookId)}`;
    const bookTitle = escapeHtml(row.title || row.bookId);
    const listCell = row.listId
      ? `<a href="https://www.goodreads.com/list/show/${encodeURIComponent(row.listId)}" target="_blank" rel="noopener noreferrer">${escapeHtml(row.listName || row.listId)}</a>`
      : '—';
    let cells: string;
    switch (base) {
      case 'most-lists':
        cells = `<td class="num">${numOrDash(row.listCount)}</td><td class="num">${numOrDash(row.ratings)}</td>${showListRatingRatio ? `<td class="num">${listRatingRatioOrDash(listRatingRatioValue(row))}</td>` : ''}`;
        break;
      case 'most-list-votes':
        cells = `<td class="num">${numOrDash(row.totalVotes)}</td><td class="num">${numOrDash(row.listCount)}</td><td class="num">${numOrDash(row.ratings)}</td>${showListRatingRatio ? `<td class="num">${listRatingRatioOrDash(listRatingRatioValue(row))}</td>` : ''}`;
        break;
      case 'highest-list-rating-ratio':
        cells = `<td class="num">${listRatingRatioOrDash(listRatingRatioValue(row))}</td><td class="num">${numOrDash(row.listCount)}</td><td class="num">${numOrDash(row.ratings)}</td>`;
        break;
      case 'highest-list-score':
        cells = `<td class="num">${numOrDash(row.score)}</td><td class="num">${numOrDash(row.votes)}</td><td class="num">${shareOrDash(row.voteShare)}</td><td>${listCell}</td><td class="num">${plainOrDash(row.reportedRank)}</td><td class="num">${plainOrDash(row.position)}</td><td class="date">${row.lastSeen ? escapeHtml(row.lastSeen) : '—'}</td>`;
        break;
      case 'highest-vote-share':
        cells = `<td class="num">${shareOrDash(row.voteShare)}</td><td class="num">${numOrDash(row.votes)}</td><td class="num">${numOrDash(row.numVoters)}</td><td>${listCell}</td>`;
        break;
      case 'votes-vs-ratings':
        cells = `<td class="num">${numOrDash(row.ratings)}</td><td class="num">${numOrDash(row.listCount)}</td><td class="num">${numOrDash(row.totalVotes)}</td>`;
        break;
      case 'high-rank-on-popular-lists':
        cells = `<td class="num">${numOrDash(row.listCount)}</td><td class="num">${plainOrDash(row.reportedRank)}</td><td class="num">${pctOrDash(row.bestRankPct)}</td><td class="num">${numOrDash(row.totalVotes)}</td><td class="num">${numOrDash(row.ratings)}</td><td class="num">${summedVotesOverRatings(row)}</td><td>${listCell}</td><td class="num">${numOrDash(row.numVoters)}</td><td class="date">${row.lastSeen ? escapeHtml(row.lastSeen) : '—'}</td>`;
        break;
    }
    const attrs = `data-book-id="${escapeHtml(row.bookId)}"${row.listId ? ` data-list-id="${escapeHtml(row.listId)}"` : ''}${sortAttrs(row)}`;
    return `<tr ${attrs}><td class="num">${index + 1}</td><td><a href="${bookHref}" target="_blank" rel="noopener noreferrer">${bookTitle}</a></td><td>${renderAuthorLink(row.author, row.authorId)}</td>${cells}</tr>`;
  }).join('\n');

  let head: string;
  switch (base) {
    case 'most-lists':
      head = `${sortableHead('lists', 'Lists')}${sortableHead('ratings', 'Ratings')}${showListRatingRatio ? sortableHead('listRatingRatio', 'List rating ratio') : ''}`;
      break;
    case 'most-list-votes':
      head = `${sortableHead('votes', 'Votes')}${sortableHead('lists', 'Lists')}${sortableHead('ratings', 'Ratings')}${showListRatingRatio ? sortableHead('listRatingRatio', 'List rating ratio') : ''}`;
      break;
    case 'highest-list-rating-ratio':
      head = `${sortableHead('listRatingRatio', 'List rating ratio')}${sortableHead('lists', 'Lists')}${sortableHead('ratings', 'Ratings')}`;
      break;
    case 'highest-list-score':
      head = '<th class="num">Score</th><th class="num">Votes</th><th class="num">Vote share</th><th>List</th><th class="num">Reported rank</th><th class="num">Position</th><th>Last seen</th>';
      break;
    case 'highest-vote-share':
      head = '<th class="num">Vote share</th><th class="num">Votes</th><th class="num">List voters</th><th>List</th>';
      break;
    case 'votes-vs-ratings':
      head = `${sortableHead('ratings', 'Ratings')}${sortableHead('lists', 'Lists where votes > ratings')}${sortableHead('votes', 'Total votes > ratings')}`;
      break;
    case 'high-rank-on-popular-lists':
      head = `${sortableHead('lists', 'Popular lists')}${sortableHead('rank', 'Best rank')}${sortableHead('rankPct', 'Best rank %')}${sortableHead('votes', 'Votes')}${sortableHead('ratings', 'Ratings')}${sortableHead('ratio', 'Votes / ratings')}<th>Example list</th>${sortableHead('voters', 'List voters')}${sortableHead('lastSeen', 'Last seen', 'date')}`;
      break;
  }
  let defaultSort = 'lists';
  if (base === 'high-rank-on-popular-lists') defaultSort = 'ratio';
  else if (base === 'most-list-votes') defaultSort = 'votes';
  else if (base === 'highest-list-rating-ratio') defaultSort = 'listRatingRatio';
  return [
    `<table id="book-list-${kind}-table"${hasSortableBookListColumns(kind) ? ` data-default-sort="${defaultSort}"` : ''}>`,
    `<thead><tr><th class="num">#</th><th>Title</th><th>Author</th>${head}</tr></thead>`,
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

// Client-side sorting for the book-list reports with sortable columns. Each
// page has one book-list table, so a prefix selector keeps the script shared.
// The initial data-default-sort is applied on load so list/rating ratio wins
// on the ratio and popular-rank reports even when the server emits a different
// order.
export const BOOK_LIST_SORT_SCRIPT = `
(function () {
  var table = document.querySelector('table[id^="book-list-"]');
  if (!table) return;
  var tbody = table.querySelector('tbody');
  if (!tbody) return;
  var rows = Array.prototype.slice.call(tbody.rows);
  var key = table.getAttribute('data-default-sort') || 'lists';
  var dir = 'desc';
  var dataAttrs = ${JSON.stringify(BOOK_LIST_SORT_ATTRIBUTES)};
  function value(row, field) {
    var raw = row.getAttribute('data-' + dataAttrs[field]);
    if (raw === null || raw === '') return null;
    return field === 'lastSeen' ? raw : Number(raw);
  }
  function bookId(row) { return row.getAttribute('data-book-id') || ''; }
  function numericId(row) {
    var id = bookId(row);
    var asNumber = Number(id);
    return isNaN(asNumber) ? id : asNumber;
  }
  function compareIds(a, b) {
    var av = numericId(a);
    var bv = numericId(b);
    if (typeof av === 'number' && typeof bv === 'number' && av !== bv) return av - bv;
    return String(av).localeCompare(String(bv));
  }
  function compareValues(av, bv) {
    if (typeof av === 'string' || typeof bv === 'string') {
      return String(av).localeCompare(String(bv));
    }
    if (av === bv) return 0;
    return av < bv ? -1 : 1;
  }
  function refresh() {
    Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
      var field = button.getAttribute('data-sort');
      var arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = field === key ? (dir === 'asc' ? '\\u2191' : '\\u2193') : '';
    });
  }
  function apply(field, direction) {
    key = field;
    dir = direction;
    rows.sort(function (a, b) {
      var av = value(a, field);
      var bv = value(b, field);
      if (av === null && bv === null) return compareIds(a, b);
      if (av === null) return 1;
      if (bv === null) return -1;
      var compared = compareValues(av, bv);
      if (compared !== 0) return compared * (direction === 'asc' ? 1 : -1);
      return compareIds(a, b);
    });
    rows.forEach(function (row) { tbody.appendChild(row); });
    refresh();
  }
  Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
    button.addEventListener('click', function () {
      var field = button.getAttribute('data-sort');
      apply(field, field === key && dir === 'desc' ? 'asc' : 'desc');
    });
  });
  apply(key, dir);
})();
`.trim();

// A fixed snapshot ordered by the change ledger. Only the useful report fields
// are shown, but the client can re-sort by change time, change count, books,
// voters, or likes; ties always fall back to list_id ascending.
export function renderListUpdatedTable(
  rows: ListUpdatedRow[],
  options: { tableId?: string; defaultSort?: keyof typeof LIST_UPDATED_SORT_ATTRIBUTES } = {},
): string {
  const tableId = options.tableId ?? 'list-updated-table';
  const defaultSort = options.defaultSort ?? 'lastChanged';
  if (rows.length === 0) return '<p>No lists matched this report.</p>';

  const numOrDash = (value: number | null): string =>
    value === null ? '—' : formatCount(value);
  const textOrDash = (value: string | null): string =>
    value ? escapeHtml(value) : '—';
  const sortableHead = (
    field: keyof typeof LIST_UPDATED_SORT_ATTRIBUTES,
    label: string,
    cls: string,
  ): string =>
    `<th class="${cls}"><button type="button" class="sort-btn" data-sort="${field}">${label} <span class="sort-arrow" aria-hidden="true"></span></button></th>`;

  const body = rows
    .map((row, index) => {
      const listId = escapeHtml(row.listId);
      const title = escapeHtml(row.title || row.listId);
      const listHref = `https://www.goodreads.com/list/show/${encodeURIComponent(row.listId)}`;
      const creator = row.creatorId
        ? `<a href="https://www.goodreads.com/list/created/${encodeURIComponent(row.creatorId)}" target="_blank" rel="noopener noreferrer">${textOrDash(row.creatorName || row.creatorId)}</a>`
        : textOrDash(row.creatorName);
      const dataValue = (value: number | null): string => (value === null ? '' : String(value));
      return `<tr data-list-id="${listId}" data-last-changed="${escapeHtml(row.lastChanged)}" data-changes="${row.numChanged}" data-books="${dataValue(row.numBooks)}" data-voters="${dataValue(row.numVoters)}" data-likes="${dataValue(row.numLikes)}"><td class="num">${index + 1}</td><td class="date">${textOrDash(row.lastChanged)}</td><td class="num">${formatCount(row.numChanged)}</td><td><a href="${listHref}" target="_blank" rel="noopener noreferrer">${title}</a></td><td class="num">${numOrDash(row.numBooks)}</td><td class="num">${numOrDash(row.numVoters)}</td><td class="num">${numOrDash(row.numLikes)}</td><td class="date">${textOrDash(row.createdAt)}</td><td>${creator}</td></tr>`;
    })
    .join('\n');

  return [
    `<table id="${escapeHtml(tableId)}" data-default-sort="${escapeHtml(defaultSort)}">`,
    `<thead><tr><th class="num">#</th>${sortableHead('lastChanged', 'Last changed', 'date')}${sortableHead('numChanged', 'Changes', 'num')}<th>List</th>${sortableHead('numBooks', 'Books', 'num')}${sortableHead('numVoters', 'Voters', 'num')}${sortableHead('numLikes', 'Likes', 'num')}<th class="date">Created</th><th>Creator</th></tr></thead>`,
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

export function buildListUpdatedSortScript(
  tableId: string,
  defaultSort: keyof typeof LIST_UPDATED_SORT_ATTRIBUTES = 'lastChanged',
): string {
  return `
(function () {
  var table = document.querySelector('#${tableId}');
  if (!table) return;
  var tbody = table.querySelector('tbody');
  if (!tbody) return;
  var rows = Array.prototype.slice.call(tbody.rows);
  var key = table.getAttribute('data-default-sort') || ${JSON.stringify(defaultSort)};
  var dir = 'desc';
  var dataAttrs = ${JSON.stringify(LIST_UPDATED_SORT_ATTRIBUTES)};
  function value(row, field) {
    var raw = row.getAttribute('data-' + dataAttrs[field]);
    if (raw === null || raw === '') return null;
    return field === 'lastChanged' ? raw : Number(raw);
  }
  function listId(row) {
    return row.getAttribute('data-list-id') || '';
  }
  function refresh() {
    Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
      var field = button.getAttribute('data-sort');
      var arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = field === key ? (dir === 'asc' ? '\\u2191' : '\\u2193') : '';
    });
  }
  function apply(field, direction) {
    key = field;
    dir = direction;
    rows.sort(function (a, b) {
      var av = value(a, field);
      var bv = value(b, field);
      if (av === null && bv === null) return listId(a) < listId(b) ? -1 : listId(a) > listId(b) ? 1 : 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      if (av !== bv) return (av < bv ? -1 : 1) * (direction === 'asc' ? 1 : -1);
      return listId(a) < listId(b) ? -1 : listId(a) > listId(b) ? 1 : 0;
    });
    rows.forEach(function (row) { tbody.appendChild(row); });
    refresh();
  }
  Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
    button.addEventListener('click', function () {
      var field = button.getAttribute('data-sort');
      apply(field, field === key && dir === 'desc' ? 'asc' : 'desc');
    });
  });
  refresh();
})();
`.trim();
}

export const LIST_UPDATED_SORT_SCRIPT = buildListUpdatedSortScript('list-updated-table', 'lastChanged');
export const LIST_MOST_CHANGES_SORT_SCRIPT = buildListUpdatedSortScript('list-most-changes-table', 'numChanged');

const LIST_DUPLICATE_WORKS_SORT_ATTRIBUTES = {
  duplicates: 'duplicates',
  duplicatedWorks: 'duplicated-works',
  maxCopies: 'max-copies',
  activeBooks: 'active-books',
  listId: 'list-id',
} as const;

export function renderListDuplicateWorksTable(rows: ListDuplicateWorksRow[]): string {
  if (rows.length === 0) return '<p>No duplicate-work lists found.</p>';
  const sortableHead = (field: keyof typeof LIST_DUPLICATE_WORKS_SORT_ATTRIBUTES, label: string, cls: string): string =>
    `<th class="${cls}"><button type="button" class="sort-btn" data-sort="${field}">${label} <span class="sort-arrow" aria-hidden="true"></span></button></th>`;
  const body = rows.map((row, index) => {
    const listId = escapeHtml(row.listId);
    const title = escapeHtml(row.title || row.listId);
    const listHref = `https://www.goodreads.com/list/show/${encodeURIComponent(row.listId)}`;
    return `<tr data-list-id="${listId}" data-duplicates="${row.duplicates}" data-duplicated-works="${row.duplicatedWorks}" data-max-copies="${row.maxCopies}" data-active-books="${row.activeBooks}"><td class="num">${index + 1}</td><td><a href="${listHref}" target="_blank" rel="noopener noreferrer">${title}</a><div class="muted">${listId}</div></td><td class="num">${formatCount(row.duplicates)}</td><td class="num">${formatCount(row.duplicatedWorks)}</td><td class="num">${formatCount(row.maxCopies)}</td><td class="num">${formatCount(row.activeBooks)}</td></tr>`;
  }).join('\n');
  return [
    '<table id="list-duplicate-works-table" data-default-sort="duplicates">',
    `<thead><tr><th class="num">#</th><th>List</th>${sortableHead('duplicates', 'Duplicates', 'num')}${sortableHead('duplicatedWorks', 'Duplicated works', 'num')}${sortableHead('maxCopies', 'Max copies', 'num')}${sortableHead('activeBooks', 'Active books', 'num')}</tr></thead>`,
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

export const LIST_DUPLICATE_WORKS_SORT_SCRIPT = `
(function () {
  var table = document.querySelector('#list-duplicate-works-table');
  if (!table) return;
  var tbody = table.querySelector('tbody');
  if (!tbody) return;
  var rows = Array.prototype.slice.call(tbody.rows);
  var key = table.getAttribute('data-default-sort') || 'duplicates';
  var dir = 'desc';
  var dataAttrs = ${JSON.stringify(LIST_DUPLICATE_WORKS_SORT_ATTRIBUTES)};
  function value(row, field) {
    var raw = row.getAttribute('data-' + dataAttrs[field]);
    if (raw === null || raw === '') return null;
    return field === 'listId' ? raw : Number(raw);
  }
  function listId(row) { return row.getAttribute('data-list-id') || ''; }
  function refresh() {
    Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
      var field = button.getAttribute('data-sort');
      var arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = field === key ? (dir === 'asc' ? '\\u2191' : '\\u2193') : '';
    });
  }
  function apply(field, direction) {
    key = field; dir = direction;
    rows.sort(function (a, b) {
      var av = value(a, field); var bv = value(b, field);
      if (av === null && bv === null) return listId(a) < listId(b) ? -1 : listId(a) > listId(b) ? 1 : 0;
      if (av === null) return 1; if (bv === null) return -1;
      if (av !== bv) return (av < bv ? -1 : 1) * (direction === 'asc' ? 1 : -1);
      return listId(a) < listId(b) ? -1 : listId(a) > listId(b) ? 1 : 0;
    });
    rows.forEach(function (row) { tbody.appendChild(row); });
    refresh();
  }
  Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
    button.addEventListener('click', function () {
      var field = button.getAttribute('data-sort');
      apply(field, field === key && dir === 'desc' ? 'asc' : 'desc');
    });
  });
  refresh();
})();
`.trim();

// Same columns as the updated-lists table from Changes onward; the first two
// columns carry sitemap/verification dates instead of the change ledger date.
export function renderListSitemapGapTable(rows: ListSitemapGapRow[]): string {
  if (rows.length === 0) return '<p>No verified sitemap-gap lists are available.</p>';

  const numOrDash = (value: number | null): string => (value === null ? '—' : formatCount(value));
  const textOrDash = (value: string | null): string => (value ? escapeHtml(value) : '—');
  const dateOrBlank = (value: string | null): string => (value ? escapeHtml(value) : '');
  const dataValue = (value: number | null): string => (value === null ? '' : String(value));
  const sortableHead = (
    field: keyof typeof LIST_SITEMAP_GAP_SORT_ATTRIBUTES,
    label: string,
    cls: string,
  ): string =>
    `<th class="${cls}"><button type="button" class="sort-btn" data-sort="${field}">${label} <span class="sort-arrow" aria-hidden="true"></span></button></th>`;

  const body = rows
    .map((row, index) => {
      const listId = escapeHtml(row.listId);
      const title = escapeHtml(row.title || row.listId);
      const listHref = `https://www.goodreads.com/list/show/${encodeURIComponent(row.listId)}`;
      const creator = row.creatorId
        ? `<a href="https://www.goodreads.com/list/created/${encodeURIComponent(row.creatorId)}" target="_blank" rel="noopener noreferrer">${textOrDash(row.creatorName || row.creatorId)}</a>`
        : textOrDash(row.creatorName);
      const lastSitemap = dateOrBlank(row.lastSitemapDate);
      const lastVerified = dateOrBlank(row.lastVerifiedAt);
      return `<tr data-list-id="${listId}" data-last-sitemap="${lastSitemap}" data-last-verified="${lastVerified}" data-changes="${row.numChanged}" data-books="${dataValue(row.numBooks)}" data-voters="${dataValue(row.numVoters)}" data-likes="${dataValue(row.numLikes)}"><td class="num">${index + 1}</td><td class="date">${lastSitemap}</td><td class="date">${lastVerified}</td><td class="num">${formatCount(row.numChanged)}</td><td><a href="${listHref}" target="_blank" rel="noopener noreferrer">${title}</a></td><td class="num">${numOrDash(row.numBooks)}</td><td class="num">${numOrDash(row.numVoters)}</td><td class="num">${numOrDash(row.numLikes)}</td><td class="date">${textOrDash(row.createdAt)}</td><td>${creator}</td></tr>`;
    })
    .join('\n');

  return [
    '<table id="list-sitemap-gap-table" data-default-sort="lastSitemap">',
    `<thead><tr><th class="num">#</th>${sortableHead('lastSitemap', 'Last sitemap', 'date')}${sortableHead('lastVerified', 'Last verified', 'date')}${sortableHead('numChanged', 'Changes', 'num')}<th>List</th>${sortableHead('numBooks', 'Books', 'num')}${sortableHead('numVoters', 'Voters', 'num')}${sortableHead('numLikes', 'Likes', 'num')}<th class="date">Created</th><th>Creator</th></tr></thead>`,
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

export const LIST_SITEMAP_GAP_SORT_SCRIPT = `
(function () {
  var table = document.querySelector('#list-sitemap-gap-table');
  if (!table) return;
  var tbody = table.querySelector('tbody');
  if (!tbody) return;
  var rows = Array.prototype.slice.call(tbody.rows);
  var key = table.getAttribute('data-default-sort') || 'lastSitemap';
  var dir = 'desc';
  var dataAttrs = ${JSON.stringify(LIST_SITEMAP_GAP_SORT_ATTRIBUTES)};
  function value(row, field) {
    var raw = row.getAttribute('data-' + dataAttrs[field]);
    if (raw === null || raw === '') return null;
    return field === 'lastSitemap' || field === 'lastVerified' ? raw : Number(raw);
  }
  function listId(row) {
    return row.getAttribute('data-list-id') || '';
  }
  function refresh() {
    Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
      var field = button.getAttribute('data-sort');
      var arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = field === key ? (dir === 'asc' ? '\\u2191' : '\\u2193') : '';
    });
  }
  function apply(field, direction) {
    key = field;
    dir = direction;
    rows.sort(function (a, b) {
      var av = value(a, field);
      var bv = value(b, field);
      if (av === null && bv === null) return listId(a) < listId(b) ? -1 : listId(a) > listId(b) ? 1 : 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      if (av !== bv) return (av < bv ? -1 : 1) * (direction === 'asc' ? 1 : -1);
      return listId(a) < listId(b) ? -1 : listId(a) > listId(b) ? 1 : 0;
    });
    rows.forEach(function (row) { tbody.appendChild(row); });
    refresh();
  }
  Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
    button.addEventListener('click', function () {
      var field = button.getAttribute('data-sort');
      apply(field, field === key && dir === 'desc' ? 'asc' : 'desc');
    });
  });
  refresh();
})();
`.trim();

export const LIST_SORT_SCRIPT = `
(function () {
  var table = document.querySelector('#lists-table');
  if (!table) return;
  var tbody = table.querySelector('tbody');
  if (!tbody) return;
  var rows = Array.prototype.slice.call(tbody.rows);
  var key = table.getAttribute('data-default-sort') || 'numBooks';
  var dir = (key === 'createdAt') ? 'asc' : 'desc';
  var dataAttrs = ${JSON.stringify(LIST_SORT_ATTRIBUTES)};
  function value(row, field) {
    var raw = row.getAttribute('data-' + (dataAttrs[field] || field));
    if (raw === null || raw === '') return null;
    return field === 'createdAt' ? raw : Number(raw);
  }
  function listId(row) {
    return row.getAttribute('data-list-id') || '';
  }
  function refresh() {
    Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
      var field = button.getAttribute('data-sort');
      var arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = field === key ? (dir === 'asc' ? '\\u2191' : '\\u2193') : '';
    });
  }
  function apply(field, direction) {
    key = field;
    dir = direction;
    rows.sort(function (a, b) {
      var av = value(a, field);
      var bv = value(b, field);
      if (av === null && bv === null) return listId(a) < listId(b) ? -1 : listId(a) > listId(b) ? 1 : 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      if (av !== bv) return (av < bv ? -1 : 1) * (direction === 'asc' ? 1 : -1);
      return listId(a) < listId(b) ? -1 : listId(a) > listId(b) ? 1 : 0;
    });
    rows.forEach(function (row) { tbody.appendChild(row); });
    refresh();
  }
  Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
    button.addEventListener('click', function () {
      var field = button.getAttribute('data-sort');
      apply(field, field === key && dir === 'desc' ? 'asc' : 'desc');
    });
  });
  refresh();
})();
`.trim();

const LIST_CREATOR_SORT_SCRIPT = `
(function () {
  var table = document.querySelector('#list-creators');
  if (!table) return;
  var tbody = table.querySelector('tbody');
  if (!tbody) return;
  var rows = Array.prototype.slice.call(tbody.rows);
  var key = table.getAttribute('data-default-sort') || 'lists';
  var dir = 'desc';
  function value(row, field) {
    var raw = row.getAttribute('data-' + field);
    return raw === null || raw === '' ? null : Number(raw);
  }
  function creatorId(row) {
    // Link-less creator rows have an empty id; keep them last on ties, as the
    // server-side default sort does.
    return row.getAttribute('data-creator-id') || '~';
  }
  function refresh() {
    Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
      var field = button.getAttribute('data-sort');
      var arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = field === key ? (dir === 'asc' ? '\\u2191' : '\\u2193') : '';
    });
  }
  function apply(field, direction) {
    key = field;
    dir = direction;
    rows.sort(function (a, b) {
      var av = value(a, field);
      var bv = value(b, field);
      if (av === null && bv === null) return creatorId(a) < creatorId(b) ? -1 : creatorId(a) > creatorId(b) ? 1 : 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      if (av !== bv) return (av < bv ? -1 : 1) * (direction === 'asc' ? 1 : -1);
      return creatorId(a) < creatorId(b) ? -1 : creatorId(a) > creatorId(b) ? 1 : 0;
    });
    rows.forEach(function (row) { tbody.appendChild(row); });
    refresh();
  }
  Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
    button.addEventListener('click', function () {
      var field = button.getAttribute('data-sort');
      apply(field, field === key && dir === 'desc' ? 'asc' : 'desc');
    });
  });
  refresh();
})();
`.trim();

export function renderListCreatorTable(
  creators: ListCreatorRow[],
  sortBy: ListCreatorSortField = 'lists',
): string {
  if (creators.length === 0) return '<p>No list creators matched this report.</p>';

  const sortableHead = (field: string, label: string): string =>
    `<th class="num"><button type="button" class="sort-btn" data-sort="${field}">${escapeHtml(label)} <span class="sort-arrow" aria-hidden="true"></span></button></th>`;

  const body = creators
    .map((creator, index) => {
      const name = escapeHtml(creator.creatorName || creator.creatorId || '—');
      // Creator-less lists (deleted users) have no lists-created URL: show the
      // scraped name as plain text, as the per-list reports do.
      const creatorCell = creator.creatorId
        ? `<a href="https://www.goodreads.com/list/created/${encodeURIComponent(creator.creatorId)}" target="_blank" rel="noopener noreferrer">${name}</a>`
        : name;
      const likes = creator.hasLikes ? formatCount(creator.numLikes) : '—';
      const likesValue = creator.hasLikes ? String(creator.numLikes) : '';
      return `<tr data-creator-id="${escapeHtml(creator.creatorId || '')}" data-lists="${creator.numLists}" data-books="${creator.numBooks}" data-voters="${creator.numVoters}" data-likes="${likesValue}"><td class="num">${index + 1}</td><td>${creatorCell}</td><td class="num">${formatCount(creator.numLists)}</td><td class="num">${formatCount(creator.numBooks)}</td><td class="num">${formatCount(creator.numVoters)}</td><td class="num">${likes}</td></tr>`;
    })
    .join('\n');

  return [
    `<table id="list-creators" data-default-sort="${sortBy}">`,
    `<thead><tr><th class="num">#</th><th>Creator</th>${sortableHead('lists', 'Lists created')}${sortableHead('books', 'Books')}${sortableHead('voters', 'Voters')}${sortableHead('likes', 'Likes')}</tr></thead>`,
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

export function renderGenreStatsTable(rows: GenreStatRow[], sortBy: GenreSortField): string {
  if (rows.length === 0) return '<p>No genres matched this report.</p>';

  const sortableHead = (field: GenreSortField): string =>
    `<th class="num"><button type="button" class="sort-btn" data-sort="${field}">${escapeHtml(
      GENRE_SORT_FIELDS.find((candidate) => candidate.field === field)!.label,
    )} <span class="sort-arrow" aria-hidden="true"></span></button></th>`;

  const body = rows
    .map((row, index) => {
      const name = escapeHtml(row.name);
      const tagHref = `https://www.goodreads.com/shelf/show/${encodeURIComponent(row.slug)}`;
      const genreHref = `https://www.goodreads.com/genres/${encodeURIComponent(row.slug)}`;
      return `<tr data-genre="${name}" data-books="${row.books}" data-points="${row.points}" data-ratings="${row.ratings}" data-weighted-ratings="${row.weightedRatings}"><td class="num">${index + 1}</td><td>${name} <span class="genre-links">(<a href="${tagHref}" target="_blank" rel="noopener noreferrer">tag</a> · <a href="${genreHref}" target="_blank" rel="noopener noreferrer">genre</a>)</span></td><td class="num">${formatCount(row.books)}</td><td class="num">${formatCount(row.points)}</td><td class="num">${formatCount(row.ratings)}</td><td class="num">${formatCount(row.weightedRatings)}</td></tr>`;
    })
    .join('\n');

  const head = GENRE_SORT_FIELDS.map((field) => sortableHead(field.field)).join('');
  return [
    `<table id="genre-stats" data-default-sort="${sortBy}">`,
    `<thead><tr><th class="num">#</th><th>Genre</th>${head}</tr></thead>`,
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

export function selectGenreYears(
  counts: ReadonlyMap<number, number>,
  minWorks: number = GENRE_BY_YEAR_MIN_WORKS,
): number[] {
  return [...counts.entries()]
    .filter(([, works]) => works >= minWorks)
    .map(([year]) => year)
    .sort((a, b) => a - b);
}

// The table's columns are the overall top genres across every published year,
// so a reader can compare the same genres year by year. Each year row shows its
// own ranking; a genre missing from a row simply did not appear that year.
export function selectTopGenresAcrossYears(
  rows: GenreYearRow[],
  limit: number = GENRE_BY_YEAR_TOP_GENRES,
): GenreStatRow[] {
  const totals = new Map<string, GenreStatRow>();
  for (const row of rows) {
    for (const stat of row.genres.values()) {
      let total = totals.get(stat.name);
      if (!total) {
        total = { ...stat, books: 0, points: 0, ratings: 0, weightedRatings: 0 };
        totals.set(stat.name, total);
      }
      total.books += stat.books;
      total.points += stat.points;
      total.ratings += stat.ratings;
      total.weightedRatings += stat.weightedRatings;
    }
  }
  return sortGenreStats([...totals.values()], 'points').slice(0, limit);
}

export function renderGenreYearTable(
  rows: GenreYearRow[],
  years: readonly number[],
  topGenres: readonly GenreStatRow[],
): string {
  if (rows.length === 0 || topGenres.length === 0) return '<p>No genre-year data matched this report.</p>';

  const byYear = new Map(rows.map((row) => [row.year, row]));
  const head = topGenres
    .map((genre) => {
      const href = `https://www.goodreads.com/genres/${encodeURIComponent(genre.slug)}`;
      return `<th class="num"><a href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(genre.name)}</a></th>`;
    })
    .join('');
  const body = years
    .map((year) => {
      const row = byYear.get(year);
      const cells = topGenres.map((genre) => {
        const stat = row?.genres.get(genre.name);
        if (!stat) return '<td class="num">—</td>';
        return `<td class="num">${formatCount(stat.points)}</td>`;
      });
      return `<tr data-year="${year}" data-works="${row?.works ?? 0}"><th scope="row" class="num">${year}</th>${cells.join('')}</tr>`;
    })
    .join('\n');

  return [
    '<table id="genre-by-year">',
    `<thead><tr><th class="num">Year</th>${head}</tr></thead>`,
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

export const GENRE_SORT_SCRIPT = `
(function () {
  var table = document.querySelector('#genre-stats');
  if (!table) return;
  var tbody = table.querySelector('tbody');
  if (!tbody) return;
  var rows = Array.prototype.slice.call(tbody.rows);
  var key = table.getAttribute('data-default-sort') || 'points';
  var dir = 'desc';
  var dataAttrs = ${JSON.stringify(GENRE_SORT_ATTRIBUTES)};
  function value(row, field) {
    var raw = row.getAttribute('data-' + dataAttrs[field]);
    return raw === null || raw === '' ? null : Number(raw);
  }
  function name(row) { return row.getAttribute('data-genre') || ''; }
  function refresh() {
    Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
      var field = button.getAttribute('data-sort');
      var arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = field === key ? (dir === 'asc' ? '\\u2191' : '\\u2193') : '';
    });
  }
  function apply(field, direction) {
    key = field;
    dir = direction;
    rows.sort(function (a, b) {
      var av = value(a, field);
      var bv = value(b, field);
      if (av !== bv) return (av < bv ? -1 : 1) * (direction === 'asc' ? 1 : -1);
      return name(a).localeCompare(name(b));
    });
    rows.forEach(function (row) { tbody.appendChild(row); });
    refresh();
  }
  Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
    button.addEventListener('click', function () {
      var field = button.getAttribute('data-sort');
      apply(field, field === key && dir === 'desc' ? 'asc' : 'desc');
    });
  });
  refresh();
})();
`.trim();

// ---------------------------------------------------------------------------
// Genres + similarity tags (HTML form of tagPairings.sh --byGenre)
// ---------------------------------------------------------------------------

export interface GenreSimilarityTag {
  tag: string;
  // Current book-set Jaccard, recomputed at publish time (the xref stores no
  // score). Null when the genre or tag has no scraped book set.
  pct: number | null;
  overlap?: number;
  union?: number;
}

export interface GenreSimilarityTagsRow {
  genre: string;
  tags: GenreSimilarityTag[];
}

// Mirrors listRollUp() in src/tagPairings.ts for membership/order, then scores
// each committed mapping against the live tag_books sets. Only the genre and
// roll-in tag sets we need are streamed, so the ~1.55M-row xref stays flat.
export function loadGenreSimilarityTags(): GenreSimilarityTagsRow[] {
  const byGenre = new Map<string, string[]>();
  const rows = getDb()
    .prepare('SELECT genre_name, tag_name FROM genre_tag_xref WHERE kind = ?')
    .all('similarity') as { genre_name: string; tag_name: string }[];
  for (const row of rows) {
    const genre = String(row.genre_name);
    const tags = byGenre.get(genre) ?? [];
    tags.push(String(row.tag_name));
    byGenre.set(genre, tags);
  }
  if (byGenre.size === 0) return [];

  const needed = new Set<string>(byGenre.keys());
  for (const tags of byGenre.values()) for (const tag of tags) needed.add(tag);
  const sets = new Map<string, Set<string>>();
  for (const row of streamTagBookRows()) {
    if (!needed.has(row.tagName)) continue;
    let books = sets.get(row.tagName);
    if (!books) {
      books = new Set();
      sets.set(row.tagName, books);
    }
    books.add(row.bookId);
  }

  return [...byGenre.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([genre, tags]) => ({
      genre,
      tags: tags
        .sort((a, b) => a.localeCompare(b))
        .map((tag) => {
          const genreBooks = sets.get(genre);
          const tagBooks = sets.get(tag);
          if (!genreBooks?.size || !tagBooks?.size) return { tag, pct: null };
          const match = rankPairings(genreBooks, [{ tag, books: tagBooks }])[0];
          return { tag, pct: match?.pct ?? null, overlap: match?.overlap, union: match?.union };
        }),
    }));
}

export function renderGenreSimilarityTagsIntro(rows: GenreSimilarityTagsRow[]): string {
  const totalTags = rows.reduce((sum, row) => sum + row.tags.length, 0);
  if (rows.length === 0) {
    return '<p>No <code>kind=similarity</code> tag→genre rows are committed yet. Run <code>./tagPairings.sh --loadXref &lt;pct&gt;</code> to populate them, then regenerate the site.</p>';
  }
  return `<p>HTML form of <code>./tagPairings.sh --byGenre</code>, plus the exact match: ${formatCount(
    rows.length,
  )} genres with ${formatCount(totalTags)} similarity tags, from the committed <code>genre_tag_xref</code> (<code>kind=similarity</code> only; curated <code>exact</code>/<code>cognate</code> rows are omitted). Genres and tags are alphabetical. Each genre links to its Goodreads genre page and, via <code>(tag)</code>, to the shelf tag of the same name.</p>
<p>The percentage is the current book-set Jaccard similarity (shared books ÷ union of the two shelves), recomputed from <code>tag_books</code> when the site is generated — <code>n/a</code> means that genre or tag has no scraped book set yet.</p>`;
}

export function renderGenreSimilarityTagsTable(rows: GenreSimilarityTagsRow[]): string {
  if (rows.length === 0) return '';
  const link = (href: string, label: string): string =>
    `<a href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
  const body = rows
    .map((row, index) => {
      const genreHref = `https://www.goodreads.com/genres/${encodeURIComponent(row.genre)}`;
      const sameNameTagHref = `https://www.goodreads.com/shelf/show/${encodeURIComponent(row.genre)}`;
      const tags = row.tags
        .map((entry) => {
          const tagLink = link(`https://www.goodreads.com/shelf/show/${encodeURIComponent(entry.tag)}`, entry.tag);
          const pct = entry.pct == null ? ' <span class="muted">n/a</span>' : ` <span class="muted">(${entry.pct.toFixed(1)}%)</span>`;
          return `${tagLink}${pct}`;
        })
        .join(', ');
      return `<tr><td class="num">${formatCount(index + 1)}</td><td dir="ltr">${link(
        genreHref,
        row.genre,
      )} <span class="genre-links">(${link(sameNameTagHref, 'tag')})</span> <span class="muted">(${formatCount(
        row.tags.length,
      )})</span></td><td dir="ltr">${tags}</td></tr>`;
    })
    .join('\n');

  return [
    '<table>',
    '<thead><tr><th class="num">#</th><th>Genre</th><th>Similarity tags</th></tr></thead>',
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// List tags (unified list_tags xref)
// ---------------------------------------------------------------------------

export interface ListTagCount {
  tagName: string;
  lists: number;
}

export function loadListTagRows(limit: number): ListTagCount[] {
  return getDb()
    .prepare(
      `SELECT tag_name AS tagName, COUNT(*) AS lists
       FROM list_tags
       GROUP BY tag_name
       ORDER BY lists DESC, tag_name ASC
       LIMIT @limit`,
    )
    .all({ limit }) as ListTagCount[];
}

export function countListTags(): number {
  const row = getDb()
    .prepare('SELECT COUNT(DISTINCT tag_name) AS c FROM list_tags')
    .get() as { c: number };
  return Number(row.c);
}

export function loadListTagNameSet(): Set<string> {
  const rows = getDb().prepare('SELECT DISTINCT tag_name FROM list_tags').all() as { tag_name: string }[];
  return new Set(rows.map((row) => row.tag_name.toLowerCase()));
}

export function renderListTagTable(rows: ListTagCount[]): string {
  if (rows.length === 0) return '<p>No list tags matched this report.</p>';

  const body = rows
    .map((row, index) => {
      const tag = escapeHtml(row.tagName);
      const href = `https://www.goodreads.com/list/tag/${encodeURIComponent(row.tagName)}`;
      return `<tr><td class="num">${index + 1}</td><td><a href="${href}" target="_blank" rel="noopener noreferrer">${tag}</a></td><td class="num">${formatCount(row.lists)}</td></tr>`;
    })
    .join('\n');

  return [
    '<table>',
    '<thead><tr><th class="num">#</th><th>Tag</th><th class="num">Lists</th></tr></thead>',
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

export function renderTagFirstPagePicksTable(rows: TagFirstPagePickRow[]): string {
  if (rows.length === 0) return '<p>No books matched this report.</p>';

  const body = rows
    .map((row, index) => {
      const title = escapeHtml(row.title || row.bookId);
      const href = `https://www.goodreads.com/book/show/${encodeURIComponent(row.bookId)}`;
      const author = renderAuthorLink(row.author, row.authorId || '');
      const avg = row.avgRating == null ? '—' : row.avgRating.toFixed(2);
      return `<tr><td class="num">${index + 1}</td><td><a href="${href}" target="_blank" rel="noopener noreferrer">${title}</a></td><td>${author}</td><td class="num">${formatCount(row.tagCount)}</td><td class="num">${formatCount(row.ratings)}</td><td class="num">${avg}</td></tr>`;
    })
    .join('\n');

  return [
    '<table>',
    '<thead><tr><th class="num">#</th><th>Title</th><th>Author</th><th class="num">First-page tags</th><th class="num">Ratings</th><th class="num">Avg</th></tr></thead>',
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Top tags from the /shelf directory snapshot
// ---------------------------------------------------------------------------

export interface TopTagRow extends ShelfTagDirectoryRow {
  hasListTag: boolean;
  // Exact genre match, falling back to a curated genre_tag_xref association.
  genreName: string | null;
}

// The snapshot rows already arrive in directory order (book count desc, rank
// asc). Enrich them with existence flags so the report can link out to the
// local list-tag and genre catalogs without one query per row.
export function loadTopTagRows(limit: number = TAG_DIRECTORY_REPORT_LIMIT): TopTagRow[] {
  const rows = loadShelfTagDirectory(limit);
  const db = getDb();
  const listTags = new Set(
    (db.prepare('SELECT DISTINCT tag_name FROM list_tags').all() as { tag_name: string }[]).map(
      (row) => String(row.tag_name).toLowerCase(),
    ),
  );
  const genreNames = new Set(
    (db.prepare('SELECT name FROM genres').all() as { name: string }[]).map((row) => String(row.name).toLowerCase()),
  );
  const genreByTag = new Map<string, string>();
  const xrefs = db
    .prepare(
      `SELECT tag_name AS tagName, genre_name AS genreName, kind
       FROM genre_tag_xref
       ORDER BY CASE kind WHEN 'exact' THEN 0 ELSE 1 END, genre_name ASC`,
    )
    .all() as { tagName: string; genreName: string; kind: string }[];
  for (const xref of xrefs) {
    const tag = String(xref.tagName).toLowerCase();
    if (!genreByTag.has(tag)) genreByTag.set(tag, xref.genreName);
  }

  return rows.map((row) => {
    const tag = String(row.tagName).toLowerCase();
    return {
      ...row,
      hasListTag: listTags.has(tag),
      genreName: genreNames.has(tag) ? tag : genreByTag.get(tag) ?? null,
    };
  });
}

export function renderTopTagIntro(rows: TopTagRow[]): string {
  const scraped = rows
    .map((row) => row.scrapedAt)
    .filter(Boolean)
    .sort();
  const stamp = scraped.length > 0 ? ` Snapshot taken ${escapeHtml(formatGeneratedAt(scraped[scraped.length - 1]))}.` : '';
  return `<p>Top ${formatCount(TAG_DIRECTORY_REPORT_LIMIT)} tags from the Goodreads <code>/shelf</code> directory snapshot, in directory order. Shows the directory rank, advertised # books and scrape date. Shelf links go to Goodreads; list tag and genre links appear only when a matching local entry exists.${stamp}</p>`;
}

export type TopTagSortField = 'rank' | 'tagName' | 'bookCount' | 'scrapedAt';

export const TOP_TAG_SORT_ATTRIBUTES: Record<TopTagSortField, string> = {
  rank: 'rank',
  tagName: 'tag-name',
  bookCount: 'book-count',
  scrapedAt: 'scraped-at',
};

export function renderTopTagTable(rows: TopTagRow[]): string {
  if (rows.length === 0) {
    return '<p>No shelf directory snapshot found. Run <code>npm run shelf-tag-directory</code> to capture one.</p>';
  }

  const sortableHead = (field: TopTagSortField, label: string, numeric = false): string =>
    `<th${numeric ? ' class="num"' : ''}><button type="button" class="sort-btn" data-sort="${field}">${escapeHtml(
      label,
    )} <span class="sort-arrow" aria-hidden="true"></span></button></th>`;
  const ordered = [...rows].sort(
    (a, b) => a.rank - b.rank || a.tagName.localeCompare(b.tagName),
  );
  const body = ordered
    .map((row) => {
      const href = `https://www.goodreads.com/shelf/show/${encodeURIComponent(row.tagName)}`;
      const links = [
        `<a href="${href}" target="_blank" rel="noopener noreferrer">shelf</a>`,
        row.hasListTag
          ? `<a href="https://www.goodreads.com/list/tag/${encodeURIComponent(row.tagName)}" target="_blank" rel="noopener noreferrer">list tag</a>`
          : '',
        row.genreName
          ? `<a href="https://www.goodreads.com/genres/${encodeURIComponent(row.genreName)}" target="_blank" rel="noopener noreferrer">genre</a>`
          : '',
      ]
        .filter(Boolean)
        .join(' · ');
      return `<tr data-rank="${row.rank}" data-tag-name="${escapeHtml(
        row.tagName,
      )}" data-book-count="${row.bookCount}" data-scraped-at="${escapeHtml(
        row.scrapedAt,
      )}"><td class="num">${formatCount(row.rank)}</td><td>${escapeHtml(row.tagName)}</td><td class="num">${formatCount(
        row.bookCount,
      )}</td><td class="date">${escapeHtml(row.scrapedAt ? formatGeneratedAt(row.scrapedAt) : '—')}</td><td>${links}</td></tr>`;
    })
    .join('\n');

  return [
    '<table id="top-tags-table" data-default-sort="rank">',
    `<thead><tr>${sortableHead('rank', '#', true)}${sortableHead('tagName', 'Tag')}${sortableHead(
      'bookCount',
      '# books',
      true,
    )}${sortableHead('scrapedAt', 'Scraped')}<th>Links</th></tr></thead>`,
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

export const TOP_TAG_SORT_SCRIPT = `
(function () {
  var table = document.querySelector('#top-tags-table');
  if (!table) return;
  var tbody = table.querySelector('tbody');
  if (!tbody) return;
  var rows = Array.prototype.slice.call(tbody.rows);
  var key = table.getAttribute('data-default-sort') || 'rank';
  var dir = 'asc';
  var dataAttrs = ${JSON.stringify(TOP_TAG_SORT_ATTRIBUTES)};
  var numeric = { rank: true, bookCount: true };
  function value(row, field) {
    var raw = row.getAttribute('data-' + dataAttrs[field]);
    if (raw === null || raw === '') return null;
    return numeric[field] ? Number(raw) : raw;
  }
  function refresh() {
    Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
      var field = button.getAttribute('data-sort');
      var arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = field === key ? (dir === 'asc' ? '\\u2191' : '\\u2193') : '';
    });
  }
  function apply(field, direction) {
    key = field;
    dir = direction;
    rows.sort(function (a, b) {
      var av = value(a, field);
      var bv = value(b, field);
      if (av === null && bv !== null) return 1;
      if (bv === null && av !== null) return -1;
      if (av === null && bv === null) return Number(a.getAttribute('data-rank')) - Number(b.getAttribute('data-rank'));
      var cmp = numeric[field]
        ? av - bv
        : String(av).localeCompare(String(bv));
      if (cmp !== 0) return (cmp < 0 ? -1 : 1) * (direction === 'asc' ? 1 : -1);
      return Number(a.getAttribute('data-rank')) - Number(b.getAttribute('data-rank'));
    });
    rows.forEach(function (row) { tbody.appendChild(row); });
    refresh();
  }
  Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
    button.addEventListener('click', function () {
      var field = button.getAttribute('data-sort');
      apply(field, field === key && dir === 'asc' ? 'desc' : 'asc');
    });
  });
  refresh();
})();
`.trim();

// ---------------------------------------------------------------------------
// Tag coverage — greedy set-cover over tag_books (HTML form of tagCoverage.sh)
// ---------------------------------------------------------------------------

export interface TagCoverageReportData {
  rows: TagCoverageRow[];
  totalBooks: number;
  totalTags: number;
  reachedFull: boolean;
}

// Same greedy order as `./tagCoverage.sh --limit 10000`. Rows are streamed from
// tag_books so site generation doesn't materialize the full 1.55M-row xref.
export function loadTagCoverageReportRows(
  limit: number = TAG_COVERAGE_REPORT_LIMIT,
): TagCoverageReportData {
  const result = computeTagCoverage(streamTagBookRows(), limit, loadTagCoverageRatings());
  return {
    rows: result.rows,
    totalBooks: result.totalBooks,
    totalTags: result.totalTags,
    reachedFull: result.totalBooks > 0 && result.rows[result.rows.length - 1]?.pct >= 100,
  };
}

export function renderTagCoverageIntro(data: TagCoverageReportData): string {
  const picked = data.rows.length;
  const lastPct = picked ? data.rows[picked - 1].pct : 0;
  const outcome = data.reachedFull
    ? `${formatCount(picked)} of ${formatCount(data.totalTags)} tags were needed to reach 100% coverage; ${formatCount(
        Math.max(0, data.totalTags - picked),
      )} tags were never needed.`
    : `Stopped at the ${formatCount(TAG_COVERAGE_REPORT_LIMIT)}-tag cap with ${lastPct.toFixed(1)}% coverage; raise the limit in \`tagCoverage.sh\` to see more.`;
  return `<p>Greedy set-cover over the local <code>tag_books</code> xref: each row is the tag that adds the most previously uncovered books. The same order as <code>./tagCoverage.sh --limit ${formatCount(
    TAG_COVERAGE_REPORT_LIMIT,
  )}</code>, capped at ${formatCount(TAG_COVERAGE_REPORT_LIMIT)} tags.</p>
<p>${formatCount(data.totalBooks)} unique books across ${formatCount(data.totalTags)} tags. ${escapeHtml(outcome)}</p>
<p><code>books unique</code> counts books appearing in exactly one tag; <code>added</code> is the new books this tag contributes; <code>combined</code> is cumulative unique books covered. <code>(genre)</code> marks a tag whose name exactly matches a <code>genres.name</code> entry, and links to that Goodreads genre.</p>`;
}

export function renderTagCoverageTable(data: TagCoverageReportData): string {
  if (data.rows.length === 0) {
    return '<p>No <code>tag_books</code> rows found. Run a shelf-tag harvest first.</p>';
  }

  const genreSet = new Set(
    (getDb().prepare('SELECT name FROM genres').all() as { name: string }[]).map((row) => String(row.name)),
  );
  const body = data.rows
    .map((row, index) => {
      const tag = escapeHtml(row.tag);
      const shelfHref = `https://www.goodreads.com/shelf/show/${encodeURIComponent(row.tag)}`;
      const isGenre = genreSet.has(row.tag);
      const genreHref = `https://www.goodreads.com/genres/${encodeURIComponent(row.tag)}`;
      const label = `<a href="${shelfHref}" target="_blank" rel="noopener noreferrer">${tag}</a>${
        isGenre
          ? ` <a href="${genreHref}" target="_blank" rel="noopener noreferrer">(genre)</a>`
          : ''
      }`;
      const missing = Math.max(0, data.totalBooks - row.cumulative);
      const avgRatings = row.avgRatings == null ? '—' : formatCount(Math.round(row.avgRatings));
      return `<tr><td class="num">${formatCount(index + 1)}</td><td dir="ltr">${label}</td><td class="num">${formatCount(
        row.tagBooks,
      )}</td><td class="num">${avgRatings}</td><td class="num">${formatCount(row.newBooks)}</td><td class="num">${formatCount(
        row.cumulative,
      )}</td><td class="num">${formatCount(missing)}</td><td class="num">${row.pct.toFixed(1)}%</td></tr>`;
    })
    .join('\n');

  return [
    '<table>',
    '<thead><tr><th class="num">#</th><th>Tag</th><th class="num">Books unique</th><th class="num">Avg ratings</th><th class="num">Added</th><th class="num">Combined</th><th class="num">Missing</th><th class="num">Coverage %</th></tr></thead>',
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Top books per shelf tag (tag_books xref)
// ---------------------------------------------------------------------------

export interface TagBookRow {
  id: string;
  title: string;
  author: string;
  authorId: string;
  // First genre from books.genres, linked like the year reports' Genre column.
  genre: string;
  ratings: number;
  avgRating: number | null;
  // tag_books.shelved for this tag: how many times Goodreads showed the book
  // as shelved under the tag on the shelf page.
  shelved: number;
}

// Membership comes from the tag_books xref; the reported count is this tag's
// own shelf count, not the book's total number of distinct tags.
export function loadTagBookReports(
  tags: string[],
  limit: number = TAG_BOOK_REPORT_LIMIT,
): Map<string, TagBookRow[]> {
  const db = getDb();
  const byTag = new Map<string, TagBookRow[]>();
  const select = db.prepare(
    `SELECT b.id AS id, b.title AS title, b.author AS author, b.author_id AS authorId,
            b.genres AS genres, b.ratings AS ratings, b.avg_rating AS avgRating, tb.shelved AS shelved
     FROM tag_books tb
     JOIN books b ON b.id = tb.book_id
     WHERE tb.tag_name = ?
     ORDER BY b.ratings DESC, CAST(b.id AS INTEGER) ASC, b.id ASC
     LIMIT ?`,
  );
  for (const tag of tags) {
    const rows = select.all(tag, limit) as (Omit<TagBookRow, 'genre' | 'shelved'> & {
      genres: string | null;
      shelved: number | null;
    })[];
    const books: TagBookRow[] = rows.map((row) => ({
      id: String(row.id),
      title: row.title ?? '',
      author: row.author ?? '',
      authorId: row.authorId ?? '',
      genre: firstGenre(row.genres),
      ratings: Number(row.ratings) || 0,
      avgRating: row.avgRating == null ? null : Number(row.avgRating),
      shelved: Number(row.shelved) || 0,
    }));
    byTag.set(tag, books);
  }
  return byTag;
}

// True top-N by the tag's own shelf count for books carrying each tag, which
// reproduces the order of https://www.goodreads.com/shelf/show/<tag>. One CTE
// ranks each tag's xref rows with ROW_NUMBER(), so this is not merely the
// ratings top-N re-sorted and the 4.5M-row xref is not scanned once per tag.
export function loadTagBookReportsByTagCount(
  tags: string[],
  limit: number = TAG_BOOK_REPORT_LIMIT,
): Map<string, TagBookRow[]> {
  const db = getDb();
  const byTag = new Map<string, TagBookRow[]>(tags.map((tag) => [tag, []]));
  if (tags.length === 0) return byTag;

  const holes = tags.map(() => '?').join(', ');
  const rows = db
    .prepare(
      `WITH ranked AS (
         SELECT t.tag_name AS tagName,
                b.id AS id,
                b.title AS title,
                b.author AS author,
                b.author_id AS authorId,
                b.genres AS genres,
                b.ratings AS ratings,
                b.avg_rating AS avgRating,
                t.shelved AS shelved,
                ROW_NUMBER() OVER (
                  PARTITION BY t.tag_name
                  ORDER BY t.shelved DESC NULLS LAST, b.ratings DESC,
                           CAST(b.id AS INTEGER) ASC, b.id ASC
                ) AS rn
         FROM tag_books t
         JOIN books b ON b.id = t.book_id
         WHERE t.tag_name IN (${holes})
       )
       SELECT tagName, id, title, author, authorId, genres, ratings, avgRating, shelved
       FROM ranked
       WHERE rn <= ?
       ORDER BY tagName ASC, rn ASC`,
    )
    .all(...tags, limit) as (Omit<TagBookRow, 'genre'> & { tagName: string; genres: string | null })[];

  for (const row of rows) {
    const books = byTag.get(row.tagName) ?? [];
    books.push({
      id: String(row.id),
      title: row.title ?? '',
      author: row.author ?? '',
      authorId: row.authorId ?? '',
      genre: firstGenre(row.genres),
      ratings: Number(row.ratings) || 0,
      avgRating: row.avgRating == null ? null : Number(row.avgRating),
      shelved: Number(row.shelved) || 0,
    });
    byTag.set(row.tagName, books);
  }
  return byTag;
}

export function renderTagBookIntro(report: TagBookReport): string {
  const listHref = `https://www.goodreads.com/list/tag/${encodeURIComponent(report.tag)}`;
  const shelfHref = `https://www.goodreads.com/shelf/show/${encodeURIComponent(report.tag)}`;
  const metric = report.ranking === 'tagCount' ? 'shelf count for the tag' : 'number of ratings';
  return `<p>Top ${formatCount(TAG_BOOK_REPORT_LIMIT)} books tagged ${escapeHtml(report.tag)} by ${metric}, from the tag → book xref. Also shown: average rating and how many times each book was shelved under this tag. Browse the <a href="${listHref}" target="_blank" rel="noopener noreferrer">list tag for ${escapeHtml(report.tag)}</a>, <a href="${shelfHref}" target="_blank" rel="noopener noreferrer">shelf tag for ${escapeHtml(report.tag)}</a>, or click a column heading to sort.</p>`;
}

export const TAG_BOOK_SORT_ATTRIBUTES: Record<TagBookSortField, string> = {
  ratings: 'ratings',
  avgRating: 'avg-rating',
  shelved: 'shelved',
};

export type TagBookSortField = 'ratings' | 'avgRating' | 'shelved';

export function renderTagBookTable(books: TagBookRow[], ranking: TagBookRanking = 'ratings'): string {
  if (books.length === 0) return '<p>No books matched this report.</p>';

  const byId = (a: TagBookRow, b: TagBookRow): number =>
    (Number(a.id) || 0) - (Number(b.id) || 0) || a.id.localeCompare(b.id);
  const ordered = [...books].sort((a, b) =>
    ranking === 'tagCount'
      ? b.shelved - a.shelved || b.ratings - a.ratings || byId(a, b)
      : b.ratings - a.ratings || byId(a, b),
  );
  const sortableHead = (field: TagBookSortField, label: string): string =>
    `<th class="num"><button type="button" class="sort-btn" data-sort="${field}">${escapeHtml(label)} <span class="sort-arrow" aria-hidden="true"></span></button></th>`;
  const rows = ordered
    .map((book, index) => {
      const title = escapeHtml(book.title || book.id);
      const href = `https://www.goodreads.com/book/show/${encodeURIComponent(book.id)}`;
      const author = renderAuthorLink(book.author, book.authorId);
      const avg = book.avgRating === null ? '—' : book.avgRating.toFixed(2);
      return `<tr data-book-id="${escapeHtml(book.id)}" data-ratings="${book.ratings}" data-avg-rating="${
        book.avgRating === null ? '' : book.avgRating.toFixed(2)
      }" data-shelved="${book.shelved}"><td class="num">${index + 1}</td><td><a href="${href}" target="_blank" rel="noopener noreferrer">${title}</a></td><td>${author}</td><td>${renderGenreLink(book.genre)}</td><td class="num">${formatCount(book.ratings)}</td><td class="num">${avg}</td><td class="num">${formatCount(book.shelved)}</td></tr>`;
    })
    .join('\n');

  return [
    `<table id="tag-books-table" data-default-sort="${ranking === 'tagCount' ? 'shelved' : 'ratings'}">`,
    `<thead><tr><th class="num">#</th><th>Title</th><th>Author</th><th>Genre</th>${sortableHead('ratings', 'Ratings')}${sortableHead('avgRating', 'Avg rating')}${sortableHead('shelved', 'Shelved')}</tr></thead>`,
    '<tbody>',
    rows,
    '</tbody>',
    '</table>',
  ].join('\n');
}

export const TAG_BOOK_SORT_SCRIPT = `
(function () {
  var table = document.querySelector('#tag-books-table');
  if (!table) return;
  var tbody = table.querySelector('tbody');
  if (!tbody) return;
  var rows = Array.prototype.slice.call(tbody.rows);
  var key = table.getAttribute('data-default-sort') || 'ratings';
  var dir = 'desc';
  var dataAttrs = ${JSON.stringify(TAG_BOOK_SORT_ATTRIBUTES)};
  function value(row, field) {
    var raw = row.getAttribute('data-' + dataAttrs[field]);
    return raw === null || raw === '' ? null : Number(raw);
  }
  function bookId(row) { return row.getAttribute('data-book-id') || ''; }
  function refresh() {
    Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
      var field = button.getAttribute('data-sort');
      var arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = field === key ? (dir === 'asc' ? '\\u2191' : '\\u2193') : '';
    });
  }
  function apply(field, direction) {
    key = field;
    dir = direction;
    rows.sort(function (a, b) {
      var av = value(a, field);
      var bv = value(b, field);
      if (av === null && bv !== null) return 1;
      if (bv === null && av !== null) return -1;
      if (av !== null && bv !== null && av !== bv) {
        return (av < bv ? -1 : 1) * (direction === 'asc' ? 1 : -1);
      }
      return bookId(a).localeCompare(bookId(b));
    });
    rows.forEach(function (row) { tbody.appendChild(row); });
    refresh();
  }
  Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
    button.addEventListener('click', function () {
      var field = button.getAttribute('data-sort');
      apply(field, field === key && dir === 'desc' ? 'asc' : 'desc');
    });
  });
  refresh();
})();
`.trim();

export function renderAuthorTopBookHistogram(data: AuthorTopBookHistogramData): string {
  const intro = `<p>For each author, take their highest-rated book (by rating count) and bin it. Authors: ${formatCount(data.totalAuthors)} — ${formatCount(data.inAuthorCache)} in author cache, ${formatCount(data.notInAuthorCache)} not.</p>`;
  const body = data.buckets.map((bucket, i) => {
    const count = data.counts[i] || 0;
    const pct = data.totalAuthors > 0 ? ((count / data.totalAuthors) * 100).toFixed(1) : '0.0';
    return `<tr><td>${escapeHtml(bucket.label)}</td><td class="num">${formatCount(count)}</td><td class="num">${pct}%</td><td class="num">${formatCount(data.cumGE[i] || 0)}</td><td class="num">${formatCount(data.cumLE[i] || 0)}</td></tr>`;
  }).join('\n');

  return [
    intro,
    '<table>',
    '<thead><tr><th>Rating bracket</th><th class="num">Count</th><th class="num">%</th><th class="num">CUM &gt;=</th><th class="num">CUM &lt;=</th></tr></thead>',
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Highest Rated by Year rendering
// ---------------------------------------------------------------------------

export type YearBookSortField = 'avgRating' | 'ratings';

export const YEAR_BOOK_SORT_ATTRIBUTES: Record<YearBookSortField, string> = {
  avgRating: 'avg-rating',
  ratings: 'ratings',
};

function renderYearTableBody(
  books: YearBook[],
  intro: string,
  ordered: YearBook[],
  defaultSort: YearBookSortField,
): string {
  if (books.length === 0) return `${intro}\n<p>No books matched this report.</p>`;

  const sortableHead = (field: YearBookSortField, label: string): string =>
    `<th class="num${field === defaultSort ? ' rank-metric' : ''}"><button type="button" class="sort-btn" data-sort="${field}">${escapeHtml(label)} <span class="sort-arrow" aria-hidden="true"></span></button></th>`;
  const rows = ordered.map((book, index) => {
    const title = escapeHtml(book.title || book.id);
    const href = `https://www.goodreads.com/book/show/${encodeURIComponent(book.id)}`;
    const author = renderAuthorLink(book.author, book.authorId);
    return `<tr data-book-id="${escapeHtml(book.id)}" data-ratings="${book.ratings}" data-avg-rating="${book.avgRating.toFixed(2)}"><td class="num">${index + 1}</td><td><a href="${href}" target="_blank" rel="noopener noreferrer">${title}</a></td><td>${author}</td><td>${renderGenreLink(book.genre)}</td><td class="num">${book.avgRating.toFixed(2)}</td><td class="num">${formatCount(book.ratings)}</td></tr>`;
  });
  return [
    intro,
    `<table id="year-books-table" data-default-sort="${defaultSort}">`,
    `<thead><tr><th class="num">#</th><th>Title</th><th>Author</th><th>Genre</th>${sortableHead('avgRating', 'Avg rating')}${sortableHead('ratings', '# ratings')}</tr></thead>`,
    '<tbody>',
    rows.join('\n'),
    '</tbody>',
    '</table>',
  ].join('\n');
}

function yearBrowseLinks(year: number): string {
  const listTagHref = `https://www.goodreads.com/list/tag/${year}`;
  const shelfTagHref = `https://www.goodreads.com/shelf/show/${year}`;
  const popularHref = `https://www.goodreads.com/book/popular_by_date/${year}`;
  return `Browse the <a href="${listTagHref}" target="_blank" rel="noopener noreferrer">list tag for ${year}</a>, <a href="${shelfTagHref}" target="_blank" rel="noopener noreferrer">shelf tag for ${year}</a>, and <a href="${popularHref}" target="_blank" rel="noopener noreferrer">most popular books for ${year}</a>.`;
}

export const YEAR_BOOK_SORT_SCRIPT = `
(function () {
  var table = document.querySelector('#year-books-table');
  if (!table) return;
  var tbody = table.querySelector('tbody');
  if (!tbody) return;
  var rows = Array.prototype.slice.call(tbody.rows);
  var key = table.getAttribute('data-default-sort') || 'avgRating';
  var dir = 'desc';
  var dataAttrs = ${JSON.stringify(YEAR_BOOK_SORT_ATTRIBUTES)};
  function value(row, field) {
    var raw = row.getAttribute('data-' + dataAttrs[field]);
    return raw === null || raw === '' ? null : Number(raw);
  }
  function bookId(row) { return Number(row.getAttribute('data-book-id')) || 0; }
  function refresh() {
    Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
      var field = button.getAttribute('data-sort');
      var arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = field === key ? (dir === 'asc' ? '\\u2191' : '\\u2193') : '';
    });
  }
  function apply(field, direction) {
    key = field;
    dir = direction;
    rows.sort(function (a, b) {
      var av = value(a, field);
      var bv = value(b, field);
      if (av === null && bv !== null) return 1;
      if (bv === null && av !== null) return -1;
      if (av !== null && bv !== null && av !== bv) {
        return (av < bv ? -1 : 1) * (direction === 'asc' ? 1 : -1);
      }
      return bookId(a) - bookId(b);
    });
    rows.forEach(function (row) { tbody.appendChild(row); });
    refresh();
  }
  Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
    button.addEventListener('click', function () {
      var field = button.getAttribute('data-sort');
      apply(field, field === key && dir === 'desc' ? 'asc' : 'desc');
    });
  });
  refresh();
})();
`.trim();

export function renderYearTable(
  books: YearBook[],
  year: number,
  yearCount: number,
  totalCount: number,
  minRatingsCount: number,
): string {
  const workWord = (count: number): string => (count === 1 ? 'work' : 'works');
  const countLine = `<p>${formatCount(yearCount)} ${workWord(yearCount)} in ${year} out of ${formatCount(totalCount)} English-language ${workWord(totalCount)} in scope. ${formatCount(minRatingsCount)} ${workWord(minRatingsCount)} in ${year} have at least ${formatCount(YEAR_MIN_RATINGS)} ratings.</p>`;
  const intro = `${countLine}<p>Books published in ${year} with at least ${formatCount(YEAR_MIN_RATINGS)} ratings, excluding flagged books. One edition per work (highest-ratings edition kept). ${yearBrowseLinks(year)} Click a column heading to sort.</p>`;
  return renderYearTableBody(books, intro, [...books].sort((a, b) => compareYearWorstFirst(b, a)), 'avgRating');
}

export function renderTopRatedYearTable(
  books: YearBook[],
  year: number,
  yearCount: number,
  totalCount: number,
): string {
  const workWord = (count: number): string => (count === 1 ? 'work' : 'works');
  const countLine = `<p>${formatCount(yearCount)} ${workWord(yearCount)} in ${year} out of ${formatCount(totalCount)} English-language ${workWord(totalCount)} in scope.</p>`;
  const intro = `${countLine}<p>English-language works published in ${year}, ordered by number of ratings (most rated first), top ${formatCount(YEAR_REPORT_LIMIT)}. No minimum ratings requirement. One edition per work (highest-ratings edition kept). ${yearBrowseLinks(year)} Click a column heading to sort.</p>`;
  return renderYearTableBody(
    books,
    intro,
    [...books].sort((a, b) => compareTopRatedYearWorstFirst(b, a)),
    'ratings',
  );
}

// ---------------------------------------------------------------------------
// Titles rendering / second pass
// ---------------------------------------------------------------------------

// Pure over its input so the report rules are unit-testable without a DB.
export function computeTitleStats(titles: Iterable<string>): TitleStats {
  const firstCounts = new Map<string, number>();
  const lastCounts = new Map<string, number>();
  const wordCounts = new Map<string, number>();
  let total = 0;

  for (const raw of titles) {
    total++;
    const title = stripTitleSuffix(raw ?? '');
    if (!title) continue;

    const first = title.charAt(0);
    const last = title.charAt(title.length - 1);
    if (first) firstCounts.set(first, (firstCounts.get(first) ?? 0) + 1);
    if (last) lastCounts.set(last, (lastCounts.get(last) ?? 0) + 1);

    const word = extractFirstWord(raw ?? '');
    if (word) wordCounts.set(word, (wordCounts.get(word) ?? 0) + 1);
  }

  const toCharRows = (counts: Map<string, number>): TitleCharCount[] =>
    [...counts.entries()]
      .map(([char, count]) => ({ char, count }))
      .filter((row) => row.count >= TITLE_MIN_BOOKS)
      .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.char.charCodeAt(0) - b.char.charCodeAt(0)));

  const firstWords = [...wordCounts.entries()]
    .map(([word, count]) => ({ word, count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : a.word.localeCompare(b.word)));

  return { total, firstChar: toCharRows(firstCounts), lastChar: toCharRows(lastCounts), firstWords };
}

// Second pass: stream only the title column (O(1) memory beyond the distinct
// characters/words) so the main book scan can stay narrow.
export function scanTitles(): TitleStats {
  return computeTitleStats(
    (function* () {
      for (const row of streamRows<{ title: string | null }>('SELECT title FROM books')) {
        yield row.title ?? '';
      }
    })(),
  );
}

export function renderFirstWordTable(words: TitleWordCount[], tagNames?: ReadonlySet<string>): string {
  if (words.length === 0) return '<p>No titles matched this report.</p>';

  const body = words
    .map(
      (row, index) =>
        `<tr><td class="num">${index + 1}</td><td>${renderTagLabel(row.word, tagNames)}</td><td class="num">${formatCount(row.count)}</td></tr>`,
    )
    .join('\n');

  return [
    '<table>',
    '<thead><tr><th class="num">#</th><th>First word</th><th class="num">Books</th></tr></thead>',
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

interface PageCountBucket {
  label: string;
  min: number;
  max: number; // inclusive; Infinity for open-ended
}

function buildPageCountBuckets(maxPages: number): PageCountBucket[] {
  const buckets: PageCountBucket[] = [{ label: '0', min: 0, max: 0 }];
  // 1-25, 26-50, ... up to 300
  for (let start = 1; start <= 276; start += 25) {
    const end = start + 24;
    buckets.push({ label: `${start}-${end}`, min: start, max: end });
  }
  // 301-350, ... up to 600
  for (let start = 301; start <= 551; start += 50) {
    const end = start + 49;
    buckets.push({ label: `${start}-${end}`, min: start, max: end });
  }
  // 601-700 and 100-wide buckets upward, covering maxPages
  if (maxPages >= 601) {
    let start = 601;
    while (start <= maxPages) {
      const end = start + 99;
      buckets.push({ label: `${start}-${end}`, min: start, max: end });
      start = end + 1;
    }
  }
  return buckets;
}

function pageCountBucketIndex(pages: number, buckets: PageCountBucket[]): number {
  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    if (pages >= b.min && pages <= b.max) return i;
  }
  // Fallback: clamp into last bucket (should not happen if buckets cover max)
  return buckets.length - 1;
}

type PageFrequencyEntry = [pages: number, count: number];

export interface PageCountStats {
  min: number;
  max: number;
  mean: number;
  median: number;
  mode: number;
  modeCount: number;
  modeTies: number;
  total: number;
}

function pageFrequencyEntries(frequency: Map<number, number>): PageFrequencyEntry[] {
  return [...frequency.entries()]
    .filter(([pages, count]) => Number.isFinite(pages) && pages >= 0 && Number.isFinite(count) && count > 0)
    .sort(([a], [b]) => a - b);
}

function pageCountStatsFromEntries(entries: PageFrequencyEntry[], total: number): PageCountStats | null {
  if (total <= 0 || entries.length === 0) return null;

  let weightedSum = 0;
  let modeCount = 0;
  let modeTies = 0;
  for (const [pages, count] of entries) {
    weightedSum += pages * count;
    if (count > modeCount) {
      modeCount = count;
      modeTies = 1;
    } else if (count === modeCount) {
      modeTies++;
    }
  }

  // Weighted median: for an even book count, average the two middle books.
  const lowerPosition = Math.floor((total + 1) / 2);
  const upperPosition = Math.floor(total / 2) + 1;
  let seen = 0;
  let lowerValue: number | null = null;
  let upperValue: number | null = null;
  for (const [pages, count] of entries) {
    seen += count;
    if (lowerValue === null && seen >= lowerPosition) lowerValue = pages;
    if (upperValue === null && seen >= upperPosition) upperValue = pages;
    if (lowerValue !== null && upperValue !== null) break;
  }

  return {
    min: entries[0][0],
    max: entries[entries.length - 1][0],
    mean: weightedSum / total,
    median: ((lowerValue ?? entries[0][0]) + (upperValue ?? entries[0][0])) / 2,
    // Entries are page-sorted, so ties resolve to the fewest pages.
    mode: entries.find(([, count]) => count === modeCount)?.[0] ?? entries[0][0],
    modeCount,
    modeTies,
    total,
  };
}

export function computePageCountStats(frequency: Map<number, number>): PageCountStats | null {
  const entries = pageFrequencyEntries(frequency);
  const total = entries.reduce((sum, [, count]) => sum + count, 0);
  return pageCountStatsFromEntries(entries, total);
}

function formatStatValue(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return rounded.toLocaleString('en-US', { maximumFractionDigits: 1 });
}

function pageUnit(value: number): string {
  return value === 1 ? 'page' : 'pages';
}

export function renderPageCountPage(frequency: Map<number, number>): string {
  const entries = pageFrequencyEntries(frequency);
  const total = entries.reduce((sum, [, count]) => sum + count, 0);
  const maxPages = entries.length > 0 ? entries[entries.length - 1][0] : 0;

  const buckets = buildPageCountBuckets(maxPages);
  const counts = buckets.map(() => 0);
  // A bucket holding exactly one book can name that book's exact page count
  // instead of a range it does not actually use.
  const solePages = buckets.map(() => null as number | null);
  for (const [pages, count] of entries) {
    const index = pageCountBucketIndex(pages, buckets);
    counts[index] += count;
    solePages[index] = count === 1 && counts[index] === 1 ? pages : null;
  }

  const rows = buckets.flatMap((bucket, index) => {
    const count = counts[index];
    if (count === 0) return [];
    const label = count === 1 && solePages[index] !== null ? formatCount(solePages[index]!) : bucket.label;
    const share = total > 0 ? ((count / total) * 100).toFixed(1) : '0.0';
    return [`<tr><td>${escapeHtml(label)}</td><td class="num">${formatCount(count)}</td><td class="num">${share}%</td></tr>`];
  });

  const stats = pageCountStatsFromEntries(entries, total);
  const statsLine = stats
    ? `<p class="note"><strong>Min:</strong> ${formatCount(stats.min)} ${pageUnit(stats.min)} · <strong>Max:</strong> ${formatCount(stats.max)} ${pageUnit(stats.max)} · <strong>Mean:</strong> ${formatStatValue(stats.mean)} ${pageUnit(stats.mean)} · <strong>Median:</strong> ${formatStatValue(stats.median)} ${pageUnit(stats.median)} · <strong>Mode:</strong> ${formatCount(stats.mode)} ${pageUnit(stats.mode)} (${formatCount(stats.modeCount)} ${stats.modeCount === 1 ? 'work' : 'works'}${stats.modeTies > 1 ? `; ${formatCount(stats.modeTies)} page counts tied` : ''})</p>`
    : '';

  return [
    `<p>Based on ${formatCount(total)} English ${total === 1 ? 'work' : 'works'} with a page count.</p>`,
    ...(statsLine ? [statsLine] : []),
    '<table>',
    '<thead><tr><th>Pages</th><th class="num">Works</th><th class="num">Share</th></tr></thead>',
    '<tbody>',
    rows.join('\n'),
    '</tbody>',
    '</table>',
  ].join('\n');
}

export type LongestWorkSortField = 'pages' | 'ratings' | 'avgRating';

export const LONGEST_WORK_SORT_ATTRIBUTES: Record<LongestWorkSortField, string> = {
  pages: 'pages',
  ratings: 'ratings',
  avgRating: 'avg-rating',
};

export function renderLongestWorksTable(works: LongestWorkRow[]): string {
  if (works.length === 0) return '<p>No works matched this report.</p>';

  const byId = (a: LongestWorkRow, b: LongestWorkRow): number =>
    (Number(a.id) || 0) - (Number(b.id) || 0) || a.id.localeCompare(b.id);
  const ordered = [...works].sort((a, b) => b.pages - a.pages || b.ratings - a.ratings || byId(a, b));
  const sortableHead = (field: LongestWorkSortField, label: string): string =>
    `<th class="num"><button type="button" class="sort-btn" data-sort="${field}">${escapeHtml(label)} <span class="sort-arrow" aria-hidden="true"></span></button></th>`;
  const rows = ordered
    .map((work, index) => {
      const title = escapeHtml(work.title || work.id);
      const href = `https://www.goodreads.com/book/show/${encodeURIComponent(work.id)}`;
      const author = renderAuthorLink(work.author, work.authorId);
      const avg = work.avgRating === null ? '—' : work.avgRating.toFixed(2);
      return `<tr data-book-id="${escapeHtml(work.id)}" data-pages="${work.pages}" data-ratings="${work.ratings}" data-avg-rating="${
        work.avgRating === null ? '' : work.avgRating.toFixed(2)
      }"><td class="num">${index + 1}</td><td><a href="${href}" target="_blank" rel="noopener noreferrer">${title}</a></td><td>${author}</td><td>${renderGenreLink(work.genre)}</td><td class="num">${formatCount(work.pages)}</td><td class="num">${formatCount(work.ratings)}</td><td class="num">${avg}</td></tr>`;
    })
    .join('\n');

  return [
    '<table id="longest-works-table" data-default-sort="pages">',
    `<thead><tr><th class="num">#</th><th>Title</th><th>Author</th><th>Genre</th>${sortableHead('pages', 'Pages')}${sortableHead('ratings', 'Ratings')}${sortableHead('avgRating', 'Avg rating')}</tr></thead>`,
    '<tbody>',
    rows,
    '</tbody>',
    '</table>',
  ].join('\n');
}

export function renderLongestWorksPage(works: LongestWorkRow[], totalWithPages: number): string {
  const countLabel = totalWithPages === 1 ? 'work has' : 'works have';
  return [
    `<p>Top ${formatCount(LONGEST_WORKS_REPORT_LIMIT)} English works by page count. Each work is represented by its most-rated English edition — the same representative edition the Works (English) reports use — and ranked by that edition's page count. ${formatCount(totalWithPages)} English ${countLabel} a page count. Click a column heading to sort.</p>`,
    renderLongestWorksTable(works),
  ].join('\n');
}

const RECENTLY_DISCOVERED_SORT_ATTRIBUTES = {
  'first-seen': 'first-seen',
  ratings: 'ratings',
  'avg-rating': 'avg-rating',
} as const;

type RecentlyDiscoveredSortField = keyof typeof RECENTLY_DISCOVERED_SORT_ATTRIBUTES;

export function renderRecentlyDiscoveredTable(rows: RecentlyDiscoveredRow[], scopeId: BookScopeId): string {
  if (rows.length === 0) return '<p>No books matched this report.</p>';
  const isWorkIdScope = scopeId === 'work-id';
  const showWorkId = scopeId !== 'book-id';
  const discoveredLabel = isWorkIdScope ? 'Work discovered' : 'First seen';
  const sortableHead = (field: RecentlyDiscoveredSortField, label: string): string =>
    `<th class="num"><button type="button" class="sort-btn" data-sort="${field}">${escapeHtml(label)} <span class="sort-arrow" aria-hidden="true"></span></button></th>`;
  const header = [
    '<th class="num">#</th>',
    '<th>Title</th>',
    '<th>Author</th>',
    ...(showWorkId ? ['<th>Work ID</th>'] : []),
    sortableHead('first-seen', discoveredLabel),
    ...(isWorkIdScope ? ['<th class="num">Book rows</th>'] : []),
    sortableHead('ratings', 'Ratings'),
    sortableHead('avg-rating', 'Avg rating'),
  ].join('');
  const body = rows
    .map((row, index) => {
      const title = escapeHtml(row.title || row.id);
      const href = `https://www.goodreads.com/book/show/${encodeURIComponent(row.id)}`;
      const author = renderAuthorLink(row.author, row.authorId);
      const workCell = showWorkId
        ? `<td>${
            row.workId
              ? `<a href="https://www.goodreads.com/work/editions/${encodeURIComponent(row.workId)}" target="_blank" rel="noopener noreferrer">${escapeHtml(row.workId)}</a>`
              : '—'
          }</td>`
        : '';
      const bookRowsCell = isWorkIdScope ? `<td class="num">${formatCount(row.bookRows ?? 0)}</td>` : '';
      const avg = row.avgRating === null ? '—' : row.avgRating.toFixed(2);
      return `<tr data-book-id="${escapeHtml(row.id)}" data-first-seen="${escapeHtml(row.firstSeen)}" data-ratings="${row.ratings}" data-avg-rating="${
        row.avgRating === null ? '' : row.avgRating.toFixed(2)
      }"><td class="num">${index + 1}</td><td><a href="${href}" target="_blank" rel="noopener noreferrer">${title}</a></td><td>${author}</td>${workCell}<td>${escapeHtml(row.firstSeen)}</td>${bookRowsCell}<td class="num">${formatCount(row.ratings)}</td><td class="num">${avg}</td></tr>`;
    })
    .join('\n');
  return [
    '<table id="recently-discovered-table" data-default-sort="first-seen" data-default-direction="desc">',
    `<thead><tr>${header}</tr></thead>`,
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

export function renderRecentlyDiscoveredPage(
  scope: BookScope,
  rows: RecentlyDiscoveredRow[],
  limit: number = RECENTLY_DISCOVERED_LIMIT,
  minRatings: number = RECENTLY_DISCOVERED_MIN_RATINGS,
  maxRatings: number | null = null,
): string {
  const isWorkIdScope = scope.id === 'work-id';
  const ratingRange =
    maxRatings === null
      ? `at least ${formatCount(minRatings)} ratings`
      : `${formatCount(minRatings)}–${formatCount(maxRatings)} ratings`;
  const intro = isWorkIdScope
    ? `Top ${formatCount(Math.min(limit, rows.length))} work IDs by first discovery time, limited to works with ${ratingRange}. "Work discovered" is <code>MIN(books.first_seen)</code> across all book rows sharing the work ID; title/author/ratings come from the representative (or highest-rated) book row with ${ratingRange}. Click a column heading to sort.`
    : `Top ${formatCount(Math.min(limit, rows.length))} ${scopeUnitLabel(scope.id)} with ${ratingRange} by <code>books.first_seen</code> (most recently discovered first). Click a column heading to sort.`;
  return [`<p>${intro}</p>`, renderRecentlyDiscoveredTable(rows, scope.id)].join('\n');
}

export const RECENTLY_DISCOVERED_SORT_SCRIPT = `
(function () {
  var table = document.querySelector('#recently-discovered-table');
  if (!table) return;
  var tbody = table.querySelector('tbody');
  if (!tbody) return;
  var rows = Array.prototype.slice.call(tbody.rows);
  var key = table.getAttribute('data-default-sort') || 'first-seen';
  var dir = table.getAttribute('data-default-direction') === 'asc' ? 'asc' : 'desc';
  var dataAttrs = ${JSON.stringify(RECENTLY_DISCOVERED_SORT_ATTRIBUTES)};
  function value(row, field) {
    var raw = row.getAttribute('data-' + dataAttrs[field]);
    if (raw === null || raw === '') return null;
    if (field === 'first-seen') return raw;
    return Number(raw);
  }
  function bookId(row) { return row.getAttribute('data-book-id') || ''; }
  function refresh() {
    Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
      var field = button.getAttribute('data-sort');
      var arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = field === key ? (dir === 'asc' ? '\\u2191' : '\\u2193') : '';
    });
  }
  function apply(field, direction) {
    key = field;
    dir = direction;
    rows.sort(function (a, b) {
      var av = value(a, field);
      var bv = value(b, field);
      if (av === null && bv !== null) return 1;
      if (bv === null && av !== null) return -1;
      if (av !== null && bv !== null && av !== bv) {
        if (typeof av === 'string' || typeof bv === 'string') {
          return String(av).localeCompare(String(bv)) * (direction === 'asc' ? 1 : -1);
        }
        return (av < bv ? -1 : 1) * (direction === 'asc' ? 1 : -1);
      }
      return bookId(a).localeCompare(bookId(b));
    });
    rows.forEach(function (row, index) {
      var first = row.querySelector('td');
      if (first) first.textContent = String(index + 1);
      tbody.appendChild(row);
    });
    refresh();
  }
  Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
    button.addEventListener('click', function () {
      var field = button.getAttribute('data-sort');
      if (!field) return;
      apply(field, field === key ? (dir === 'asc' ? 'desc' : 'asc') : (field === 'first-seen' ? 'desc' : 'desc'));
    });
  });
  refresh();
})();
`;

const RECENTLY_DISCOVERED_AUTHORS_SORT_ATTRIBUTES = {
  'first-seen': 'first-seen',
  'num-ratings': 'num-ratings',
  'num-reviews': 'num-reviews',
  'num-shelves': 'num-shelves',
  'avg-rating': 'avg-rating',
} as const;

type RecentlyDiscoveredAuthorSortField = keyof typeof RECENTLY_DISCOVERED_AUTHORS_SORT_ATTRIBUTES;

export function renderRecentlyDiscoveredAuthorsTable(rows: RecentlyDiscoveredAuthorRow[]): string {
  if (rows.length === 0) return '<p>No authors matched this report.</p>';
  const sortableHead = (field: RecentlyDiscoveredAuthorSortField, label: string): string =>
    `<th class="num"><button type="button" class="sort-btn" data-sort="${field}">${escapeHtml(label)} <span class="sort-arrow" aria-hidden="true"></span></button></th>`;
  const header = [
    '<th class="num">#</th>',
    '<th>Author</th>',
    sortableHead('first-seen', 'First seen'),
    sortableHead('num-ratings', 'Ratings'),
    sortableHead('num-reviews', 'Reviews'),
    sortableHead('num-shelves', 'Shelves'),
    sortableHead('avg-rating', 'Avg rating'),
  ].join('');
  const body = rows
    .map((row, index) => {
      const name = escapeHtml(row.name || row.id);
      const href = `https://www.goodreads.com/author/show/${encodeURIComponent(row.id)}`;
      const avg = row.avgRating === null ? '—' : row.avgRating.toFixed(2);
      return `<tr data-author-id="${escapeHtml(row.id)}" data-first-seen="${escapeHtml(row.firstSeen)}" data-num-ratings="${row.numRatings}" data-num-reviews="${row.numReviews}" data-num-shelves="${row.numShelves}" data-avg-rating="${
        row.avgRating === null ? '' : row.avgRating.toFixed(2)
      }"><td class="num">${index + 1}</td><td><a href="${href}" target="_blank" rel="noopener noreferrer">${name}</a></td><td>${escapeHtml(row.firstSeen)}</td><td class="num">${formatCount(row.numRatings)}</td><td class="num">${formatCount(row.numReviews)}</td><td class="num">${formatCount(row.numShelves)}</td><td class="num">${avg}</td></tr>`;
    })
    .join('\n');
  return [
    '<table id="recently-discovered-authors-table" data-default-sort="first-seen" data-default-direction="desc">',
    `<thead><tr>${header}</tr></thead>`,
    '<tbody>',
    body,
    '</tbody>',
    '</table>',
  ].join('\n');
}

export function renderRecentlyDiscoveredAuthorsPage(
  rows: RecentlyDiscoveredAuthorRow[],
  limit: number = RECENTLY_DISCOVERED_AUTHORS_LIMIT,
  minRatings: number = RECENTLY_DISCOVERED_AUTHORS_MIN_RATINGS,
  maxRatings: number | null = null,
): string {
  const ratingRange =
    maxRatings === null
      ? `at least ${formatCount(minRatings)} ratings`
      : `${formatCount(minRatings)}–${formatCount(maxRatings)} ratings`;
  return [
    `<p>Top ${formatCount(Math.min(limit, rows.length))} authors with ${ratingRange} by <code>authors.first_seen</code> (most recently discovered first). Click a column heading to sort.</p>`,
    '<p class="note">Caveat: <code>first_seen</code> did not exist from the start. Older authors were backfilled with <code>last_seen - 1 day</code>, so arrivals before live stamping began are synthetic proxies, not real discovery times.</p>',
    renderRecentlyDiscoveredAuthorsTable(rows),
  ].join('\n');
}

export const RECENTLY_DISCOVERED_AUTHORS_SORT_SCRIPT = `
(function () {
  var table = document.querySelector('#recently-discovered-authors-table');
  if (!table) return;
  var tbody = table.querySelector('tbody');
  if (!tbody) return;
  var rows = Array.prototype.slice.call(tbody.rows);
  var key = table.getAttribute('data-default-sort') || 'first-seen';
  var dir = table.getAttribute('data-default-direction') === 'asc' ? 'asc' : 'desc';
  var dataAttrs = ${JSON.stringify(RECENTLY_DISCOVERED_AUTHORS_SORT_ATTRIBUTES)};
  function value(row, field) {
    var raw = row.getAttribute('data-' + dataAttrs[field]);
    if (raw === null || raw === '') return null;
    if (field === 'first-seen') return raw;
    return Number(raw);
  }
  function authorId(row) { return row.getAttribute('data-author-id') || ''; }
  function refresh() {
    Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
      var field = button.getAttribute('data-sort');
      var arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = field === key ? (dir === 'asc' ? '\\u2191' : '\\u2193') : '';
    });
  }
  function apply(field, direction) {
    key = field;
    dir = direction;
    rows.sort(function (a, b) {
      var av = value(a, field);
      var bv = value(b, field);
      if (av === null && bv !== null) return 1;
      if (bv === null && av !== null) return -1;
      if (av !== null && bv !== null && av !== bv) {
        if (typeof av === 'string' || typeof bv === 'string') {
          return String(av).localeCompare(String(bv)) * (direction === 'asc' ? 1 : -1);
        }
        return (av < bv ? -1 : 1) * (direction === 'asc' ? 1 : -1);
      }
      return authorId(a).localeCompare(authorId(b));
    });
    rows.forEach(function (row, index) {
      var first = row.querySelector('td');
      if (first) first.textContent = String(index + 1);
      tbody.appendChild(row);
    });
    refresh();
  }
  Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
    button.addEventListener('click', function () {
      var field = button.getAttribute('data-sort');
      if (!field) return;
      apply(field, field === key ? (dir === 'asc' ? 'desc' : 'asc') : (field === 'first-seen' ? 'desc' : 'desc'));
    });
  });
  refresh();
})();
`;

export const LONGEST_WORK_SORT_SCRIPT = `
(function () {
  var table = document.querySelector('#longest-works-table');
  if (!table) return;
  var tbody = table.querySelector('tbody');
  if (!tbody) return;
  var rows = Array.prototype.slice.call(tbody.rows);
  var key = table.getAttribute('data-default-sort') || 'pages';
  var dir = 'desc';
  var dataAttrs = ${JSON.stringify(LONGEST_WORK_SORT_ATTRIBUTES)};
  function value(row, field) {
    var raw = row.getAttribute('data-' + dataAttrs[field]);
    return raw === null || raw === '' ? null : Number(raw);
  }
  function bookId(row) { return row.getAttribute('data-book-id') || ''; }
  function refresh() {
    Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
      var field = button.getAttribute('data-sort');
      var arrow = button.querySelector('.sort-arrow');
      if (arrow) arrow.textContent = field === key ? (dir === 'asc' ? '\\u2191' : '\\u2193') : '';
    });
  }
  function apply(field, direction) {
    key = field;
    dir = direction;
    rows.sort(function (a, b) {
      var av = value(a, field);
      var bv = value(b, field);
      if (av === null && bv !== null) return 1;
      if (bv === null && av !== null) return -1;
      if (av !== null && bv !== null && av !== bv) {
        return (av < bv ? -1 : 1) * (direction === 'asc' ? 1 : -1);
      }
      return bookId(a).localeCompare(bookId(b));
    });
    rows.forEach(function (row) { tbody.appendChild(row); });
    refresh();
  }
  Array.prototype.forEach.call(table.querySelectorAll('[data-sort]'), function (button) {
    button.addEventListener('click', function () {
      var field = button.getAttribute('data-sort');
      apply(field, field === key && dir === 'desc' ? 'asc' : 'desc');
    });
  });
  refresh();
})();
`.trim();

export function renderPublisherTable(publishers: RankedPublisher[], sortBy: 'books' | 'totalRatings', tagNames?: ReadonlySet<string>): string {
  if (publishers.length === 0) return '<p>No publishers matched this report.</p>';

  const booksHead = '<th class="num">Books</th>';
  const ratingsHead = '<th class="num">Total ratings</th>';
  const head = sortBy === 'books' ? `${booksHead}${ratingsHead}` : `${ratingsHead}${booksHead}`;
  const rows = publishers.map((publisher, index) => {
    const books = `<td class="num">${formatCount(publisher.books)}</td>`;
    const ratings = `<td class="num">${formatCount(publisher.totalRatings)}</td>`;
    const cells = sortBy === 'books' ? `${books}${ratings}` : `${ratings}${books}`;
    return `<tr><td class="num">${index + 1}</td><td>${renderTagLabel(publisher.publisher, tagNames)}</td>${cells}</tr>`;
  });
  return [
    '<table>',
    `<thead><tr><th class="num">#</th><th>Publisher</th>${head}</tr></thead>`,
    '<tbody>',
    rows.join('\n'),
    '</tbody>',
    '</table>',
  ].join('\n');
}

function coverageRows(
  table: string,
  total: number,
  fields: Record<string, number>,
  distinct: Record<string, number> = {},
): FieldCoverageRow[] {
  return Object.entries(fields).map(([field, populated]) => ({
    table,
    field,
    populated: Number(populated) || 0,
    total,
    distinct: distinct[field] != null ? Number(distinct[field]) : undefined,
  }));
}

// HTML form of fieldCoverage.ts: one table per report-backed schema table,
// with cheap aggregate queries only (no 20M-row JSON scan).
export function loadFieldCoverageRows(): FieldCoverageRow[] {
  const db = getDb();
  const rows: FieldCoverageRow[] = [];
  const hasTable = (table: string): boolean =>
    !!db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`).get(table);

  const books = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN author_id IS NOT NULL THEN 1 ELSE 0 END) AS 'author_id',
      SUM(CASE WHEN ratings IS NOT NULL THEN 1 ELSE 0 END) AS 'ratings',
      SUM(CASE WHEN avg_rating IS NOT NULL THEN 1 ELSE 0 END) AS 'avg_rating',
      SUM(CASE WHEN published IS NOT NULL AND published NOT IN ('Unknown', 'null', '') THEN 1 ELSE 0 END) AS 'published',
      SUM(CASE WHEN pages IS NOT NULL THEN 1 ELSE 0 END) AS 'pages',
      SUM(CASE WHEN series_pos IS NOT NULL THEN 1 ELSE 0 END) AS 'series_pos',
      SUM(CASE WHEN genres IS NOT NULL AND genres != '' AND genres != '[]' THEN 1 ELSE 0 END) AS 'genres',
      SUM(CASE WHEN tags IS NOT NULL AND tags != '' AND tags != '{}' THEN 1 ELSE 0 END) AS 'tags',
      SUM(CASE WHEN work_id IS NOT NULL AND work_id != '' THEN 1 ELSE 0 END) AS 'work_id',
      SUM(CASE WHEN is_bad IS NOT NULL THEN 1 ELSE 0 END) AS 'is_bad',
      SUM(CASE WHEN requires_auth IS NOT NULL THEN 1 ELSE 0 END) AS 'requires_auth',
      SUM(CASE WHEN fail_count IS NOT NULL THEN 1 ELSE 0 END) AS 'fail_count',
      SUM(CASE WHEN is_work_rep IS NOT NULL THEN 1 ELSE 0 END) AS 'is_work_rep',
      SUM(CASE WHEN first_seen IS NOT NULL THEN 1 ELSE 0 END) AS 'first_seen',
      SUM(CASE WHEN last_updated IS NOT NULL THEN 1 ELSE 0 END) AS 'last_updated'
    FROM books
  `).get() as Record<string, number>;
  const booksDistinct = db.prepare(`
    SELECT
      COUNT(DISTINCT author_id) AS 'author_id',
      COUNT(DISTINCT avg_rating) AS 'avg_rating',
      COUNT(DISTINCT pages) AS 'pages',
      COUNT(DISTINCT series_pos) AS 'series_pos',
      COUNT(DISTINCT work_id) AS 'work_id',
      COUNT(DISTINCT is_bad) AS 'is_bad',
      COUNT(DISTINCT requires_auth) AS 'requires_auth',
      COUNT(DISTINCT fail_count) AS 'fail_count',
      COUNT(DISTINCT is_work_rep) AS 'is_work_rep'
    FROM books
  `).get() as Record<string, number>;
  rows.push(...coverageRows('books', Number(books.total), books, booksDistinct));

  const authors = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN average_rating IS NOT NULL THEN 1 ELSE 0 END) AS 'average_rating',
      SUM(CASE WHEN num_ratings IS NOT NULL AND num_ratings > 0 THEN 1 ELSE 0 END) AS 'num_ratings',
      SUM(CASE WHEN num_reviews IS NOT NULL AND num_reviews > 0 THEN 1 ELSE 0 END) AS 'num_reviews',
      SUM(CASE WHEN num_shelves IS NOT NULL AND num_shelves > 0 THEN 1 ELSE 0 END) AS 'num_shelves',
      SUM(CASE WHEN slug IS NOT NULL AND slug != '' THEN 1 ELSE 0 END) AS 'slug',
      SUM(CASE WHEN catalog_pages IS NOT NULL AND catalog_pages > 0 THEN 1 ELSE 0 END) AS 'catalog_pages',
      SUM(CASE WHEN source IS NOT NULL AND source != '' THEN 1 ELSE 0 END) AS 'source',
      SUM(CASE WHEN ratings_rate IS NOT NULL THEN 1 ELSE 0 END) AS 'ratings_rate',
      SUM(CASE WHEN first_seen IS NOT NULL THEN 1 ELSE 0 END) AS 'first_seen',
      SUM(CASE WHEN last_seen IS NOT NULL THEN 1 ELSE 0 END) AS 'last_seen'
    FROM authors
  `).get() as Record<string, number>;
  const authorDistinct = db.prepare(`
    SELECT COUNT(DISTINCT slug) AS 'slug', COUNT(DISTINCT source) AS 'source' FROM authors
  `).get() as Record<string, number>;
  rows.push(...coverageRows('authors', Number(authors.total), authors, authorDistinct));

  const authorSlugs = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN author_id IS NOT NULL THEN 1 ELSE 0 END) AS 'author_id',
      SUM(CASE WHEN slug IS NOT NULL AND slug != '' THEN 1 ELSE 0 END) AS 'slug',
      SUM(CASE WHEN name IS NOT NULL AND name != '' THEN 1 ELSE 0 END) AS 'name',
      SUM(CASE WHEN first_seen IS NOT NULL THEN 1 ELSE 0 END) AS 'first_seen',
      SUM(CASE WHEN last_seen IS NOT NULL THEN 1 ELSE 0 END) AS 'last_seen'
    FROM author_slugs
  `).get() as Record<string, number>;
  const authorSlugsDistinct = db.prepare(`
    SELECT COUNT(DISTINCT author_id) AS 'author_id', COUNT(DISTINCT slug) AS 'slug' FROM author_slugs
  `).get() as Record<string, number>;
  rows.push(...coverageRows('author_slugs', Number(authorSlugs.total), authorSlugs, authorSlugsDistinct));

  const authorFailures = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN author_id IS NOT NULL THEN 1 ELSE 0 END) AS 'author_id',
      SUM(CASE WHEN fail_count IS NOT NULL THEN 1 ELSE 0 END) AS 'fail_count',
      SUM(CASE WHEN last_error IS NOT NULL AND last_error != '' THEN 1 ELSE 0 END) AS 'last_error',
      SUM(CASE WHEN first_seen IS NOT NULL THEN 1 ELSE 0 END) AS 'first_seen',
      SUM(CASE WHEN last_seen IS NOT NULL THEN 1 ELSE 0 END) AS 'last_seen'
    FROM author_scrape_failures
  `).get() as Record<string, number>;
  const authorFailuresDistinct = db.prepare(`
    SELECT COUNT(DISTINCT author_id) AS 'author_id' FROM author_scrape_failures
  `).get() as Record<string, number>;
  rows.push(...coverageRows('author_scrape_failures', Number(authorFailures.total), authorFailures, authorFailuresDistinct));

  const tagBooks = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN tag_name IS NOT NULL THEN 1 ELSE 0 END) AS 'tag_name',
      SUM(CASE WHEN book_id IS NOT NULL THEN 1 ELSE 0 END) AS 'book_id',
      SUM(CASE WHEN position IS NOT NULL THEN 1 ELSE 0 END) AS 'position',
      SUM(CASE WHEN shelved IS NOT NULL THEN 1 ELSE 0 END) AS 'shelved',
      SUM(CASE WHEN harvested_at IS NOT NULL THEN 1 ELSE 0 END) AS 'harvested_at'
    FROM tag_books
  `).get() as Record<string, number>;
  const tagBooksDistinct = db.prepare(`
    SELECT
      COUNT(DISTINCT tag_name) AS 'tag_name',
      COUNT(DISTINCT book_id) AS 'book_id',
      COUNT(DISTINCT harvested_at) AS 'harvested_at'
    FROM tag_books
  `).get() as Record<string, number>;
  rows.push(...coverageRows('tag_books', Number(tagBooks.total), tagBooks, tagBooksDistinct));

  const workTagBooks = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN work_id IS NOT NULL THEN 1 ELSE 0 END) AS 'work_id',
      SUM(CASE WHEN tag_name IS NOT NULL THEN 1 ELSE 0 END) AS 'tag_name',
      SUM(CASE WHEN position IS NOT NULL THEN 1 ELSE 0 END) AS 'position',
      SUM(CASE WHEN shelved IS NOT NULL THEN 1 ELSE 0 END) AS 'shelved',
      SUM(CASE WHEN harvested_at IS NOT NULL THEN 1 ELSE 0 END) AS 'harvested_at'
    FROM work_tag_books
  `).get() as Record<string, number>;
  const workTagBooksDistinct = db.prepare(`
    SELECT
      COUNT(DISTINCT work_id) AS 'work_id',
      COUNT(DISTINCT tag_name) AS 'tag_name',
      COUNT(DISTINCT harvested_at) AS 'harvested_at'
    FROM work_tag_books
  `).get() as Record<string, number>;
  rows.push(...coverageRows('work_tag_books', Number(workTagBooks.total), workTagBooks, workTagBooksDistinct));

  const genres = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN member_count IS NOT NULL THEN 1 ELSE 0 END) AS 'member_count',
      SUM(CASE WHEN first_seen IS NOT NULL THEN 1 ELSE 0 END) AS 'first_seen',
      SUM(CASE WHEN last_updated IS NOT NULL THEN 1 ELSE 0 END) AS 'last_updated'
    FROM genres
  `).get() as Record<string, number>;
  rows.push(...coverageRows('genres', Number(genres.total), genres));

  const genreTagXref = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN genre_name IS NOT NULL THEN 1 ELSE 0 END) AS 'genre_name',
      SUM(CASE WHEN tag_name IS NOT NULL THEN 1 ELSE 0 END) AS 'tag_name',
      SUM(CASE WHEN kind IS NOT NULL AND kind != '' THEN 1 ELSE 0 END) AS 'kind'
    FROM genre_tag_xref
  `).get() as Record<string, number>;
  rows.push(...coverageRows('genre_tag_xref', Number(genreTagXref.total), genreTagXref));

  const tagStats = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN last_page_seen IS NOT NULL THEN 1 ELSE 0 END) AS 'last_page_seen',
      SUM(CASE WHEN estimate_page IS NOT NULL THEN 1 ELSE 0 END) AS 'estimate_page',
      SUM(CASE WHEN estimate_source IS NOT NULL AND estimate_source != '' THEN 1 ELSE 0 END) AS 'estimate_source',
      SUM(CASE WHEN updated IS NOT NULL THEN 1 ELSE 0 END) AS 'updated'
    FROM tag_stats
  `).get() as Record<string, number>;
  const tagStatsDistinct = db.prepare(`
    SELECT COUNT(DISTINCT estimate_source) AS 'estimate_source' FROM tag_stats
  `).get() as Record<string, number>;
  rows.push(...coverageRows('tag_stats', Number(tagStats.total), tagStats, tagStatsDistinct));

  const shelfDirectory = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN tag_name IS NOT NULL THEN 1 ELSE 0 END) AS 'tag_name',
      SUM(CASE WHEN book_count IS NOT NULL THEN 1 ELSE 0 END) AS 'book_count',
      SUM(CASE WHEN "rank" IS NOT NULL THEN 1 ELSE 0 END) AS 'rank',
      SUM(CASE WHEN scraped_at IS NOT NULL THEN 1 ELSE 0 END) AS 'scraped_at'
    FROM shelf_tag_directory
  `).get() as Record<string, number>;
  const shelfDirectoryDistinct = db.prepare(`
    SELECT COUNT(DISTINCT tag_name) AS 'tag_name' FROM shelf_tag_directory
  `).get() as Record<string, number>;
  rows.push(...coverageRows('shelf_tag_directory', Number(shelfDirectory.total), shelfDirectory, shelfDirectoryDistinct));

  const popularByDate = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN page_key IS NOT NULL AND page_key != '' THEN 1 ELSE 0 END) AS 'page_key',
      SUM(CASE WHEN book_id IS NOT NULL THEN 1 ELSE 0 END) AS 'book_id',
      SUM(CASE WHEN "rank" IS NOT NULL THEN 1 ELSE 0 END) AS 'rank',
      SUM(CASE WHEN title IS NOT NULL AND title != '' THEN 1 ELSE 0 END) AS 'title',
      SUM(CASE WHEN work_id IS NOT NULL AND work_id != '' THEN 1 ELSE 0 END) AS 'work_id',
      SUM(CASE WHEN stats_ratings IS NOT NULL THEN 1 ELSE 0 END) AS 'stats_ratings',
      SUM(CASE WHEN stats_reviews IS NOT NULL THEN 1 ELSE 0 END) AS 'stats_reviews',
      SUM(CASE WHEN stats_avg IS NOT NULL THEN 1 ELSE 0 END) AS 'stats_avg',
      SUM(CASE WHEN scraped_at IS NOT NULL THEN 1 ELSE 0 END) AS 'scraped_at'
    FROM popular_by_date_book
  `).get() as Record<string, number>;
  const popularByDateDistinct = db.prepare(`
    SELECT
      COUNT(DISTINCT page_key) AS 'page_key',
      COUNT(DISTINCT book_id) AS 'book_id'
    FROM popular_by_date_book
  `).get() as Record<string, number>;
  rows.push(...coverageRows('popular_by_date_book', Number(popularByDate.total), popularByDate, popularByDateDistinct));

  const tagTailScrapes = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN tag_name IS NOT NULL THEN 1 ELSE 0 END) AS 'tag_name',
      SUM(CASE WHEN last_scraped IS NOT NULL THEN 1 ELSE 0 END) AS 'last_scraped',
      SUM(CASE WHEN last_page_seen IS NOT NULL THEN 1 ELSE 0 END) AS 'last_page_seen',
      SUM(CASE WHEN books_added IS NOT NULL THEN 1 ELSE 0 END) AS 'books_added',
      SUM(CASE WHEN authors_added IS NOT NULL THEN 1 ELSE 0 END) AS 'authors_added'
    FROM tag_tail_scrapes
  `).get() as Record<string, number>;
  rows.push(...coverageRows('tag_tail_scrapes', Number(tagTailScrapes.total), tagTailScrapes));

  const tagTailMonitor = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN run_started_at IS NOT NULL THEN 1 ELSE 0 END) AS 'run_started_at',
      SUM(CASE WHEN run_completed IS NOT NULL THEN 1 ELSE 0 END) AS 'run_completed'
    FROM tag_tail_monitor_state
  `).get() as Record<string, number>;
  rows.push(...coverageRows('tag_tail_monitor_state', Number(tagTailMonitor.total), tagTailMonitor));

  const bookPage = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN publisher IS NOT NULL THEN 1 ELSE 0 END) AS 'publisher',
      SUM(CASE WHEN isbn13 IS NOT NULL THEN 1 ELSE 0 END) AS 'isbn13',
      SUM(CASE WHEN isbn10 IS NOT NULL THEN 1 ELSE 0 END) AS 'isbn10',
      SUM(CASE WHEN asin IS NOT NULL THEN 1 ELSE 0 END) AS 'asin',
      SUM(CASE WHEN format IS NOT NULL THEN 1 ELSE 0 END) AS 'format',
      SUM(CASE WHEN language IS NOT NULL THEN 1 ELSE 0 END) AS 'language',
      SUM(CASE WHEN description IS NOT NULL THEN 1 ELSE 0 END) AS 'description',
      SUM(CASE WHEN series IS NOT NULL THEN 1 ELSE 0 END) AS 'series',
      SUM(CASE WHEN reviews_count IS NOT NULL THEN 1 ELSE 0 END) AS 'reviews_count',
      SUM(CASE WHEN ratings_dist IS NOT NULL THEN 1 ELSE 0 END) AS 'ratings_dist',
      SUM(CASE WHEN ratings_mean IS NOT NULL THEN 1 ELSE 0 END) AS 'ratings_mean',
      SUM(CASE WHEN ratings_median IS NOT NULL THEN 1 ELSE 0 END) AS 'ratings_median',
      SUM(CASE WHEN ratings_mode IS NOT NULL THEN 1 ELSE 0 END) AS 'ratings_mode',
      SUM(CASE WHEN ratings_variance IS NOT NULL THEN 1 ELSE 0 END) AS 'ratings_variance',
      SUM(CASE WHEN ratings_stddev IS NOT NULL THEN 1 ELSE 0 END) AS 'ratings_stddev',
      SUM(CASE WHEN ratings_skewness IS NOT NULL THEN 1 ELSE 0 END) AS 'ratings_skewness',
      SUM(CASE WHEN ratings_kurtosis IS NOT NULL THEN 1 ELSE 0 END) AS 'ratings_kurtosis',
      SUM(CASE WHEN ratings_total IS NOT NULL THEN 1 ELSE 0 END) AS 'ratings_total',
      SUM(CASE WHEN currently_reading IS NOT NULL THEN 1 ELSE 0 END) AS 'currently_reading',
      SUM(CASE WHEN to_read IS NOT NULL THEN 1 ELSE 0 END) AS 'to_read',
      SUM(CASE WHEN editions_count IS NOT NULL THEN 1 ELSE 0 END) AS 'editions_count',
      SUM(CASE WHEN scraped_at IS NOT NULL THEN 1 ELSE 0 END) AS 'scraped_at'
    FROM book_page
  `).get() as Record<string, number>;
  const bookPageDistinct = db.prepare(`
    SELECT
      COUNT(DISTINCT publisher) AS 'publisher',
      COUNT(DISTINCT format) AS 'format',
      COUNT(DISTINCT language) AS 'language'
    FROM book_page
  `).get() as Record<string, number>;
  rows.push(...coverageRows('book_page', Number(bookPage.total), bookPage, bookPageDistinct));

  const browserScrape = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status IS NOT NULL THEN 1 ELSE 0 END) AS 'status',
      SUM(CASE WHEN http IS NOT NULL THEN 1 ELSE 0 END) AS 'http',
      SUM(CASE WHEN bytes IS NOT NULL THEN 1 ELSE 0 END) AS 'bytes',
      SUM(CASE WHEN elapsed_ms IS NOT NULL THEN 1 ELSE 0 END) AS 'elapsed_ms',
      SUM(CASE WHEN error IS NOT NULL AND error != '' THEN 1 ELSE 0 END) AS 'error',
      SUM(CASE WHEN scraped_at IS NOT NULL THEN 1 ELSE 0 END) AS 'scraped_at'
    FROM browser_scrape
  `).get() as Record<string, number>;
  rows.push(...coverageRows('browser_scrape', Number(browserScrape.total), browserScrape));

  // list_walk is created lazily by the browser list walker.
  if (hasTable('list_walk')) {
    const listWalk = db.prepare(`
      SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN title IS NOT NULL AND title != '' THEN 1 ELSE 0 END) AS 'title',
        SUM(CASE WHEN status IS NOT NULL THEN 1 ELSE 0 END) AS 'status',
        SUM(CASE WHEN current_page IS NOT NULL THEN 1 ELSE 0 END) AS 'current_page',
        SUM(CASE WHEN total_pages IS NOT NULL THEN 1 ELSE 0 END) AS 'total_pages',
        SUM(CASE WHEN total_books IS NOT NULL THEN 1 ELSE 0 END) AS 'total_books',
        SUM(CASE WHEN walkable_books IS NOT NULL THEN 1 ELSE 0 END) AS 'walkable_books',
        SUM(CASE WHEN resume_pos IS NOT NULL THEN 1 ELSE 0 END) AS 'resume_pos',
        SUM(CASE WHEN scraped_at IS NOT NULL THEN 1 ELSE 0 END) AS 'scraped_at'
      FROM list_walk
    `).get() as Record<string, number>;
    rows.push(...coverageRows('list_walk', Number(listWalk.total), listWalk));
  }

  const listScrapes = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN list_id IS NOT NULL AND list_id != '' THEN 1 ELSE 0 END) AS 'list_id',
      SUM(CASE WHEN list_name IS NOT NULL AND list_name != '' THEN 1 ELSE 0 END) AS 'list_name',
      SUM(CASE WHEN first_scraped IS NOT NULL THEN 1 ELSE 0 END) AS 'first_scraped',
      SUM(CASE WHEN last_scraped IS NOT NULL THEN 1 ELSE 0 END) AS 'last_scraped',
      SUM(CASE WHEN num_scraped IS NOT NULL THEN 1 ELSE 0 END) AS 'num_scraped',
      SUM(CASE WHEN num_books_scraped IS NOT NULL THEN 1 ELSE 0 END) AS 'num_books_scraped'
    FROM list_scrapes
  `).get() as Record<string, number>;
  rows.push(...coverageRows('list_scrapes', Number(listScrapes.total), listScrapes));

  const listTags = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN first_seen IS NOT NULL THEN 1 ELSE 0 END) AS 'first_seen',
      SUM(CASE WHEN last_seen IS NOT NULL THEN 1 ELSE 0 END) AS 'last_seen',
      SUM(CASE WHEN from_sidebar = 1 THEN 1 ELSE 0 END) AS 'from_sidebar',
      SUM(CASE WHEN from_directory = 1 THEN 1 ELSE 0 END) AS 'from_directory'
    FROM list_tags
  `).get() as Record<string, number>;
  const listTagsDistinct = db.prepare(`
    SELECT COUNT(DISTINCT tag_name) AS 'tag_name', COUNT(DISTINCT list_id) AS 'list_id' FROM list_tags
  `).get() as Record<string, number>;
  rows.push(...coverageRows('list_tags', Number(listTags.total), listTags, listTagsDistinct));

  const lists = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN title IS NOT NULL AND title != '' THEN 1 ELSE 0 END) AS 'title',
      SUM(CASE WHEN last_count IS NOT NULL THEN 1 ELSE 0 END) AS 'last_count',
      SUM(CASE WHEN seen_book_ids IS NOT NULL THEN 1 ELSE 0 END) AS 'seen_book_ids',
      SUM(CASE WHEN ingested IS NOT NULL THEN 1 ELSE 0 END) AS 'ingested',
      SUM(CASE WHEN discovery_page IS NOT NULL THEN 1 ELSE 0 END) AS 'discovery_page',
      SUM(CASE WHEN url IS NOT NULL AND url != '' THEN 1 ELSE 0 END) AS 'url'
    FROM lists
  `).get() as Record<string, number>;
  rows.push(...coverageRows('lists', Number(lists.total), lists));

  const listTagWalkHistory = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN first_walked IS NOT NULL THEN 1 ELSE 0 END) AS 'first_walked',
      SUM(CASE WHEN last_walked IS NOT NULL THEN 1 ELSE 0 END) AS 'last_walked',
      SUM(CASE WHEN num_walks IS NOT NULL THEN 1 ELSE 0 END) AS 'num_walks',
      SUM(CASE WHEN num_lists IS NOT NULL THEN 1 ELSE 0 END) AS 'num_lists'
    FROM list_tag_walk_history
  `).get() as Record<string, number>;
  rows.push(...coverageRows('list_tag_walk_history', Number(listTagWalkHistory.total), listTagWalkHistory));

  const listMeta = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN num_books IS NOT NULL THEN 1 ELSE 0 END) AS 'num_books',
      SUM(CASE WHEN num_voters IS NOT NULL THEN 1 ELSE 0 END) AS 'num_voters',
      SUM(CASE WHEN created_at IS NOT NULL THEN 1 ELSE 0 END) AS 'created_at',
      SUM(CASE WHEN created_at_raw IS NOT NULL THEN 1 ELSE 0 END) AS 'created_at_raw',
      SUM(CASE WHEN creator_id IS NOT NULL THEN 1 ELSE 0 END) AS 'creator_id',
      SUM(CASE WHEN creator_name IS NOT NULL THEN 1 ELSE 0 END) AS 'creator_name',
      SUM(CASE WHEN num_likes IS NOT NULL THEN 1 ELSE 0 END) AS 'num_likes',
      SUM(CASE WHEN meta_missing IS NOT NULL THEN 1 ELSE 0 END) AS 'meta_missing',
      SUM(CASE WHEN is_static IS NOT NULL THEN 1 ELSE 0 END) AS 'is_static',
      SUM(CASE WHEN first_seen IS NOT NULL THEN 1 ELSE 0 END) AS 'first_seen',
      SUM(CASE WHEN last_seen IS NOT NULL THEN 1 ELSE 0 END) AS 'last_seen'
    FROM list_meta
  `).get() as Record<string, number>;
  rows.push(...coverageRows('list_meta', Number(listMeta.total), listMeta));

  const listSitemapLists = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN first_sitemap_date IS NOT NULL THEN 1 ELSE 0 END) AS 'first_sitemap_date',
      SUM(CASE WHEN last_sitemap_date IS NOT NULL THEN 1 ELSE 0 END) AS 'last_sitemap_date',
      SUM(CASE WHEN last_sitemap_lastmod IS NOT NULL THEN 1 ELSE 0 END) AS 'last_sitemap_lastmod'
    FROM list_sitemap_lists
  `).get() as Record<string, number>;
  rows.push(...coverageRows('list_sitemap_lists', Number(listSitemapLists.total), listSitemapLists));

  return rows;
}

export function renderFieldCoveragePage(rows: FieldCoverageRow[]): string {
  if (rows.length === 0) return '<p>No field coverage data.</p>';

  const tables: string[] = [];
  const byTable = new Map<string, FieldCoverageRow[]>();
  for (const row of rows) {
    let tableRows = byTable.get(row.table);
    if (!tableRows) {
      tableRows = [];
      byTable.set(row.table, tableRows);
      tables.push(row.table);
    }
    tableRows.push(row);
  }

  const parts = [
    '<p>Column population across the local database. Coverage is the share of rows with a non-NULL (and, for a few fields, non-empty/non-default) value.</p>',
  ];
  for (const table of tables) {
    const body = byTable.get(table)!.map((row) => {
      const pct = row.total > 0 ? ((row.populated / row.total) * 100).toFixed(1) : '0.0';
      const missing = row.total - row.populated;
      const distinct = row.distinct === undefined ? '—' : formatCount(row.distinct);
      return `<tr><td>${escapeHtml(row.field)}</td><td class="num">${formatCount(row.populated)}</td><td class="num">${formatCount(row.total)}</td><td class="num">${pct}%</td><td class="num">${formatCount(missing)}</td><td class="num">${distinct}</td></tr>`;
    });
    parts.push(`<h2>${escapeHtml(table)}</h2>`);
    parts.push('<table>');
    parts.push(
      '<thead><tr><th>Field</th><th class="num">Populated</th><th class="num">Total</th><th class="num">Coverage</th><th class="num">Missing</th><th class="num">Distinct</th></tr></thead>',
    );
    parts.push('<tbody>');
    parts.push(body.join('\n'));
    parts.push('</tbody>');
    parts.push('</table>');
  }
  return parts.join('\n');
}

type CoverageSubsetKey = 'all' | 'work' | 'works' | 'field' | 'worksWithField';
type CoverageTotalKey = 'totalAll' | 'totalWork' | 'totalWorks' | 'totalField' | 'totalWorksWithField';

const RATINGS_HISTOGRAM_SUBSETS: {
  key: CoverageSubsetKey;
  totalKey: CoverageTotalKey;
  label: string;
  description: string;
}[] = [
  { key: 'all', totalKey: 'totalAll', label: 'ALL', description: 'every cached book' },
  { key: 'work', totalKey: 'totalWork', label: 'WORK-ID', description: 'cached books with a non-empty work id' },
  { key: 'works', totalKey: 'totalWorks', label: 'WORKS', description: 'distinct works (one representative edition each)' },
  { key: 'field', totalKey: 'totalField', label: 'FIELD', description: 'cached books with a book_page field-coverage row' },
  {
    key: 'worksWithField',
    totalKey: 'totalWorksWithField',
    label: 'WORK+FIELD',
    description: 'a distinct work whose representative edition also has a book_page field-coverage row',
  },
];

function inclusivePrefix(counts: number[]): number[] {
  let acc = 0;
  return counts.map((count) => (acc += count));
}

export function renderOverallRatingsHistogram(
  counts: CoverageCounts,
  buckets: RatingBucket[] = buildRatingBuckets(),
): string {
  const rollups = new Map<CoverageSubsetKey, number[]>();
  for (const subset of RATINGS_HISTOGRAM_SUBSETS) {
    rollups.set(subset.key, inclusivePrefix(counts[subset.key]));
  }

  const groupStart = (index: number): string => (index > 0 ? ' group-start' : '');
  const groupHead = RATINGS_HISTOGRAM_SUBSETS.map(
    (subset, index) =>
      `<th colspan="2" class="num${groupStart(index)}" title="${escapeHtml(subset.description)}">${escapeHtml(subset.label)}</th>`,
  ).join('');
  const subHead = RATINGS_HISTOGRAM_SUBSETS.map(
    (_subset, index) =>
      `<th class="num${groupStart(index)}">#</th><th class="num" title="This bracket and every higher one">↑</th>`,
  ).join('');

  const body = buckets.map((bucket, index) => {
    const cells = RATINGS_HISTOGRAM_SUBSETS.map((subset, subsetIndex) => {
      const count = counts[subset.key][index] ?? 0;
      const rollup = rollups.get(subset.key)![index] ?? 0;
      return `<td class="num${groupStart(subsetIndex)}${count === 0 ? ' zero' : ''}">${formatCount(count)}</td><td class="num${rollup === 0 ? ' zero' : ''}">${formatCount(rollup)}</td>`;
    }).join('');
    return `<tr><td>${escapeHtml(bucket.label)}</td>${cells}</tr>`;
  });

  const totalCells = RATINGS_HISTOGRAM_SUBSETS.map((subset, index) => {
    const total = counts[subset.totalKey];
    return `<td class="num${groupStart(index)}">${formatCount(total)}</td><td class="num">${formatCount(total)}</td>`;
  }).join('');

  return [
    '<p class="legend">ALL = cached books · WORK-ID = has a work id · WORKS = distinct works (de-duplicated) · FIELD = has a book_page field-coverage row · WORK+FIELD = a distinct work whose representative edition also has a field-coverage row · ↑ = rollup (this bracket and above)</p>',
    '<table id="ratings-histogram">',
    `<thead><tr><th rowspan="2">Rating bracket</th>${groupHead}</tr><tr>${subHead}</tr></thead>`,
    '<tbody>',
    body.join('\n'),
    `<tr class="total"><td>Total</td>${totalCells}</tr>`,
    '</tbody>',
    '</table>',
  ].join('\n');
}

export interface PublicationYearCounts {
  bookId: number;
  hasWorkId: number;
  works: number;
  worksEn: number;
}

export type BookPublicationYearTally = Omit<PublicationYearCounts, 'worksEn'>;

export interface PublicationYearSummary {
  years: (PublicationYearCounts & { year: number })[];
  unknown: PublicationYearCounts;
  other: (PublicationYearCounts & { label: string })[];
  total: PublicationYearCounts;
}

export function emptyPublicationYearCounts(): PublicationYearCounts {
  return { bookId: 0, hasWorkId: 0, works: 0, worksEn: 0 };
}

function addPublicationYearCounts(target: PublicationYearCounts, source: PublicationYearCounts): void {
  target.bookId += source.bookId;
  target.hasWorkId += source.hasWorkId;
  target.works += source.works;
  target.worksEn += source.worksEn;
}

function publicationYearTarget(
  published: string,
  years: Map<number, PublicationYearCounts>,
  unknown: PublicationYearCounts,
  other: Map<string, PublicationYearCounts>,
): PublicationYearCounts {
  if (!published || published === 'Unknown') return unknown;
  const year = getYear(published);
  if (year !== null) {
    let target = years.get(year);
    if (!target) {
      target = emptyPublicationYearCounts();
      years.set(year, target);
    }
    return target;
  }
  let target = other.get(published);
  if (!target) {
    target = emptyPublicationYearCounts();
    other.set(published, target);
  }
  return target;
}

// HTML form of `summary-year`: every cached book and work grouped by the year
// parsed from `published`, plus the command's Unknown/unparseable buckets. The
// first three scope tallies come from the book scan; Works (English) comes from
// the deduplicated English-work scan, so no extra full-table pass is needed.
export function buildPublicationYearSummary(
  bookTallies: Iterable<readonly [string, BookPublicationYearTally]>,
  englishCounts: ReadonlyMap<string, number> = new Map(),
): PublicationYearSummary {
  const years = new Map<number, PublicationYearCounts>();
  const unknown = emptyPublicationYearCounts();
  const other = new Map<string, PublicationYearCounts>();
  const total = emptyPublicationYearCounts();

  for (const [published, tally] of bookTallies) {
    const counts: PublicationYearCounts = { ...tally, worksEn: 0 };
    addPublicationYearCounts(publicationYearTarget(published, years, unknown, other), counts);
    addPublicationYearCounts(total, counts);
  }
  for (const [published, count] of englishCounts) {
    if (count <= 0) continue;
    const target = publicationYearTarget(published, years, unknown, other);
    target.worksEn += count;
    total.worksEn += count;
  }

  return {
    years: [...years.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([year, counts]) => ({ year, ...counts })),
    unknown,
    other: [...other.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .map(([label, counts]) => ({ label, ...counts })),
    total,
  };
}

export function loadPublicationYearSummary(
  bookTallies: ReadonlyMap<string, BookPublicationYearTally>,
  englishCounts: ReadonlyMap<string, number>,
): PublicationYearSummary {
  return buildPublicationYearSummary(bookTallies, englishCounts);
}

export function renderPublicationYearsPage(summary: PublicationYearSummary): string {
  const scopeCells = (counts: PublicationYearCounts): string =>
    `<td class="num">${formatCount(counts.bookId)}</td>` +
    `<td class="num group-start">${formatCount(counts.hasWorkId)}</td>` +
    `<td class="num">${formatCount(counts.works)}</td>` +
    `<td class="num group-start">${formatCount(counts.worksEn)}</td>`;
  const rows = summary.years.map(
    (row) => `<tr><td class="num">${row.year}</td>${scopeCells(row)}</tr>`,
  );
  if (summary.unknown.bookId > 0 || summary.unknown.worksEn > 0) {
    rows.push(`<tr class="muted"><td>Unknown</td>${scopeCells(summary.unknown)}</tr>`);
  }
  for (const row of summary.other) {
    rows.push(`<tr class="muted"><td>${escapeHtml(row.label)}</td>${scopeCells(row)}</tr>`);
  }

  return [
    '<p>Every cached book and work grouped by the year parsed from its <code>published</code> string — the HTML form of <code>summary-year</code>. Columns follow the same scopes as the other reports: <code>book_id</code>, <code>work_id</code> (has a work id), <code>works</code>, and Works (English). Unparseable values are listed individually after the years.</p>',
    '<table id="publication-years">',
    '<thead><tr><th class="num">Year</th><th class="num">book_id</th><th class="num group-start">has a work id</th><th class="num">works</th><th class="num group-start">works (English)</th></tr></thead>',
    '<tbody>',
    rows.join('\n'),
    `<tr class="total"><td>Total in cache</td>${scopeCells(summary.total)}</tr>`,
    '</tbody>',
    '</table>',
  ].join('\n');
}

export const BOOKS_ADDED_DAYS = 1000;

// HTML form of `books-added-histogram --days 1000`: one row per UTC day of
// `books.first_seen`, plus the command's footer totals. Avg/max ratings are for
// the books added that day (not cumulative), matching the CLI.
export function renderBooksAddedPage(summary: BooksAddedSummary): string {
  const pctOf = (n: number): string =>
    summary.totalBooks > 0 ? `${((n / summary.totalBooks) * 100).toFixed(1)}%` : '0.0%';

  const firstNonZero = summary.buckets.findIndex((bucket) => bucket.total > 0 || bucket.added > 0);
  const buckets = firstNonZero === -1 ? [] : summary.buckets.slice(firstNonZero);

  const rows = buckets.map((bucket) => {
    const avg = bucket.added > 0 ? formatCount(bucket.avgRatings) : '—';
    const max = bucket.added > 0 && bucket.maxRatings > 0 ? formatCount(bucket.maxRatings) : '—';
    return [
      '<tr>',
      `<td>${escapeHtml(bucket.start)}</td>`,
      `<td class="num">${formatCount(bucket.added)}</td>`,
      `<td class="num">${formatCount(bucket.total)}</td>`,
      `<td class="num">${escapeHtml(pctOf(bucket.total))}</td>`,
      `<td class="num">${avg}</td>`,
      `<td class="num">${max}</td>`,
      '</tr>',
    ].join('');
  });

  return [
    `<p>Books first seen per UTC day over the last ${formatCount(summary.buckets.length)} days (oldest first), driven by <code>books.first_seen</code> — the HTML form of <code>books-added-histogram --days ${formatCount(summary.buckets.length)}</code>.</p>`,
    '<table id="books-added">',
    '<thead><tr><th>Period</th><th class="num">Added</th><th class="num">Total</th><th class="num">Of DB</th><th class="num">Avg rating</th><th class="num">Max rating</th></tr></thead>',
    '<tbody>',
    rows.join('\n'),
    '</tbody>',
    '</table>',
    '<ul class="notes">',
    `<li>Total books in DB: ${formatCount(summary.totalBooks)}</li>`,
    `<li>${formatCount(summary.addedInWindow)} added in the window · ${formatCount(summary.beforeWindow)} predate the window (cumulative baseline, not in-window counts).</li>`,
    `<li>First-seen unknown for ${formatCount(summary.missingFirstSeen)} books (${escapeHtml(pctOf(summary.missingFirstSeen))} of DB) — excluded from the totals above.</li>`,
    '<li>Avg rating / max rating are among the books added that day, not cumulative.</li>',
    '</ul>',
    '<p class="note">Caveat: <code>first_seen</code> did not exist from the start. Older books were backfilled with <code>last_updated - 1 day</code>, so buckets before live stamping began are synthetic proxies, not real arrival times.</p>',
  ].join('\n');
}

export function renderBookDetailsAddedPage(summary: BookPagesAddedSummary): string {
  const pctOf = (n: number): string =>
    summary.totalBookPages > 0 ? `${((n / summary.totalBookPages) * 100).toFixed(1)}%` : '0.0%';

  const firstNonZero = summary.buckets.findIndex((bucket) => bucket.total > 0 || bucket.added > 0);
  const buckets = firstNonZero === -1 ? [] : summary.buckets.slice(firstNonZero);

  const rows = buckets.map((bucket) => {
    const avg = bucket.added > 0 ? formatCount(bucket.avgRatings) : '—';
    const median = bucket.added > 0 && bucket.medianRatings != null ? formatCount(bucket.medianRatings) : '—';
    const max = bucket.added > 0 && bucket.maxRatings > 0 ? formatCount(bucket.maxRatings) : '—';
    return [
      '<tr>',
      `<td>${escapeHtml(bucket.start)}</td>`,
      `<td class="num">${formatCount(bucket.added)}</td>`,
      `<td class="num">${formatCount(bucket.total)}</td>`,
      `<td class="num">${escapeHtml(pctOf(bucket.total))}</td>`,
      `<td class="num">${avg}</td>`,
      `<td class="num">${median}</td>`,
      `<td class="num">${max}</td>`,
      '</tr>',
    ].join('');
  });

  return [
    `<p>Book detail pages first scraped per UTC day over the last ${formatCount(summary.buckets.length)} days (oldest first), driven by <code>book_page.first_seen</code>.</p>`,
    '<table id="book-details-added">',
    '<thead><tr><th>Period</th><th class="num">Added</th><th class="num">Total</th><th class="num">Of DB</th><th class="num">Avg rating</th><th class="num">Median rating</th><th class="num">Max rating</th></tr></thead>',
    '<tbody>',
    rows.join('\n'),
    '</tbody>',
    '</table>',
    '<ul class="notes">',
    `<li>Total book detail rows in DB: ${formatCount(summary.totalBookPages)}</li>`,
    `<li>${formatCount(summary.addedInWindow)} added in the window · ${formatCount(summary.beforeWindow)} predate the window (cumulative baseline, not in-window counts).</li>`,
    `<li>First-seen unknown for ${formatCount(summary.missingFirstSeen)} book detail rows (${escapeHtml(pctOf(summary.missingFirstSeen))} of DB) — excluded from the totals above.</li>`,
    '<li>Avg rating / median rating / max rating are among the books whose detail page was added that day (joined to <code>books.ratings</code>), not cumulative.</li>',
    '</ul>',
    '<p class="note">Caveat: <code>first_seen</code> is backfilled from <code>scraped_at</code> for rows that predate this column; after backfill it is preserved on re-scrape.</p>',
  ].join('\n');
}

// HTML form of `./authorHist.sh --by day`: every contiguous UTC day between the
// buffer-authors' earliest and latest first_seen, driven by authors.first_seen.
// Avg/max are `authors.num_ratings` among that day's additions (not cumulative).
export function renderAuthorsAddedPage(summary: AuthorArrivalSummary): string {
  const pctOf = (n: number): string =>
    summary.totalAuthors > 0 ? `${((n / summary.totalAuthors) * 100).toFixed(1)}%` : '0.0%';

  const rows = summary.buckets.map((bucket) => {
    const avg = bucket.added > 0 ? formatCount(bucket.avgRatings) : '—';
    const max = bucket.added > 0 && bucket.maxRatings > 0 ? formatCount(bucket.maxRatings) : '—';
    return [
      '<tr>',
      `<td>${escapeHtml(bucket.label)}</td>`,
      `<td class="num">${formatCount(bucket.added)}</td>`,
      `<td class="num">${formatCount(bucket.total)}</td>`,
      `<td class="num">${escapeHtml(pctOf(bucket.total))}</td>`,
      `<td class="num">${avg}</td>`,
      `<td class="num">${max}</td>`,
      '</tr>',
    ].join('');
  });

  const earliest = summary.earliestFirstSeen
    ? `<li>Earliest first_seen: ${escapeHtml(summary.earliestFirstSeen)}</li>`
    : '';

  return [
    `<p>Authors first seen per UTC day, spanning the earliest to latest <code>authors.first_seen</code> (oldest first) — the HTML form of <code>authorHist.sh --by day</code>.</p>`,
    '<table id="authors-added">',
    '<thead><tr><th>Period</th><th class="num">Added</th><th class="num">Total</th><th class="num">Of DB</th><th class="num">Avg rating</th><th class="num">Max rating</th></tr></thead>',
    '<tbody>',
    rows.join('\n'),
    '</tbody>',
    '</table>',
    '<ul class="notes">',
    `<li>Total authors in DB: ${formatCount(summary.totalAuthors)}</li>`,
    `<li>${formatCount(summary.addedInWindow)} added in the window · ${formatCount(summary.beforeWindow)} predate the window (cumulative baseline, not in-window counts).</li>`,
    `<li>First-seen unknown for ${formatCount(summary.missingFirstSeen)} authors (${escapeHtml(pctOf(summary.missingFirstSeen))} of DB) — excluded from the totals above.</li>`,
    '<li>Avg rating / max rating are among the authors added that day, not cumulative.</li>',
    earliest,
    '</ul>',
    '<p class="note">Caveat: <code>first_seen</code> did not exist from the start. Older authors were backfilled with <code>last_seen - 1 day</code>, so buckets before live stamping began are synthetic proxies, not real arrival times.</p>',
  ].join('\n');
}

export function renderAuthorIdBoundariesPage(result: {
  yearBoundaries: Array<any>;
  monthBoundaries: Array<any>;
  minYear: number;
  window: number;
  threshold: number;
  totalReadableWithProxy: number;
}): string {
  const renderRows = (rows: Array<any>) => rows.map((r) => {
    const possible = r.possibleIds == null ? '—' : formatCount(r.possibleIds);
    const inDb = r.readableInDb == null ? '—' : formatCount(r.readableInDb);
    const pct = (r.readableInDb == null || r.possibleIds == null || r.possibleIds <= 0)
      ? '—'
      : `${((r.readableInDb / r.possibleIds) * 100).toFixed(1)}%`;
    const author = r.authorName ? `<a href="${escapeHtml(r.authorLink)}">${escapeHtml(r.authorName)}</a>` : '—';
    const book = r.representativeTitle
      ? `<a href="${escapeHtml(r.representativeBookLink)}">${escapeHtml(r.representativeTitle)}</a>`
      : '—';
    return [
      '<tr>',
      `<td style="white-space:nowrap">${escapeHtml(r.period)}</td>`,
      `<td class="num">${formatCount(r.authorId)}</td>`,
      `<td class="num">${possible}</td>`,
      `<td class="num">${inDb}</td>`,
      `<td class="num">${pct}</td>`,
      `<td>${author}</td>`,
      `<td>${book}</td>`,
      '</tr>',
    ].join('');
  }).join('\n');

  const tableHead = '<thead><tr><th>Period</th><th class="num">Author ID boundary</th><th class="num">Possible IDs</th><th class="num">In DB</th><th class="num">In DB %</th><th>Author</th><th>Representative book</th></tr></thead>';

  return [
    `<p>Guessed Goodreads author-ID boundaries by year and month (proxy). Year boundaries use the 10th-percentile author_id among readable authors whose earliest publication date (>= ${formatCount(result.minYear)}) falls in that year; month boundaries are interpolated within each year range (month-level publication proxies are too sparse/biased to align reliably). Boundaries are forced monotonic increasing.</p>`,
    '<ul class="notes">',
    `<li>Readable authors with a proxy date: ${formatCount(result.totalReadableWithProxy)} (excluded: <code>author_scrape_failures</code> / unreadable IDs).</li>`,
    `<li><strong>Possible IDs</strong> = next boundary author_id minus this boundary author_id. <strong>In DB</strong> = readable (non-broken) author rows in that ID range. <strong>In DB %</strong> = In DB / Possible IDs.</li>`,
    `<li>Proxy is the author’s earliest cached book publication date (month blank if unknown). Not a true “author created on Goodreads” timestamp.</li>`,
    '</ul>',
    '<h2>Year boundaries</h2>',
    '<table id="author-id-boundaries-year">',
    tableHead,
    '<tbody>',
    renderRows(result.yearBoundaries),
    '</tbody>',
    '</table>',
    '<h2>Year-month boundaries</h2>',
    '<table id="author-id-boundaries-month">',
    tableHead,
    '<tbody>',
    renderRows(result.monthBoundaries),
    '</tbody>',
    '</table>',
  ].join('\n');
}

const PAGE_CSS = `
:root { --bg:#fff; --fg:#222; --muted:#666; --border:#e3e3e3; --accent:#0b6bcb; --sidebar:#f7f7f8; }
* { box-sizing: border-box; }
body { margin:0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif; color:var(--fg); background:var(--bg); }
.layout { display:flex; min-height:100vh; }
.sidebar { width:260px; flex:0 0 260px; background:var(--sidebar); border-right:1px solid var(--border); padding:16px; position:sticky; top:0; height:100vh; overflow:auto; }
.sidebar .brand { font-weight:700; margin-bottom:16px; }
.nav-stats { margin-bottom:16px; padding:10px 0; border-top:1px solid var(--border); border-bottom:1px solid var(--border); font-size:0.75rem; color:var(--muted); }
.nav-stat { display:flex; justify-content:space-between; gap:8px; line-height:1.5; }
.nav-stat-value { font-weight:600; font-variant-numeric:tabular-nums; color:var(--fg); }
.nav-divider { border:0; border-top:1px solid var(--border); margin:16px 0; }
.nav-section { margin-bottom:16px; }
.nav-heading { font-size:0.72rem; text-transform:uppercase; letter-spacing:0.06em; color:var(--muted); margin-bottom:6px; }
.nav-heading .soon { text-transform:none; letter-spacing:0; font-size:0.68rem; color:#aaa; }
.nav-section > summary { list-style:none; cursor:pointer; user-select:none; }
.nav-section > summary::-webkit-details-marker { display:none; }
.nav-section > summary::before { content:'▸ '; color:var(--muted); }
.nav-section[open] > summary::before { content:'▾ '; }
.nav-section > summary:hover { color:var(--fg); }
.sidebar ul { list-style:none; margin:0; padding:0; }
.sidebar li a { display:block; padding:4px 6px; border-radius:4px; color:var(--fg); text-decoration:none; font-size:0.88rem; }
.sidebar li a:hover { background:#e9e9ec; }
.sidebar li a.active { background:var(--accent); color:#fff; }
.nav-inline, .nav-group { display:flex; flex-wrap:wrap; align-items:center; gap:2px 4px; }
.nav-groups { display:flex; flex-direction:column; gap:4px; }
.nav-group-label { min-width:0; color:var(--muted); font-size:0.72rem; white-space:nowrap; }
.nav-inline a, .nav-group a { padding:2px 5px; border-radius:4px; color:var(--fg); text-decoration:none; font-size:0.78rem; font-variant-numeric:tabular-nums; }
.nav-inline a:hover, .nav-group a:hover { background:#e9e9ec; }
.nav-inline a.active, .nav-group a.active { background:var(--accent); color:#fff; }
main { flex:1; padding:24px 32px; max-width:1200px; }
h1 { margin-top:0; }
h2 { margin-top:28px; }
.generated { font-size:0.8rem; color:var(--muted); margin-top:-8px; margin-bottom:24px; }
.report-note { max-width:82ch; margin:0 0 24px; padding:12px 16px; border-left:3px solid var(--accent); background:#f7faff; line-height:1.6; }
.report-note h2 { margin:0 0 8px; font-size:1rem; padding-bottom:0; border-bottom:none; }
.report-note p { margin:0 0 10px; }
.report-note p:last-child { margin-bottom:0; }
.prose { max-width:82ch; line-height:1.6; }
.prose h2 { margin-top:32px; padding-bottom:6px; border-bottom:1px solid var(--border); }
.prose h3 { margin-top:24px; }
.prose p { margin:0 0 16px; }
.prose ul, .prose ol { margin:0 0 16px; padding-left:22px; }
.prose li { margin-bottom:6px; }
.prose code { background:#f2f3f5; padding:1px 4px; border-radius:3px; font-size:0.9em; }
.text-report { max-width:110ch; margin:0; padding:16px; background:#fafafa; border:1px solid var(--border); border-radius:6px; font-family:ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size:0.82rem; line-height:1.45; white-space:pre-wrap; overflow-wrap:anywhere; }
.scope-toggle { margin:0 0 16px; font-size:0.88rem; color:var(--muted); }
.scope-toggle strong { color:var(--fg); }
table { border-collapse:collapse; width:100%; font-size:0.88rem; }
th, td { border-bottom:1px solid var(--border); padding:6px 8px; text-align:left; }
th { position:sticky; top:0; background:#fff; }
td.num, th.num { text-align:right; font-variant-numeric:tabular-nums; }
th.group-start, td.group-start { border-left:2px solid #cbd0d8; }
td.date, th.date { white-space:nowrap; font-variant-numeric:tabular-nums; }
tbody tr:hover { background:#fafafa; }
a { color:var(--accent); }
button { font:inherit; padding:4px 10px; border:1px solid var(--border); background:#fff; border-radius:4px; cursor:pointer; }
button:hover { background:#e9e9ec; }
.sort-btn { padding:0; border:0; background:transparent; color:inherit; font:inherit; cursor:pointer; white-space:nowrap; }
.sort-btn:hover { background:transparent; text-decoration:underline; }
.sort-arrow { display:inline-block; min-width:0.8em; }
.rank-metric { font-weight:600; }
.zero { color:var(--muted); }
.sort-controls { margin:12px 0; }
@media (max-width:720px) {
  .layout { display:block; }
  .sidebar { width:auto; height:auto; position:static; }
  .nav-section { margin-bottom:10px; border-bottom:1px solid var(--border); padding-bottom:6px; }
  .nav-section > summary { padding:6px 0; }
  .nav-inline a, .nav-group a { padding:6px 8px; background:#f4f4f4; }
  .nav-inline a.active, .nav-group a.active { background:var(--accent); color:#fff; }
  main { padding:16px; }
}
`.trim();

export interface RenderPageOptions {
  title: string;
  // Optional full <title> override. The H1 still uses `title`; this lets the
  // home page pair the brand with its target phrases without a noisy H1.
  headTitle?: string;
  nav: NavSection[];
  activeId: string | null;
  rootPrefix: string;
  content: string;
  generatedAt: string;
  // Absolute preferred URL. Always supplied by runPublishSite(); optional for
  // direct renderPage() callers/tests.
  canonicalUrl?: string;
  // Snippet text. Always supplied by runPublishSite() (curated or derived from
  // the intro paragraph); optional for direct renderPage() callers/tests.
  description?: string;
  // Explanatory note rendered in the page shell between the generated stamp
  // and `content`. Optional for direct renderPage() callers/tests.
  reportNoteHtml?: string;
  // schema.org Dataset metadata block for the page. Optional for direct
  // renderPage() callers/tests.
  datasetJsonLd?: string;
  script?: string;
}

export function renderPage(options: RenderPageOptions): string {
  const { title, headTitle, nav, activeId, rootPrefix, content, generatedAt, canonicalUrl, description, reportNoteHtml, datasetJsonLd, script } = options;
  const scriptTag = script ? `\n<script>${script}</script>` : '';
  const canonicalTag = canonicalUrl
    ? `\n<link rel="canonical" href="${escapeHtml(canonicalUrl)}">`
    : '';
  const descriptionTag = description
    ? `\n<meta name="description" content="${escapeHtml(description)}">`
    : '';
  const reportNoteTag = reportNoteHtml ? `\n${reportNoteHtml}` : '';
  const datasetTag = datasetJsonLd ? `\n${datasetJsonLd}` : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">${canonicalTag}${descriptionTag}${datasetTag}
<title>${escapeHtml(headTitle ?? `${title} — Goodreads Zeitgeist`)}</title>
<style>${PAGE_CSS}</style>
</head>
<body>
<div class="layout">
${renderNav(nav, activeId, rootPrefix)}
<main>
<h1>${escapeHtml(title)}</h1>
<p class="generated">Last generated: ${escapeHtml(formatGeneratedAt(generatedAt))}</p>${reportNoteTag}
${content}
</main>
</div>
<script src="${escapeHtml(rootPrefix)}stats.js"></script>${scriptTag}
</body>
</html>
`;
}

let tempSeq = 0;

// Write to a sibling temp file, then rename over the target. rename(2) is
// atomic on the same filesystem, so a reader sees the old or the new file,
// never a partial one. The target's directory is created if needed.
export function writeFileAtomic(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${tempSeq++}`;
  fs.writeFileSync(tempPath, content, 'utf8');
  fs.renameSync(tempPath, filePath);
}

// Apache/cPanel canonicalization rules live in the repo so the published site
// gets the same redirect behavior on every regeneration.
const HTACCESS_SOURCE = fileURLToPath(new URL('../.htaccess', import.meta.url));

// Rewrite only when the bytes differ. A no-op rewrite bumps mtime, which makes
// the HostPapa uploader send the file again even though nothing changed.
function writeFileIfChanged(filePath: string, content: string): boolean {
  if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8') === content) return false;
  writeFileAtomic(filePath, content);
  return true;
}

export async function runPublishSite(options: PublishOptions = {}): Promise<void> {
  const sections = resolvePublishSections(options);
  const fullPublish = sections.size === PUBLISH_SECTIONS.length;
  const outDir = path.resolve(options.out || 'publish');
  setLbBookAggKeep(true);
  try {
  if (sections.has('meta')) {
    writeFileIfChanged(path.join(outDir, '.htaccess'), fs.readFileSync(HTACCESS_SOURCE, 'utf8'));
  }
  const limit = resolvePositiveLimit(options.limit, DEFAULT_REPORT_LIMIT);
  const listLimit = resolvePositiveLimit(options.limit, LIST_REPORT_LIMIT);
  const nav = buildNav();
  const navStats = collectNavStats();
  // The sidebar counters are written once to stats.js instead of into every
  // page, so a counter change no longer makes all 339 pages look modified.
  writeFileIfChanged(path.join(outDir, 'stats.js'), renderNavStatsScript(navStats));
  const siteBaseUrl = resolveSiteBaseUrl(options.siteBaseUrl);
  const creatorReportPages = creatorReportsAvailable() ? CREATOR_REPORTS : [];
  const sitemapEntries: SitemapEntry[] = [];
  if (!fullPublish) {
    console.log(chalk.yellow(`   Selective publish: ${[...sections].join(', ')} (unselected pages/sitemap entries left stale)`));
  }

  let written = 0;
  let unchanged = 0;
  const unchangedPages: string[] = [];
  const publishStarted = Date.now();
  let lastPhase = publishStarted;
  const phaseMs = (): number => {
    const now = Date.now();
    const ms = now - lastPhase;
    lastPhase = now;
    return ms;
  };
  const fmtPhase = (ms: number): string => (ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`);
  const stamp = (): string => new Date().toLocaleTimeString('en-US', { hour12: false });
  const markPhase = (): void => {
    lastPhase = Date.now();
  };
  const logPhase = (msg: string): void => {
    console.log(chalk.gray(`   [${stamp()}] ${msg} [${fmtPhase(phaseMs())}]`));
  };
  // Write each page as soon as it is generated. The `Last generated` stamp is
  // taken at write time, so files that appear earlier carry earlier stamps.
  // Every page gets a self-referencing canonical, and the same URLs feed
  // sitemap.xml so Search Console has one complete discovery list.
  const writePage = (file: string, page: Omit<RenderPageOptions, 'generatedAt' | 'canonicalUrl' | 'description' | 'datasetJsonLd' | 'reportNoteHtml'> & { description?: string }): void => {
    const canonicalUrl = canonicalUrlForFile(file, outDir, siteBaseUrl);
    const reportNoteHtml = renderReportNote(page.activeId, page.title);
    // Report notes lead with a page-specific sentence, so they make stronger
    // meta descriptions than the shared intro paragraphs. Fall back to the
    // existing curated/derived description when a page has no note.
    const description =
      reportNoteDescription(page.activeId, page.title) ||
      page.description ||
      deriveDescription(page.content, page.title);
    const generatedAt = new Date().toISOString();
    const variables = datasetVariablesFor(page.activeId);
    const datasetJsonLd = variables.length
      ? renderDatasetJsonLd({
          name: page.title,
          description,
          url: canonicalUrl,
          dateModified: generatedAt,
          variables,
          siteBaseUrl,
          isRoot: page.activeId === 'overall',
        })
      : undefined;
    const html = renderPage({
      ...page,
      canonicalUrl,
      description,
      reportNoteHtml,
      datasetJsonLd,
      generatedAt,
    });
    // Preserve the previous page untouched when a re-publish produced no
    // substantive changes. Keeping the old file (and its mtime) means the
    // `Last generated` stamp stays truthful and the uploader can skip it.
    const existingHtml = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    const previousLastmod = existingHtml ? unchangedPageLastmod(existingHtml, html) : null;
    if (previousLastmod) {
      sitemapEntries.push({ url: canonicalUrl, lastmod: secondPrecision(previousLastmod) });
      unchanged++;
      unchangedPages.push(path.relative(outDir, file));
      return;
    }
    writeFileAtomic(file, html);
    sitemapEntries.push({ url: canonicalUrl, lastmod: secondPrecision(generatedAt) });
    written++;
  };

  if (sections.has('meta')) {
    writePage(path.join(outDir, ABOUT_REPORT.href), {
      title: ABOUT_REPORT.title,
      nav,
      activeId: ABOUT_REPORT.id,
      rootPrefix: '',
      content: renderAboutPage(loadAboutMarkdown()),
    });
    logPhase(`${ABOUT_REPORT.title}: rendered`);

    writePage(path.join(outDir, CREATOR_REPORT.href), {
      title: CREATOR_REPORT.title,
      nav,
      activeId: CREATOR_REPORT.id,
      rootPrefix: '',
      content: renderAboutPage(loadCreatorMarkdown()),
    });
    logPhase(`${CREATOR_REPORT.title}: rendered`);
  }

  if (sections.has('creator')) {
    const creatorReviewFilter = creatorReportPages.length > 0
      ? options.reviewedFilter ?? await loadPersonalReviewFilter()
      : { reviewedById: new Set<string>(), reviewedByTitleAuthor: new Set<string>() };
    for (const report of creatorReportPages) {
      let content: string;
      let script: string | undefined;
      if (report.id === 'creator/life-in-books') {
        content = await renderLifeInBooksReport();
      } else if (report.id === `creator/year-in-books-${YEAR_IN_BOOKS_YEAR}`) {
        content = await renderYearInBooksReport(YEAR_IN_BOOKS_YEAR, options.yearInBooksRunner);
      } else if (report.id === PERSONAL_UNREVIEWED_MOST_LISTS_REPORT.id) {
        // Filter the published top-1000 list itself, rather than refilling the
        // top 1000 after exclusion; this page is that report minus my reviews.
        const sourceKind = 'most-lists-1000-plus-ratings';
        const sourceRows = loadBookListReportRows(sourceKind);
        const unreviewedRows = filterUnreviewedBooks(sourceRows, creatorReviewFilter);
        content = [
          renderBookListReportIntro(sourceKind, loadListBookReportSummary()),
          renderPersonalListExclusionIntro(sourceRows.length, sourceRows.length - unreviewedRows.length),
          renderBookListReportTable(unreviewedRows, sourceKind, { showListRatingRatio: false }),
        ].join('\n');
        script = BOOK_LIST_SORT_SCRIPT;
      } else {
        continue;
      }
      writePage(path.join(outDir, report.href), {
        title: report.title,
        nav,
        activeId: report.id,
        rootPrefix: '',
        content,
        script,
        description: report.description,
      });
      logPhase(`${report.title}: rendered`);
    }
  }

  if (sections.has('authors')) {
    for (const report of AUTHOR_REPORTS) {
      const { authors } = selectAuthors(iterateAuthors(), {
        sortBy: report.sortBy,
        minRatings: String(report.minRatings),
        limit: String(limit),
        direction: report.direction,
      });
      writePage(path.join(outDir, `${report.id}.html`), {
        title: report.title,
        nav,
        activeId: report.id,
        rootPrefix: '../',
        content: renderAuthorTable(authors, report.sortBy, report.direction),
        script: AUTHOR_SORT_SCRIPT,
        description: describeWithLeaders(
          `${report.title} in the local Goodreads cache.`,
          authors.slice(0, 3).map((author) => author.name),
          report.title,
        ),
      });
      logPhase(`${report.title}: ${authors.length} author(s)`);
    }

    for (const report of RECENTLY_DISCOVERED_AUTHORS_REPORTS) {
      const recentlyDiscoveredAuthors = loadRecentlyDiscoveredAuthors(
        RECENTLY_DISCOVERED_AUTHORS_LIMIT,
        report.minRatings,
        report.maxRatings,
      );
      const ratingRange =
        report.maxRatings === null
          ? `at least ${formatCount(report.minRatings)} ratings`
          : `${formatCount(report.minRatings)}–${formatCount(report.maxRatings)} ratings`;
      writePage(path.join(outDir, `${report.id}.html`), {
        title: report.title,
        nav,
        activeId: report.id,
        rootPrefix: '../',
        content: renderRecentlyDiscoveredAuthorsPage(
          recentlyDiscoveredAuthors,
          RECENTLY_DISCOVERED_AUTHORS_LIMIT,
          report.minRatings,
          report.maxRatings,
        ),
        script: RECENTLY_DISCOVERED_AUTHORS_SORT_SCRIPT,
        description: describeWithLeaders(
          `Most recently discovered authors in the local Goodreads cache with ${ratingRange}.`,
          recentlyDiscoveredAuthors.slice(0, 3).map((author) => author.name),
        ),
      });
      logPhase(`${report.title}: ${recentlyDiscoveredAuthors.length} author(s)`);
    }
  }

  const publicationYearTallies = new Map<string, BookPublicationYearTally>();
  const englishPublicationYearCounts = new Map<string, number>();
  const listTagNames = (sections.has('core-books') || sections.has('publishers') || sections.has('genres'))
    ? loadListTagNameSet()
    : new Set<string>();
  if (sections.has('core-books')) {
    markPhase();
    console.log(chalk.gray('   Scanning books and book_page for book reports...'));
    const accumulators = createAccumulators();
    const pageFrequency = new Map<number, number>();
    const yearHeaps = new Map<number, YearBook[]>();
    const highestRatedYearCounts = new Map<number, number>();
    const topRatedYearHeaps = new Map<number, YearBook[]>();
    const topRatedYearCounts = new Map<number, number>();
    const longestWorks: LongestWorksCollector = { works: [], total: 0 };
    const recentlyDiscoveredEnglish: RecentlyDiscoveredCollector = { rowsByReportId: {} };
    scanBooks(
      accumulators,
      limit,
      yearHeaps,
      highestRatedYearCounts,
      publicationYearTallies,
    );
    scanEnglishWorks(
      accumulators,
      limit,
      topRatedYearHeaps,
      topRatedYearCounts,
      englishPublicationYearCounts,
      longestWorks,
      pageFrequency,
      recentlyDiscoveredEnglish,
    );
    resolveBookTitles(accumulators, yearHeaps);
    scanBookPages(accumulators, limit);
    resolveBookMetricColumns(accumulators);

    for (const scope of BOOK_SCOPES) {
      const acc = accumulators[scope.id];
      for (const metric of BOOK_METRICS) {
        writePage(path.join(outDir, scope.id, `${metric.id}.html`), {
          title: `${scope.label} — ${metric.navLabel}`,
          nav,
          activeId: `${scope.id}/${metric.id}`,
          rootPrefix: '../',
          content: renderScopeToggle(scope, metric.id) + renderBookMetricPage(scope, metric, acc, limit),
          description: describeScopeReport(
            scope,
            metric.navLabel,
            `Distribution and top books across ${formatCount(acc.total)} ${scopeUnitLabel(scope.id)} in the local Goodreads cache.`,
          ),
          script: BOOK_METRIC_SORT_SCRIPT,
        });
      }
      for (const report of DERIVED_REPORTS) {
        writePage(path.join(outDir, scope.id, `${report.id}.html`), {
          title: `${scope.label} — ${report.title}`,
          nav,
          activeId: `${scope.id}/${report.id}`,
          rootPrefix: '../',
          content: renderScopeToggle(scope, report.id) + renderDerivedPage(scope, report, acc, limit),
          description: describeScopeReport(
            scope,
            report.title,
            `Top books with ${report.dataLabel} data from ${formatCount(acc.total)} ${scopeUnitLabel(scope.id)} in scope.`,
          ),
          script: report.kind === 'review-ratio' ? DERIVED_SORT_SCRIPT : undefined,
        });
      }
      for (const report of AVG_RATING_HISTOGRAM_REPORTS) {
        writePage(path.join(outDir, scope.id, `${report.id}.html`), {
          title: `${scope.label} — ${report.title}`,
          nav,
          activeId: `${scope.id}/${report.id}`,
          rootPrefix: '../',
          content: renderScopeToggle(scope, report.id) + renderAvgRatingHistogramPage(scope, report, acc),
          description: describeScopeReport(
            scope,
            report.title,
            `Average-rating distribution from ${formatCount(acc.avgRatingHistograms[report.id].count)} ${scopeUnitLabel(scope.id)} with scraped details.`,
          ),
        });
      }
      for (const report of RECENTLY_DISCOVERED_REPORTS) {
        const recentlyDiscoveredRows =
          scope.id === 'book-id'
            ? loadRecentlyDiscoveredBooks(RECENTLY_DISCOVERED_LIMIT, report.minRatings, report.maxRatings)
            : scope.id === 'work-id'
              ? loadRecentlyDiscoveredWorkIds(RECENTLY_DISCOVERED_LIMIT, report.minRatings, report.maxRatings)
              : scope.id === 'works'
                ? loadRecentlyDiscoveredWorkReps(RECENTLY_DISCOVERED_LIMIT, report.minRatings, report.maxRatings)
                : (recentlyDiscoveredEnglish.rowsByReportId[report.id] ?? []);
        const ratingRange =
          report.maxRatings === null
            ? `at least ${formatCount(report.minRatings)} ratings`
            : `${formatCount(report.minRatings)}–${formatCount(report.maxRatings)} ratings`;
        writePage(path.join(outDir, scope.id, `${report.id}.html`), {
          title: `${scope.label} — ${report.title}`,
          nav,
          activeId: `${scope.id}/${report.id}`,
          rootPrefix: '../',
          content:
            renderScopeToggle(scope, report.id) +
            renderRecentlyDiscoveredPage(scope, recentlyDiscoveredRows, RECENTLY_DISCOVERED_LIMIT, report.minRatings, report.maxRatings),
          script: RECENTLY_DISCOVERED_SORT_SCRIPT,
          description: describeScopeReport(
            scope,
            report.title,
            scope.id === 'work-id'
              ? `Most recently discovered work IDs with ${ratingRange} by MIN(books.first_seen), top ${formatCount(recentlyDiscoveredRows.length)}.`
              : `Most recently discovered ${scopeUnitLabel(scope.id)} with ${ratingRange} by books.first_seen, top ${formatCount(recentlyDiscoveredRows.length)}.`,
          ),
        });
      }
      logPhase(`${scope.label}: ${formatCount(acc.total)} books`);
    }

    markPhase();
    console.log(chalk.gray('   Writing highest-rated-by-year pages...'));
    for (const report of YEAR_REPORTS) {
      writePage(path.join(outDir, `${report.id}.html`), {
        title: report.title,
        nav,
        activeId: report.id,
        rootPrefix: '../',
        content: renderYearTable(
          yearHeaps.get(report.year) ?? [],
          report.year,
          topRatedYearCounts.get(report.year) ?? 0,
          accumulators['works-en'].total,
          highestRatedYearCounts.get(report.year) ?? 0,
        ),
        script: YEAR_BOOK_SORT_SCRIPT,
        description: describeHighestRatedYear(report.year, yearHeaps.get(report.year) ?? []),
      });
    }
    logPhase(`Highest Rated by Year: ${YEAR_REPORTS.length} year(s)`);

    markPhase();
    console.log(chalk.gray('   Writing top-rated-by-year pages...'));
    for (const report of TOP_RATED_YEAR_REPORTS) {
      writePage(path.join(outDir, `${report.id}.html`), {
        title: report.title,
        nav,
        activeId: report.id,
        rootPrefix: '../',
        content: renderTopRatedYearTable(
          topRatedYearHeaps.get(report.year) ?? [],
          report.year,
          topRatedYearCounts.get(report.year) ?? 0,
          accumulators['works-en'].total,
        ),
        script: YEAR_BOOK_SORT_SCRIPT,
        description: describeTopRatedYear(report.year, topRatedYearHeaps.get(report.year) ?? []),
      });
    }
    logPhase(`Top Rated by Year: ${TOP_RATED_YEAR_REPORTS.length} year(s)`);

    markPhase();
    console.log(chalk.gray('   Scanning titles for title reports...'));
    const titleStats = scanTitles();
    const [firstCharReport, lastCharReport, firstWordReport] = TITLE_REPORTS;
    writePage(path.join(outDir, `${firstCharReport.id}.html`), {
      title: firstCharReport.title,
      nav,
      activeId: firstCharReport.id,
      rootPrefix: '../',
      content: renderFrequencyPage(
        `Books per first character of the title (characters with at least ${formatCount(TITLE_MIN_BOOKS)} books).`,
        titleStats.firstChar.map((row) => ({ label: row.char, count: row.count })),
        titleStats.total,
        'First character',
        listTagNames,
      ),
    });
    writePage(path.join(outDir, `${lastCharReport.id}.html`), {
      title: lastCharReport.title,
      nav,
      activeId: lastCharReport.id,
      rootPrefix: '../',
      content: renderFrequencyPage(
        `Books per last character of the title (characters with at least ${formatCount(TITLE_MIN_BOOKS)} books).`,
        titleStats.lastChar.map((row) => ({ label: row.char, count: row.count })),
        titleStats.total,
        'Last character',
      ),
    });
    const topWords = titleStats.firstWords.slice(0, limit);
    writePage(path.join(outDir, `${firstWordReport.id}.html`), {
      title: firstWordReport.title,
      nav,
      activeId: firstWordReport.id,
      rootPrefix: '../',
      content: `<p>Top ${formatCount(topWords.length)} first words across ${formatCount(titleStats.total)} books.</p>\n${renderFirstWordTable(topWords, listTagNames)}`,
    });
    console.log(
      chalk.gray(
        `   Titles: ${formatCount(titleStats.total)} books · ${titleStats.firstChar.length}/${titleStats.lastChar.length} chars · ${topWords.length} first word(s)`,
      ),
    );

    const db = getDb();
    const loadFrequency = (column: 'language' | 'format'): { label: string; count: number }[] =>
      db
        .prepare(
          `SELECT COALESCE(NULLIF(${column}, ''), '(none)') AS label, COUNT(*) AS count FROM book_page GROUP BY label ORDER BY count DESC`,
        )
        .all() as { label: string; count: number }[];

    const languageRows = loadFrequency('language');
    const languageTotal = languageRows.reduce((sum, row) => sum + row.count, 0);
    writePage(path.join(outDir, 'book-detail', 'by-language.html'), {
      title: 'Book Detail — Books by Language',
      nav,
      activeId: 'book-detail/by-language',
      rootPrefix: '../',
      content: renderFrequencyPage(
        `Based on ${formatCount(languageTotal)} books with detail data.`,
        languageRows,
        languageTotal,
        'Language',
      ),
      description: describeWithLeaders(
        `Editions by language across ${formatCount(languageTotal)} books with detail data.`,
        languageRows.slice(0, 3).map((row) => row.label),
        'Book Detail — Books by Language',
      ),
    });

    const formatRows = loadFrequency('format');
    const formatTotal = formatRows.reduce((sum, row) => sum + row.count, 0);
    writePage(path.join(outDir, 'book-detail', 'by-format.html'), {
      title: 'Book Detail — Books by Format',
      nav,
      activeId: 'book-detail/by-format',
      rootPrefix: '../',
      content: renderFrequencyPage(
        `Based on ${formatCount(formatTotal)} books with detail data.`,
        formatRows,
        formatTotal,
        'Format',
      ),
      description: describeWithLeaders(
        `Editions by format across ${formatCount(formatTotal)} books with detail data.`,
        formatRows.slice(0, 3).map((row) => row.label),
        'Book Detail — Books by Format',
      ),
    });

    writePage(path.join(outDir, 'book-detail', 'by-page-count.html'), {
      title: 'Book Detail — Books by Page Count',
      nav,
      activeId: 'book-detail/by-page-count',
      rootPrefix: '../',
      content: renderPageCountPage(pageFrequency),
    });

    writePage(path.join(outDir, 'book-detail', 'longest-works-by-page-count.html'), {
      title: 'Book Detail — Longest Works by Page Count',
      nav,
      activeId: 'book-detail/longest-works-by-page-count',
      rootPrefix: '../',
      content: renderLongestWorksPage(longestWorks.works, longestWorks.total),
      script: LONGEST_WORK_SORT_SCRIPT,
      description: describeWithLeaders(
        `Longest English works by page count across ${formatCount(longestWorks.total)} works with a page count.`,
        longestWorks.works.slice(0, 3).map((work) => work.title),
        'Book Detail — Longest Works by Page Count',
      ),
    });
    logPhase(`Longest works by page count: ${longestWorks.works.length} work(s)`);
  }


  if (sections.has('publishers')) {
    markPhase();
    console.log(chalk.gray('   Loading publishers...'));
    const publisherRows = loadPublisherRows();
    const publisherBookCount = publisherRows.length;
    const publisherCount = new Set(publisherRows.map((row) => row.publisher)).size;
    const publisherIntro = `<p>Publisher data is known for ${formatCount(publisherBookCount)} books, spanning ${formatCount(publisherCount)} distinct publishers.</p>`;
    for (const report of PUBLISHER_REPORTS) {
      const publishers = computePublisherCatalog(publisherRows, {
        sortBy: report.sortBy,
        limit: String(PUBLISHER_REPORT_LIMIT),
      });
      const metric = report.sortBy === 'books' ? 'number of books' : 'total ratings';
      const rankingIntro = `<p>Top ${formatCount(PUBLISHER_REPORT_LIMIT)} publishers by ${metric} (distinct works; each (publisher, work) is counted once using its highest-rated edition).</p>`;
      writePage(path.join(outDir, `${report.id}.html`), {
        title: report.title,
        nav,
        activeId: report.id,
        rootPrefix: '../',
        content: `${publisherIntro}\n${rankingIntro}\n${renderPublisherTable(publishers, report.sortBy, listTagNames)}`,
        // Keep the pre-existing metric snippet as the meta description; the
        // shared count paragraph would otherwise make both pages' snippets
        // identical.
        description: truncateDescription(htmlToText(rankingIntro)),
      });
      logPhase(`${report.title}: ${publishers.length} publisher(s)`);
    }

  }

  if (sections.has('genres')) {
    markPhase();
    console.log(chalk.gray('   Loading genres...'));
    const genreWorks = loadWorksWithGenres(GENRE_MIN_RATINGS, true);
    const allGenres = aggregateGenreStats(genreWorks);
    const topGenres = sortGenreStats(allGenres, 'points').slice(0, GENRE_REPORT_LIMIT);
    writePage(path.join(outDir, `${GENRE_STATS_REPORT.id}.html`), {
      title: GENRE_STATS_REPORT.title,
      nav,
      activeId: GENRE_STATS_REPORT.id,
      rootPrefix: '../',
      content: `<p>Based on ${formatCount(allGenres.length)} genres across ${formatCount(genreWorks.length)} works with at least ${formatCount(GENRE_MIN_RATINGS)} ratings. Books score 1 point each; position-weighted points start at 10 for a book's first genre, 9 for its second, and so on. Click a column heading to sort by books, points, ratings, or weighted ratings.</p>\n${renderGenreStatsTable(topGenres, 'points')}`,
      script: GENRE_SORT_SCRIPT,
    });
    logPhase(`${GENRE_STATS_REPORT.title}: ${topGenres.length} genre(s)`);

    markPhase();
    console.log(chalk.gray('   Counting English works by year and building the genre-by-year table...'));
    const englishWorksByYear = countEnglishWorksByYear();
    const genreYears = selectGenreYears(englishWorksByYear, GENRE_BY_YEAR_MIN_WORKS);
    const includedGenreYears = new Set(genreYears);
    const genreYearsAll = aggregateGenreStatsByYear(genreWorks).filter((row) =>
      includedGenreYears.has(row.year),
    );
    const topGenresByYear = selectTopGenresAcrossYears(genreYearsAll, GENRE_BY_YEAR_TOP_GENRES);
    const yearsWorks = genreYears.reduce((sum, year) => sum + (englishWorksByYear.get(year) ?? 0), 0);
    const yearRange = genreYears.length > 0 ? `${genreYears[0]}–${genreYears[genreYears.length - 1]}` : 'none';
    writePage(path.join(outDir, `${GENRE_BY_YEAR_REPORT.id}.html`), {
      title: GENRE_BY_YEAR_REPORT.title,
      nav,
      activeId: GENRE_BY_YEAR_REPORT.id,
      rootPrefix: '../',
      content: `<p>${formatCount(genreYears.length)} publication years (${yearRange}) with at least ${formatCount(GENRE_BY_YEAR_MIN_WORKS)} English works each, covering ${formatCount(yearsWorks)} deduped English works. Columns are the top ${formatCount(GENRE_BY_YEAR_TOP_GENRES)} genres by position-weighted points across those years; each cell shows that genre's points for the year. The year list is derived from the data, not fixed. Genre scoring matches the Books and Ratings report (first genre 10 points, second 9, and so on), and only works with genres and at least ${formatCount(GENRE_MIN_RATINGS)} ratings are scored.</p>\n${renderGenreYearTable(genreYearsAll, genreYears, topGenresByYear)}`,
      description: `Top ${formatCount(GENRE_BY_YEAR_TOP_GENRES)} genres by position-weighted points for each publication year with at least ${formatCount(GENRE_BY_YEAR_MIN_WORKS)} English works.`,
    });
    logPhase(`${GENRE_BY_YEAR_REPORT.title}: ${genreYears.length} year(s), ${topGenresByYear.length} genre(s)`);

    markPhase();
    console.log(chalk.gray('   Loading genre similarity tags from the committed xref...'));
    const genreSimilarityTags = loadGenreSimilarityTags();
    writePage(path.join(outDir, `${GENRE_SIMILARITY_TAGS_REPORT.id}.html`), {
      title: GENRE_SIMILARITY_TAGS_REPORT.title,
      nav,
      activeId: GENRE_SIMILARITY_TAGS_REPORT.id,
      rootPrefix: '../',
      content: `${renderGenreSimilarityTagsIntro(genreSimilarityTags)}\n${renderGenreSimilarityTagsTable(
        genreSimilarityTags,
      )}`,
    });
    console.log(
      chalk.gray(
        `   ${GENRE_SIMILARITY_TAGS_REPORT.title}: ${genreSimilarityTags.length} genre(s), ${genreSimilarityTags.reduce(
          (sum, row) => sum + row.tags.length,
          0,
        )} tag(s)`,
      ),
    );

  }

  let listRows: ReturnType<typeof loadListRows> = [];
  if (sections.has('lists')) {
    markPhase();
    console.log(chalk.gray('   Loading lists...'));
    listRows = loadListRows();
    const listsWithLikes = listRows.filter((row) => row.numLikes !== null).length;
    for (const report of LIST_REPORTS) {
      const sorted = sortListRows(listRows, report).slice(0, listLimit);
      const intro =
        report.sortBy === 'numLikes'
          ? `Based on ${formatCount(listsWithLikes)} lists with likes data (of ${formatCount(listRows.length)} lists).`
          : `${formatCount(listRows.length)} lists.`;
      writePage(path.join(outDir, `${report.id}.html`), {
        title: report.title,
        nav,
        activeId: report.id,
        rootPrefix: '../',
        content: `<p>${intro} Click a column heading to sort.</p>\n${renderListTable(sorted, report.sortBy)}`,
        script: LIST_SORT_SCRIPT,
        description: describeWithLeaders(
          `${report.title} from the local Goodreads list cache.`,
          sorted.slice(0, 3).map((row) => row.title),
          report.title,
        ),
      });
      logPhase(`${report.title}: ${sorted.length} list(s)`);
    }

    markPhase();
    console.log(chalk.gray('   Scanning lists for duplicate works (lower bound)...'));
    const duplicateWorkRows = loadListDuplicateWorksRows(LIST_DUPLICATE_WORKS_LIMIT);
    writePage(path.join(outDir, `${LIST_DUPLICATE_WORKS_REPORT.id}.html`), {
      title: LIST_DUPLICATE_WORKS_REPORT.title,
      nav,
      activeId: LIST_DUPLICATE_WORKS_REPORT.id,
      rootPrefix: '../',
      content: [
        `<p>Lists where the same Goodreads work appears more than once (different book IDs/editions) in active list memberships. Showing top ${formatCount(duplicateWorkRows.length)} by duplicate count. Click a column heading to sort.</p>`,
        '<ul class="notes">',
        '<li><strong>Duplicates</strong> = sum of extra copies per duplicated work (2 copies = 1 duplicate, 3 copies = 2). Lower bound: only rows with known <code>work_id</code> in the local DB are counted; Goodreads may find more.</li>',
        '<li>Goodreads has a “Remove duplicates” action on list pages, but very large lists may return a 504.</li>',
        '</ul>',
        renderListDuplicateWorksTable(duplicateWorkRows),
      ].join('\n'),
      script: LIST_DUPLICATE_WORKS_SORT_SCRIPT,
      description: describeWithLeaders(
        `${LIST_DUPLICATE_WORKS_REPORT.title} from local Goodreads list memberships.`,
        duplicateWorkRows.slice(0, 3).map((row) => row.title || row.listId),
        LIST_DUPLICATE_WORKS_REPORT.title,
      ),
    });
    logPhase(`${LIST_DUPLICATE_WORKS_REPORT.title}: ${duplicateWorkRows.length} list(s)`);

  }

  if (sections.has('list-books')) {
    markPhase();
    console.log(chalk.gray(`   [${stamp()}] Loading list-book memberships...`));
    const listBookSummary = loadListBookReportSummary();
    for (const report of ALL_BOOK_LIST_REPORTS) {
      markPhase();
      console.log(chalk.gray(`   [${stamp()}] Loading ${report.title}...`));
      const rows = loadBookListReportRows(report.kind);
      writePage(path.join(outDir, `${report.id}.html`), {
        title: report.title,
        nav,
        activeId: report.id,
        rootPrefix: '../',
        content: `${renderBookListReportIntro(report.kind, listBookSummary)}\n${renderBookListReportTable(rows, report.kind)}`,
        script: hasSortableBookListColumns(report.kind) ? BOOK_LIST_SORT_SCRIPT : undefined,
        description: describeWithLeaders(
          `${report.title} across tracked Goodreads lists.`,
          rows.slice(0, 3).map((row) => row.title),
          report.title,
        ),
      });
      logPhase(`${report.title}: ${rows.length} book(s)`);
    }

  }

  if (sections.has('lists')) {
    const listHistograms = buildListHistograms(loadListHistogramSourceRows());
    writePage(path.join(outDir, `${LIST_HISTOGRAMS_REPORT.id}.html`), {
      title: LIST_HISTOGRAMS_REPORT.title,
      nav,
      activeId: LIST_HISTOGRAMS_REPORT.id,
      rootPrefix: '../',
      content: renderListHistogramsPage(listHistograms),
    });
    logPhase(`${LIST_HISTOGRAMS_REPORT.title}: ${listHistograms.totalLists} list(s)`);

    const updatedRows = loadListUpdatedRows(LIST_UPDATED_REPORT_LIMIT);
    writePage(path.join(outDir, `${LIST_UPDATED_REPORT.id}.html`), {
      title: LIST_UPDATED_REPORT.title,
      nav,
      activeId: LIST_UPDATED_REPORT.id,
      rootPrefix: '../',
      content: `<p>${formatCount(updatedRows.length)} of at most ${formatCount(LIST_UPDATED_REPORT_LIMIT)} lists with at least one observed change to their tracked metadata, ordered by most recent change (ties by list ID). New and never-changed lists are excluded. Click a column heading to sort.</p>\n${renderListUpdatedTable(updatedRows)}`,
      script: LIST_UPDATED_SORT_SCRIPT,
    });
    logPhase(`${LIST_UPDATED_REPORT.title}: ${updatedRows.length} list(s)`);

    const mostChangedRows = loadListMostChangesRows(LIST_UPDATED_REPORT_LIMIT);
    writePage(path.join(outDir, `${LIST_MOST_CHANGES_REPORT.id}.html`), {
      title: LIST_MOST_CHANGES_REPORT.title,
      nav,
      activeId: LIST_MOST_CHANGES_REPORT.id,
      rootPrefix: '../',
      content: `<p>${formatCount(mostChangedRows.length)} of at most ${formatCount(LIST_UPDATED_REPORT_LIMIT)} lists with at least one observed change to their tracked metadata, ordered by number of changes (ties by last changed, then list ID). New and never-changed lists are excluded. Click a column heading to sort.</p>\n${renderListUpdatedTable(mostChangedRows, { tableId: 'list-most-changes-table', defaultSort: 'numChanged' })}`,
      script: LIST_MOST_CHANGES_SORT_SCRIPT,
    });
    logPhase(`${LIST_MOST_CHANGES_REPORT.title}: ${mostChangedRows.length} list(s)`);

    const gapSettings = resolveListSitemapGapSettings();
    const gapRows = queryListSitemapGapRows(gapSettings);
    const totalGaps = countAllListSitemapGaps(gapSettings);
    const withheldGaps = countWithheldListSitemapGaps(gapSettings);
    const gapIntro = gapSettings.snapshotDate
      ? `<p>Against the ${escapeHtml(gapSettings.snapshotDate)} sitemap, ${formatCount(totalGaps)} verified lists are missing overall. This table shows ${formatCount(gapRows.length)} of at most ${formatCount(LIST_SITEMAP_GAP_REPORT_LIMIT)} publishable lists, ordered by last sitemap date (never-seen lists last) and then list ID. A list must have a recorded verification, no gone outcome, and no more than ${formatCount(DEFAULT_MAX_RECENT_ERRORS)} failure outcomes (error, throttled, or gone) in the trailing ${formatCount(DEFAULT_RECENT_ERROR_WINDOW_DAYS)} days; ${formatCount(withheldGaps)} flaky lists are withheld by that rule. Click a column heading to sort.</p>`
      : '<p>No completed list sitemap snapshot with entries is available yet, so no sitemap-gap lists can be published.</p>';
    writePage(path.join(outDir, `${LIST_SITEMAP_GAP_REPORT.id}.html`), {
      title: LIST_SITEMAP_GAP_REPORT.title,
      nav,
      activeId: LIST_SITEMAP_GAP_REPORT.id,
      rootPrefix: '../',
      content: `${gapIntro}\n${renderListSitemapGapTable(gapRows)}`,
      script: LIST_SITEMAP_GAP_SORT_SCRIPT,
    });
    logPhase(`${LIST_SITEMAP_GAP_REPORT.title}: ${gapRows.length} list(s)`);

    const staticLists = listRows
      .filter((row) => row.isStatic)
      .sort((a, b) => (Number(a.listId) || 0) - (Number(b.listId) || 0));
    writePage(path.join(outDir, `${STATIC_LISTS_REPORT.id}.html`), {
      title: STATIC_LISTS_REPORT.title,
      nav,
      activeId: STATIC_LISTS_REPORT.id,
      rootPrefix: '../',
      content: `<p>${formatCount(staticLists.length)} static lists (is_static=1), ordered by list ID. Click a column heading to sort.</p>\n${renderListTable(staticLists, 'createdAt')}`,
      script: LIST_SORT_SCRIPT,
    });
    logPhase(`${STATIC_LISTS_REPORT.title}: ${staticLists.length} list(s)`);

    const allCreators = aggregateListCreators(listRows);
    for (const report of LIST_CREATOR_REPORTS) {
      const topCreators = sortListCreators(allCreators, report.sortBy).slice(0, listLimit);
      writePage(path.join(outDir, `${report.id}.html`), {
        title: report.title,
        nav,
        activeId: report.id,
        rootPrefix: '../',
        content: `<p>Based on ${formatCount(allCreators.length)} list creators across ${formatCount(listRows.length)} lists. Ranked by ${LIST_CREATOR_RANKING_LABELS[report.sortBy]}. Click a column heading to sort.</p>\n${renderListCreatorTable(topCreators, report.sortBy)}`,
        script: LIST_CREATOR_SORT_SCRIPT,
      });
      logPhase(`${report.title}: ${topCreators.length} creator(s)`);
    }

    markPhase();
    console.log(chalk.gray('   Loading list tags...'));
    const listTagRows = loadListTagRows(listLimit);
    const listTagTotal = countListTags();
    writePage(path.join(outDir, `${LIST_TAG_REPORT.id}.html`), {
      title: LIST_TAG_REPORT.title,
      nav,
      activeId: LIST_TAG_REPORT.id,
      rootPrefix: '../',
      content: `<p>The local cache knows about ${formatCount(listTagTotal)} distinct list tags from the unified list_tags xref. This table shows the top ${formatCount(listTagRows.length)} by number of lists.</p>\n${renderListTagTable(listTagRows)}`,
    });
    logPhase(`${LIST_TAG_REPORT.title}: ${listTagRows.length} tag(s)`);

  }

  if (sections.has('tags')) {
    markPhase();
    console.log(chalk.gray('   Loading top tags from shelf directory snapshot...'));
    const topTagRows = loadTopTagRows();
    writePage(path.join(outDir, `${TAG_DIRECTORY_REPORT.id}.html`), {
      title: TAG_DIRECTORY_REPORT.title,
      nav,
      activeId: TAG_DIRECTORY_REPORT.id,
      rootPrefix: '../',
      content: `${renderTopTagIntro(topTagRows)}\n${renderTopTagTable(topTagRows)}`,
      script: TOP_TAG_SORT_SCRIPT,
      description: describeWithLeaders(
        'Top Goodreads shelf tags by book count.',
        topTagRows.slice(0, 3).map((row) => row.tagName),
        TAG_DIRECTORY_REPORT.title,
      ),
    });
    logPhase(`${TAG_DIRECTORY_REPORT.title}: ${topTagRows.length} tag(s)`);

    markPhase();
    console.log(chalk.gray('   Loading books on first page of tags...'));
    const firstPagePicks = loadTagFirstPagePicks({ limit: TAG_FIRST_PAGE_LIMIT });
    writePage(path.join(outDir, `${TAG_FIRST_PAGE_REPORT.id}.html`), {
      title: TAG_FIRST_PAGE_REPORT.title,
      nav,
      activeId: TAG_FIRST_PAGE_REPORT.id,
      rootPrefix: '../',
      content: `<p>Books appearing on the most tag first pages (positions 1–50), based on ${formatCount(firstPagePicks.totalTags)} tags and ${formatCount(firstPagePicks.totalDistinctBooks)} distinct first-page books (${formatCount(firstPagePicks.uncached)} not in cache). Top ${formatCount(firstPagePicks.picks.length)} shown.</p>\n${renderTagFirstPagePicksTable(firstPagePicks.picks)}`,
    });
    logPhase(`${TAG_FIRST_PAGE_REPORT.title}: ${firstPagePicks.picks.length} book(s)`);

    markPhase();
    console.log(chalk.gray('   Computing tag coverage (greedy set-cover over tag_books)...'));
    const tagCoverage = loadTagCoverageReportRows();
    writePage(path.join(outDir, `${TAG_COVERAGE_REPORT.id}.html`), {
      title: TAG_COVERAGE_REPORT.title,
      nav,
      activeId: TAG_COVERAGE_REPORT.id,
      rootPrefix: '../',
      content: `${renderTagCoverageIntro(tagCoverage)}\n${renderTagCoverageTable(tagCoverage)}`,
    });
    console.log(
      chalk.gray(
        `   ${TAG_COVERAGE_REPORT.title}: ${tagCoverage.rows.length} tag(s), ${tagCoverage.rows[tagCoverage.rows.length - 1]?.pct.toFixed(1) ?? '0.0'}% coverage`,
      ),
    );

    markPhase();
    console.log(chalk.gray('   Loading top books per tag (by ratings and by # tags)...'));
    const tagBookRows = loadTagBookReports([...TAG_BOOK_TAGS]);
    const tagBookRowsByTagCount = loadTagBookReportsByTagCount([...TAG_BOOK_TAGS]);
    for (const report of TAG_BOOK_REPORTS) {
      const byTag = report.ranking === 'tagCount' ? tagBookRowsByTagCount : tagBookRows;
      const books = byTag.get(report.tag) ?? [];
      writePage(path.join(outDir, `${report.id}.html`), {
        title: report.title,
        nav,
        activeId: report.id,
        rootPrefix: '../',
        content: `${renderTagBookIntro(report)}\n${renderTagBookTable(books, report.ranking)}`,
        script: TAG_BOOK_SORT_SCRIPT,
        description: describeWithLeaders(
          `${report.title} from cached Goodreads shelf data.`,
          books.slice(0, 3).map((book) => book.title),
          report.title,
        ),
      });
      logPhase(`${report.title}: ${books.length} book(s)`);
    }

  }

  if (sections.has('authors')) {
    markPhase();
    console.log(chalk.gray('   Loading author top-book ratings histogram...'));
    const authorTopBookHistogram = loadAuthorTopBookHistogram();
    writePage(path.join(outDir, `${AUTHOR_TOP_BOOK_HISTOGRAM_REPORT.id}.html`), {
      title: AUTHOR_TOP_BOOK_HISTOGRAM_REPORT.title,
      nav,
      activeId: AUTHOR_TOP_BOOK_HISTOGRAM_REPORT.id,
      rootPrefix: '../',
      content: renderAuthorTopBookHistogram(authorTopBookHistogram),
    });
    logPhase(`${AUTHOR_TOP_BOOK_HISTOGRAM_REPORT.title}: ${authorTopBookHistogram.totalAuthors} author(s)`);

  }

  if (sections.has('coverage')) {
    markPhase();
    console.log(chalk.gray('   Loading field coverage...'));
    const fieldCoverageRows = loadFieldCoverageRows();
    writePage(path.join(outDir, 'per-field.html'), {
      title: 'Per Field',
      nav,
      activeId: 'overall/per-field',
      rootPrefix: '',
      content: renderFieldCoveragePage(fieldCoverageRows),
    });
    logPhase(`Per Field: ${fieldCoverageRows.length} field(s)`);

    markPhase();
    console.log(chalk.gray('   Loading ratings coverage...'));
    const ratingsCoverage = loadCoverageCounts();
    writePage(path.join(outDir, 'ratings-histogram.html'), {
      title: 'Ratings Histogram',
      nav,
      activeId: 'overall/ratings-histogram',
      rootPrefix: '',
      content: renderOverallRatingsHistogram(ratingsCoverage),
    });
    logPhase(`Ratings Histogram: ${formatCount(ratingsCoverage.totalAll)} book(s)`);

    markPhase();
    console.log(chalk.gray('   Loading publication years...'));
    const publicationYears = loadPublicationYearSummary(
      publicationYearTallies,
      englishPublicationYearCounts,
    );
    writePage(path.join(outDir, 'publication-years.html'), {
      title: 'Publication Years',
      nav,
      activeId: 'overall/publication-years',
      rootPrefix: '',
      content: renderPublicationYearsPage(publicationYears),
    });
    console.log(
      chalk.gray(
        `   Publication Years: ${formatCount(publicationYears.total.bookId)} book_id row(s), ${formatCount(publicationYears.total.worksEn)} English work(s)`,
      ),
    );

  }

  if (sections.has('added')) {
    markPhase();
    console.log(chalk.gray('   Loading books added by day...'));
    const booksAdded = loadBooksAddedBuckets({ days: BOOKS_ADDED_DAYS });
    writePage(path.join(outDir, 'books-added.html'), {
      title: 'Books Added',
      nav,
      activeId: 'overall/books-added',
      rootPrefix: '',
      content: renderBooksAddedPage(booksAdded),
    });
    logPhase(`Books Added: ${formatCount(booksAdded.addedInWindow)} in the last ${BOOKS_ADDED_DAYS} days`);

    markPhase();
    console.log(chalk.gray('   Loading book details added by day...'));
    const bookDetailsAdded = loadBookPagesAddedBuckets({ days: BOOKS_ADDED_DAYS });
    writePage(path.join(outDir, 'book-details-added.html'), {
      title: 'Book Details Added',
      nav,
      activeId: 'overall/book-details-added',
      rootPrefix: '',
      content: renderBookDetailsAddedPage(bookDetailsAdded),
    });
    logPhase(`Book Details Added: ${formatCount(bookDetailsAdded.addedInWindow)} in the last ${BOOKS_ADDED_DAYS} days`);

    markPhase();
    console.log(chalk.gray('   Loading authors added by day...'));
    const authorsAdded = loadAuthorArrivalBuckets();
    writePage(path.join(outDir, 'authors-added.html'), {
      title: 'Authors Added',
      nav,
      activeId: 'overall/authors-added',
      rootPrefix: '',
      content: renderAuthorsAddedPage(authorsAdded),
    });
    logPhase(`Authors Added: ${formatCount(authorsAdded.addedInWindow)} across ${formatCount(authorsAdded.buckets.length)} day(s)`);

    markPhase();
    console.log(chalk.gray('   Computing author ID boundaries...'));
    const authorIdBoundaries = computeAuthorIdYearBoundaries({ minYear: 2007, window: 300, threshold: 0.3 });
    writePage(path.join(outDir, 'author-id-boundaries.html'), {
      title: 'Author ID Boundaries',
      nav,
      activeId: 'overall/author-id-boundaries',
      rootPrefix: '',
      content: renderAuthorIdBoundariesPage(authorIdBoundaries),
    });
    logPhase(`Author ID Boundaries: ${authorIdBoundaries.yearBoundaries.length} year(s), ${authorIdBoundaries.monthBoundaries.length} month(s)`);

  }

  if (sections.has('meta')) {
    writePage(path.join(outDir, 'index.html'), {
      title: 'Goodreads Zeitgeist: Site-Wide Goodreads Statistics',
      headTitle: `Goodreads Zeitgeist — Site-Wide Goodreads Statistics (${navStatValue(navStats, 'book_id')} Books)`,
      nav,
      activeId: 'overall',
      rootPrefix: '',
      content: renderOverview(nav, limit, listLimit, navStats),
      description:
        'Goodreads Zeitgeist publishes Goodreads statistics, site-wide Goodreads data, and Goodreads trends across books, authors, lists, tags, and ratings.',
    });
  }

  if (sections.has('sitemap') || sections.has('meta')) {
    const sitemapPath = path.join(outDir, 'sitemap.xml');
    const fromDisk = sections.has('sitemap');
    const entries = fromDisk ? collectSitemapEntriesFromDir(outDir, siteBaseUrl) : sitemapEntries;
    const nextSitemap = renderSitemap(entries);
    const existingSitemap = fs.existsSync(sitemapPath) ? fs.readFileSync(sitemapPath, 'utf8') : null;
    // A no-op rewrite still changes mtime, which makes the uploader send the
    // file again. Skip it when the XML is byte-identical.
    if (existingSitemap !== nextSitemap) {
      writeFileAtomic(sitemapPath, nextSitemap);
      logPhase(`sitemap.xml: ${entries.length} URL(s)${fromDisk ? ' (from disk)' : ''}`);
    } else {
      unchanged++;
      unchangedPages.push('sitemap.xml');
      logPhase(`sitemap.xml: unchanged (${entries.length} URL(s)${fromDisk ? ', from disk' : ''})`);
    }
  }
  if (unchangedPages.length > 0) {
    console.log(chalk.gray(`\n   Unchanged (${unchangedPages.length}):`));
    for (const page of unchangedPages) console.log(chalk.gray(`     ${page}`));
  }
  const suffix = unchanged > 0 ? ` (${unchanged} unchanged)` : '';
  console.log(chalk.green.bold(`\n📄 Published ${written} pages to ${outDir} in ${fmtPhase(Date.now() - publishStarted)}${suffix}`));
  } finally {
    setLbBookAggKeep(false);
  }
}
