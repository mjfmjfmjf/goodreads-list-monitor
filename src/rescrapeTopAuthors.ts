import chalk from 'chalk';
import { streamRows } from './storage.ts';
import { runAuthorRescan } from './authorRescan.ts';

// Union-of-top-N rescrape for the most popular authors. Mirrors
// rescrape-top-works: this module only decides WHICH author pages to refresh,
// then hands the ids to the existing author-rescan crawler (cheerio author-page
// scrape, per-author pacing, the strike ledger, and the author-cache writes).
//
// Ranking is done in one streaming pass with a bounded top-N list per metric
// rather than five `ORDER BY ... LIMIT` queries: only num_ratings and
// num_shelves are indexed, so the other three would each full-sort the ~3M-row
// authors table. A single pass keeps memory flat and avoids adding indexes to
// the hottest write table (publishSite sorts authors in JS, so it would not
// benefit from them anyway).

export const DEFAULT_TOP_N = 2000;
export const DEFAULT_MIN_AVG_RATINGS = 100;
// Skip authors whose page was scraped within this many days by default, so a
// frequent run refreshes the stale tail instead of re-facing the same hot
// authors. Override with --minAge 0.
export const DEFAULT_MIN_AGE_DAYS = 7;

export type AuthorMetric = 'ratings' | 'reviews' | 'shelves' | 'catalog' | 'avgRating';

export const AUTHOR_METRICS: { key: AuthorMetric; label: string }[] = [
  { key: 'ratings', label: 'ratings' },
  { key: 'reviews', label: 'reviews' },
  { key: 'shelves', label: 'shelves' },
  { key: 'catalog', label: 'catalog pages' },
  { key: 'avgRating', label: 'average rating' },
];

export interface AuthorCandidate {
  id: string;
  name: string;
  slug: string | null;
  ratings: number;
  reviews: number;
  shelves: number;
  catalog: number;
  avgRating: number;
  lastSeen: string;
}

export interface AuthorUnionSelection {
  authorIds: string[];
  candidateById: Map<string, AuthorCandidate>;
  unionSize: number;
  topByMetric: Record<AuthorMetric, string[]>;
}

export interface RescrapeTopAuthorsOptions {
  limit?: string;
  minAvgRatings?: string;
  minAge?: string;
  multiPage?: boolean;
  dryRun?: boolean;
  withCookie?: boolean;
}

interface AuthorRow {
  id: string;
  name: string | null;
  slug: string | null;
  num_ratings: number | string | null;
  num_reviews: number | string | null;
  num_shelves: number | string | null;
  catalog_pages: number | string | null;
  average_rating: number | string | null;
  last_seen: string | null;
}

const num = (value: unknown): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

// Author ids are numeric strings; compare them as numbers so "2" sorts before
// "10", falling back to a string compare for any non-numeric id.
const compareId = (a: string, b: string): number => {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return a.localeCompare(b);
};

// "Scraped" = the author page has produced something: stats and/or a catalog
// page count. Both are written by a successful author-page scrape; a bare
// minted/co-author row has neither.
function isScraped(author: AuthorCandidate): boolean {
  return (
    author.catalog > 0 ||
    author.ratings > 0 ||
    author.reviews > 0 ||
    author.shelves > 0 ||
    author.avgRating > 0
  );
}

// Least-recently-scraped first: never-scraped authors lead (they have the
// oldest "last scrape" of all), then oldest last_seen, then numeric id so the
// order is deterministic when timestamps tie.
export function compareByStaleness(a: AuthorCandidate, b: AuthorCandidate): number {
  const aScraped = isScraped(a) ? 1 : 0;
  const bScraped = isScraped(b) ? 1 : 0;
  if (aScraped !== bScraped) return aScraped - bScraped;
  const aMs = Date.parse(a.lastSeen);
  const bMs = Date.parse(b.lastSeen);
  const aTime = Number.isFinite(aMs) ? aMs : 0;
  const bTime = Number.isFinite(bMs) ? bMs : 0;
  if (aTime !== bTime) return aTime - bTime;
  return compareId(a.id, b.id);
}

export function metricValue(author: AuthorCandidate, metric: AuthorMetric): number {
  return author[metric];
}

export interface RecencyFilterResult {
  toScrape: AuthorCandidate[];
  skipped: number;
}

// Keep only authors whose last successful scrape is older than `minAgeDays`.
// Never-scraped authors always pass (there is no prior scrape to cool down),
// matching the `wasAuthorPageScraped` predicate author-rescan uses for its own
// --minAge gate. `minAgeDays <= 0` disables the filter entirely.
export function filterRecentlyScraped(
  candidates: AuthorCandidate[],
  minAgeDays: number,
  now = Date.now(),
): RecencyFilterResult {
  if (!(minAgeDays > 0)) return { toScrape: candidates, skipped: 0 };
  const cutoff = now - minAgeDays * 24 * 60 * 60 * 1000;
  const toScrape: AuthorCandidate[] = [];
  let skipped = 0;
  for (const candidate of candidates) {
    if (isScraped(candidate) && candidate.lastSeen) {
      const seen = Date.parse(candidate.lastSeen);
      if (Number.isFinite(seen) && seen >= cutoff) {
        skipped++;
        continue;
      }
    }
    toScrape.push(candidate);
  }
  return { toScrape, skipped };
}

interface RankedEntry {
  id: string;
  value: number;
}

// Higher value wins; ties go to the smaller id so the ranking is deterministic
// even where most authors share a value (catalog_pages 1, zero reviews, ...).
function isBetter(a: RankedEntry, b: RankedEntry): boolean {
  return a.value > b.value || (a.value === b.value && compareId(a.id, b.id) < 0);
}

// Insert into a descending-sorted top-N list. Returns true when the entry made
// the cut, so the caller knows to keep its full candidate row for the union.
function insertTopN(list: RankedEntry[], entry: RankedEntry, n: number): boolean {
  if (n <= 0) return false;
  if (list.length >= n && !isBetter(entry, list[list.length - 1])) return false;
  let lo = 0;
  let hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (isBetter(list[mid], entry)) lo = mid + 1;
    else hi = mid;
  }
  list.splice(lo, 0, entry);
  if (list.length > n) list.pop();
  return true;
}

// Five independent top-N lists, unioned: an author is eligible if they rank in
// the top N for ANY metric. `minAvgRatings` only gates the average-rating list,
// because a raw average is dominated by 5.0 authors with a single rating.
export function collectAuthorUnion(
  candidates: Iterable<AuthorCandidate>,
  topN: number,
  minAvgRatings = 0,
): AuthorUnionSelection {
  const n = Math.max(0, Math.floor(topN));
  const lists = {} as Record<AuthorMetric, RankedEntry[]>;
  for (const { key } of AUTHOR_METRICS) lists[key] = [];
  const seen = new Map<string, AuthorCandidate>();

  for (const candidate of candidates) {
    for (const { key } of AUTHOR_METRICS) {
      if (key === 'avgRating' && candidate.ratings < minAvgRatings) continue;
      if (insertTopN(lists[key], { id: candidate.id, value: metricValue(candidate, key) }, n)) {
        seen.set(candidate.id, candidate);
      }
    }
  }

  const topByMetric = {} as Record<AuthorMetric, string[]>;
  const union = new Set<string>();
  for (const { key } of AUTHOR_METRICS) {
    const ids = lists[key].map((entry) => entry.id);
    topByMetric[key] = ids;
    for (const id of ids) union.add(id);
  }

  const authorIds = [...union].sort(compareId);
  // Drop rows that were evicted from every list during the pass, then order the
  // survivors least-recently-scraped first.
  const ordered = authorIds
    .map((id) => seen.get(id))
    .filter((candidate): candidate is AuthorCandidate => !!candidate)
    .sort(compareByStaleness);
  const candidateById = new Map(ordered.map((candidate) => [candidate.id, candidate]));

  return { authorIds: ordered.map((candidate) => candidate.id), candidateById, unionSize: ordered.length, topByMetric };
}

export function selectAuthorUnion(
  candidates: AuthorCandidate[],
  topN: number,
  minAvgRatings = 0,
): AuthorUnionSelection {
  return collectAuthorUnion(candidates, topN, minAvgRatings);
}

function* streamAuthorCandidates(): Generator<AuthorCandidate> {
  const sql = `SELECT id, name, slug, num_ratings, num_reviews, num_shelves, catalog_pages, average_rating, last_seen
               FROM authors`;
  for (const row of streamRows<AuthorRow>(sql)) {
    yield {
      id: row.id,
      name: row.name ?? '',
      slug: row.slug || null,
      ratings: num(row.num_ratings),
      reviews: num(row.num_reviews),
      shelves: num(row.num_shelves),
      catalog: num(row.catalog_pages),
      avgRating: num(row.average_rating),
      lastSeen: row.last_seen ?? '',
    };
  }
}

export function loadAuthorUnion(topN: number, minAvgRatings = 0): AuthorUnionSelection {
  return collectAuthorUnion(streamAuthorCandidates(), topN, minAvgRatings);
}

export async function runRescrapeTopAuthors(options: RescrapeTopAuthorsOptions = {}): Promise<void> {
  const topN = Math.max(1, Number(options.limit ?? DEFAULT_TOP_N) || DEFAULT_TOP_N);
  const minAvgRatings = Math.max(0, Number(options.minAvgRatings ?? DEFAULT_MIN_AVG_RATINGS) || 0);
  const minAgeDays = Math.max(0, Number(options.minAge ?? DEFAULT_MIN_AGE_DAYS) || 0);
  const dryRun = !!options.dryRun;

  console.log(chalk.cyan.bold('\n🔁 rescrape-top-authors (union of top authors)'));
  console.log(chalk.gray(`   Union of top ${topN.toLocaleString('en-US')} authors by each of: ${AUTHOR_METRICS.map((m) => m.label).join(', ')}.`));
  console.log(chalk.gray(`   Average-rating list requires ≥ ${minAvgRatings.toLocaleString('en-US')} ratings.`));
  console.log(chalk.gray(`   Crawl: ${options.multiPage ? 'all catalog pages (back catalog)' : 'first page only (most popular books) + stats'}.`));
  console.log(chalk.gray('   Order: least recently scraped first (never-scraped, then oldest last_seen).'));
  console.log(chalk.gray(`   Skip: ${minAgeDays > 0 ? `authors scraped within ${minAgeDays} day(s)` : 'nothing (--minAge 0)'}.`));

  const selection = loadAuthorUnion(topN, minAvgRatings);
  for (const metric of AUTHOR_METRICS) {
    console.log(chalk.gray(`      ${metric.label.padEnd(18)} ${selection.topByMetric[metric.key].length.toLocaleString('en-US')}`));
  }
  console.log(chalk.cyan(`   Union: ${selection.unionSize.toLocaleString('en-US')} author(s).`));

  const ordered = selection.authorIds
    .map((id) => selection.candidateById.get(id))
    .filter((candidate): candidate is AuthorCandidate => !!candidate);
  const { toScrape, skipped } = filterRecentlyScraped(ordered, minAgeDays);
  const toScrapeIds = toScrape.map((candidate) => candidate.id);
  if (skipped > 0) {
    console.log(chalk.gray(`   Skipping ${skipped.toLocaleString('en-US')} scraped within ${minAgeDays} day(s) (--minAge).`));
  }
  console.log(chalk.cyan(`   To rescrape: ${toScrapeIds.length.toLocaleString('en-US')} author(s).`));

  if (dryRun) {
    for (const author of toScrape.slice(0, 100)) {
      console.log(`   ${author.id}\t${author.ratings}\t${author.avgRating}\t${author.lastSeen}\t${author.name}`);
    }
    if (toScrapeIds.length > 100) {
      console.log(chalk.gray(`   … and ${(toScrapeIds.length - 100).toLocaleString('en-US')} more (--dryRun prints the first 100).`));
    }
    console.log(chalk.gray('   (--dryRun: no network, no DB writes)'));
    return;
  }

  if (toScrapeIds.length === 0) {
    console.log(chalk.yellow('   No authors matched (all recent or none eligible).'));
    return;
  }

  // force-equivalent: the union above is authoritative. author-rescan supplies
  // the single polite author-page crawler (pacing, strikes, cache writes).
  // Default is first page only (most popular books + stats); --multiPage opts
  // into the full back-catalog crawl. minAge is passed through so the delegate
  // enforces the same window (it is a no-op after the pre-filter above).
  await runAuthorRescan({
    multiPage: !!options.multiPage,
    candidateAuthorIds: toScrapeIds,
    sortBy: 'numRatings',
    minAge: String(minAgeDays),
    withCookie: !!options.withCookie,
  });
}
